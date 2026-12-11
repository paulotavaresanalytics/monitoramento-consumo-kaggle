import { fetchCollectorSummary, normalizeCollectorUrl } from '../collector/client';
import type { CollectorSummary } from '../kaggle/aggregate';
import { CPU_CORES } from '../kaggle/history';
import { summarizeWeek, type Ledger } from '../kaggle/ledger';
import type {
  HistoryPoint,
  ResourceUsage,
  SessionInfo,
  SessionLimits,
  Snapshot,
} from '../kaggle/types';
import { weekWindow } from '../kaggle/weekly-cpu';
import {
  acceleratorLabel,
  formatAge,
  formatBytes,
  formatClock,
  formatDuration,
  formatGbHours,
  formatPercent,
  ratioPercent,
} from '../shared/format';
import {
  DEFAULT_SETTINGS,
  getSettings,
  getStored,
  setStored,
  type Settings,
} from '../shared/storage';
import { areaChart, barChart, calendar, COLORS, donut } from './charts';
import type { HealthWarning } from '../kaggle/health';
import { consumptionCards, type View } from './consumption';
import { bar, el, usageTone } from './dom';

const REPO_URL = 'https://github.com/paulotavaresanalytics/monitoramento-consumo-kaggle';
const POLL_MS = 10_000;
/** Os tempos só mostram minutos, então redesenhar a cada 15 s basta. */
const REDRAW_MS = 15_000;
/** Leitura com mais de 5 minutos é destacada como antiga. */
const STALE_SECONDS = 5 * 60;

const app = document.getElementById('app') as HTMLElement;
let snapshot: Snapshot | undefined;
let history: Record<string, HistoryPoint[]> = {};
let ledger: Ledger = {};
let settings: Settings = DEFAULT_SETTINGS;
let collector: CollectorSummary | undefined;
let localSummary: CollectorSummary | undefined;
let health: HealthWarning[] = [];
let collectorStatus: { ok: boolean; at: string; error?: string } | undefined;
let view: View = 'h24';
let testMessage = '';

const secondsSince = (iso: string) => (Date.now() - new Date(iso).getTime()) / 1000;

function card(
  title: string,
  ...children: (HTMLElement | SVGElement | null | false)[]
): HTMLElement {
  return el(
    'section',
    { className: 'card' },
    el('div', { className: 'card-head' }, el('h2', { textContent: title })),
    ...children,
  );
}

function legendItem(color: string, text: string): HTMLElement {
  const dot = el('span', { className: 'dot' });
  dot.style.background = color;
  return el('span', {}, dot, text);
}

function countSessions(sessions: SessionInfo[], limits?: SessionLimits) {
  const count = (type: SessionInfo['type'], kind: 'cpu' | 'gpu' | 'tpu') =>
    sessions.filter((s) => {
      if (s.type !== type) return false;
      const isTpu = s.accelerator?.includes('TPU') ?? false;
      const isGpu = Boolean(s.accelerator) && !isTpu;
      return kind === 'tpu' ? isTpu : kind === 'gpu' ? isGpu : !s.accelerator;
    }).length;
  const rows: [string, number, number | undefined][] = [
    ['CPU interativa', count('INTERACTIVE', 'cpu'), limits?.cpuInteractive],
    ['CPU em lote', count('BATCH', 'cpu'), limits?.cpuBatch],
    ['GPU interativa', count('INTERACTIVE', 'gpu'), limits?.gpuInteractive],
    ['GPU em lote', count('BATCH', 'gpu'), limits?.gpuBatch],
    ['TPU interativa', count('INTERACTIVE', 'tpu'), limits?.tpuInteractive],
    ['TPU em lote', count('BATCH', 'tpu'), limits?.tpuBatch],
  ];
  return rows;
}

function usageRows(usage: ResourceUsage, hasAccelerator: boolean): HTMLElement[] {
  const cpuPercent = ratioPercent(usage.cpuPct, CPU_CORES * 100);
  const ramPercent = ratioPercent(usage.ramBytes, usage.ramLimitBytes);
  const line = (label: string, text: string) =>
    el(
      'div',
      { className: 'row' },
      el('span', { textContent: label }),
      el('span', { className: 'muted', textContent: text }),
    );
  const rows = [
    line('CPU', `${Math.round(usage.cpuPct)}% de ${CPU_CORES * 100}%`),
    bar(cpuPercent, usageTone(cpuPercent), 'cpu'),
    line('RAM', `${formatBytes(usage.ramBytes)} de ${formatBytes(usage.ramLimitBytes)}`),
    bar(ramPercent, usageTone(ramPercent), 'ram'),
  ];
  if (hasAccelerator) {
    const gpuMemory = ratioPercent(usage.gpuMemoryBytes, usage.gpuMemoryLimitBytes);
    rows.push(
      line(
        'GPU',
        `${Math.round(usage.gpuPct)}% · memória ${formatBytes(usage.gpuMemoryBytes)} de ${formatBytes(usage.gpuMemoryLimitBytes)}`,
      ),
      bar(ratioPercent(usage.gpuPct, 100), usageTone(usage.gpuPct)),
      bar(gpuMemory, usageTone(gpuMemory)),
    );
  }
  return rows;
}

function sessionBlock(session: SessionInfo, usage: ResourceUsage | null | undefined): HTMLElement {
  const elapsed = session.dateCreated ? formatDuration(secondsSince(session.dateCreated)) : '—';
  const block = el(
    'div',
    { className: 'session' },
    el(
      'div',
      { className: 'row' },
      el('span', { className: 'title', textContent: session.title, title: session.title }),
      el('span', {
        className: 'tag',
        textContent: `${session.type === 'BATCH' ? 'commit' : 'interativa'} · ${acceleratorLabel(session.accelerator)}`,
      }),
    ),
    el('div', { className: 'muted', textContent: `criada há ${elapsed}` }),
  );
  if (session.type === 'BATCH') {
    block.append(
      el('div', {
        className: 'muted',
        textContent: 'Commits não expõem CPU/RAM ao vivo; só tempo e acelerador.',
      }),
    );
    return block;
  }
  if (usage) {
    block.append(...usageRows(usage, Boolean(session.accelerator)));
    const age = secondsSince(usage.sampleTime);
    block.append(
      el('div', {
        className: age > STALE_SECONDS ? 'muted stale' : 'muted',
        textContent:
          age > STALE_SECONDS
            ? `leitura antiga (${formatAge(age)}): a sessão pode estar parada`
            : `leitura ${formatAge(age)}`,
      }),
    );
    if (usage.idleTimeoutTime) {
      const idle = (new Date(usage.idleTimeoutTime).getTime() - Date.now()) / 1000;
      block.append(
        el('div', {
          className: 'muted',
          textContent: `cai por ociosidade em ${formatDuration(idle)}`,
        }),
      );
    }
  } else if (settings.liveUsage) {
    block.append(
      el('div', { className: 'muted', textContent: 'Aguardando a primeira leitura de uso…' }),
    );
  }
  return block;
}

function toggle(label: string, key: 'liveUsage' | 'weeklyCpu'): HTMLElement {
  const input = el('input', { type: 'checkbox' });
  input.checked = settings[key];
  input.addEventListener('change', () => {
    settings = { ...settings, [key]: input.checked };
    void setStored('settings', settings).then(() => requestRefresh());
  });
  return el('label', { className: 'toggle' }, input, el('span', { textContent: label }));
}

function quotaCards(s: Snapshot): HTMLElement[] {
  const quota = s.quota;
  if (!quota) return [];
  const gpuRemaining = ratioPercent(quota.gpu.remainingSeconds, quota.gpu.totalSeconds);
  const refresh = quota.refreshAt ? new Date(quota.refreshAt) : null;
  const hoursOf = (seconds: number) => seconds / 3600;

  const refreshButton = el('button', { type: 'button', textContent: 'Atualizar agora' });
  refreshButton.addEventListener('click', () => requestRefresh());
  const results = card(
    'Resultado · cota semanal',
    barChart([
      {
        label: 'GPU',
        used: hoursOf(quota.gpu.usedSeconds),
        remaining: hoursOf(quota.gpu.remainingSeconds),
      },
      {
        label: 'TPU',
        used: hoursOf(quota.tpu.usedSeconds),
        remaining: hoursOf(quota.tpu.remainingSeconds),
      },
    ]),
    el(
      'div',
      { className: 'legend' },
      legendItem(COLORS.amber, 'usado'),
      legendItem(COLORS.navy, 'restante'),
    ),
  );
  results.querySelector('.card-head')?.append(refreshButton);

  const infoRow = (label: string, value: string) =>
    el(
      'div',
      { className: 'row' },
      el('span', { className: 'muted', textContent: label }),
      el('strong', { textContent: value }),
    );
  const openKaggle = el('a', {
    className: 'link-button',
    href: 'https://www.kaggle.com/code',
    target: '_blank',
    textContent: 'Abrir o Kaggle',
  });
  const quotaCard = el(
    'section',
    { className: 'card donut-card' },
    donut(gpuRemaining, 'GPU restante'),
    el(
      'div',
      { className: 'donut-info' },
      infoRow('GPU restante', formatDuration(quota.gpu.remainingSeconds)),
      infoRow('GPU usada', formatDuration(quota.gpu.usedSeconds)),
      infoRow('TPU restante', formatDuration(quota.tpu.remainingSeconds)),
      refresh && infoRow('Reinicia em', formatDuration((refresh.getTime() - Date.now()) / 1000)),
      refresh &&
        el('div', {
          className: 'muted',
          textContent: refresh.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }),
        }),
      openKaggle,
    ),
  );
  return [results, quotaCard];
}

function liveCard(s: Snapshot): HTMLElement {
  const live = card('CPU e RAM ao vivo');
  const firstId = s.sessions
    .filter((x) => x.type === 'INTERACTIVE')
    .map((x) => String(x.kernelRunId))
    .find((id) => (history[id]?.length ?? 0) > 1);
  const points = firstId ? (history[firstId] ?? []) : [];
  const chart = areaChart([
    { color: COLORS.ram, values: points.map((p) => p.ramPct) },
    { color: COLORS.cpu, values: points.map((p) => p.cpuPct) },
  ]);
  if (chart) {
    live.append(
      chart,
      el(
        'div',
        { className: 'legend' },
        legendItem(COLORS.cpu, 'CPU'),
        legendItem(COLORS.ram, 'RAM'),
      ),
    );
  } else if (s.sessions.some((x) => x.type === 'INTERACTIVE')) {
    live.append(
      el('div', {
        className: 'muted',
        textContent: 'O gráfico aparece depois de duas leituras da sessão interativa.',
      }),
    );
  }
  if (s.sessions.length === 0) {
    live.append(el('div', { className: 'muted', textContent: 'Nenhuma sessão ativa.' }));
  }
  for (const session of s.sessions) {
    live.append(sessionBlock(session, s.usage[String(session.kernelRunId)]));
  }
  return live;
}

function weekCard(s: Snapshot): HTMLElement | null {
  if (!settings.weeklyCpu || !s.quota) return null;
  const window = weekWindow(s.quota.refreshAt);
  const week = card('Semana da cota');
  if (window) week.append(calendar(new Date(), window.start, window.end));
  week.append(
    s.weeklyCpu
      ? el('div', {
          textContent: `CPU na semana ≈ ${formatDuration(s.weeklyCpu.seconds)} (commits ${formatDuration(s.weeklyCpu.commitSeconds)} + interativas ${formatDuration(s.weeklyCpu.interactiveSeconds)})`,
        })
      : el('div', { className: 'muted', textContent: 'Calculando…' }),
    el('div', {
      className: 'muted',
      textContent:
        'O Kaggle não tem cota de CPU. Sessões interativas só contam depois que a extensão as viu. Azul: janela da cota; âmbar: hoje.',
    }),
  );
  return week;
}

function accumulatedCard(s: Snapshot): HTMLElement | null {
  const window = s.quota ? weekWindow(s.quota.refreshAt) : null;
  if (!window) return null;
  const summary = summarizeWeek(ledger, window.start, window.end, settings.weeklyGoalHours);
  const acc = card('Acumulado da semana');

  const chartBlock = (
    title: string,
    color: string,
    percent: number,
    values: number[],
    label: string,
  ) => {
    const chart = areaChart([{ color, values }], label);
    const block = el(
      'div',
      {},
      el(
        'div',
        { className: 'row' },
        el('span', { textContent: title }),
        el('span', { className: 'muted', textContent: `${formatPercent(percent)} da meta` }),
      ),
    );
    if (chart) block.append(chart);
    return block;
  };
  acc.append(
    chartBlock(
      'CPU acumulada',
      COLORS.cpu,
      summary.cpuPercent,
      summary.daily.map((d) => d.cpuPercent),
      'CPU acumulada na semana',
    ),
    chartBlock(
      'RAM acumulada',
      COLORS.ram,
      summary.ramPercent,
      summary.daily.map((d) => d.ramPercent),
      'RAM acumulada na semana',
    ),
  );

  if (summary.notebooks.length === 0) {
    acc.append(
      el('div', {
        className: 'muted',
        textContent:
          'Nada medido nesta semana. Só sessões interativas abertas com o Chrome ligado entram.',
      }),
    );
  }
  for (const nb of summary.notebooks) {
    acc.append(
      el(
        'div',
        { className: 'nb-row' },
        el('div', { className: 'title', textContent: nb.title, title: nb.title }),
        el('div', {
          className: 'muted',
          textContent: `${nb.runs} ${nb.runs === 1 ? 'execução' : 'execuções'} · CPU ${formatDuration(nb.cpuCoreSeconds)} de núcleo (${formatPercent(nb.cpuPercent)} da meta) · RAM ${formatGbHours(nb.ramByteSeconds)} (${formatPercent(nb.ramPercent)})`,
        }),
        bar(nb.cpuPercent, '', 'cpu'),
        bar(nb.ramPercent, '', 'ram'),
      ),
    );
  }
  acc.append(
    el('div', {
      className: 'muted',
      textContent: `Meta: ${settings.weeklyGoalHours} h de sessão com a máquina cheia (${CPU_CORES} núcleos e toda a RAM). Soma dias e execuções anteriores da semana.`,
    }),
  );
  return acc;
}

function goalInput(): HTMLElement {
  const input = el('input', { type: 'number' });
  input.min = '1';
  input.max = '10000';
  input.value = String(settings.weeklyGoalHours);
  input.addEventListener('change', () => {
    const hours = Math.round(Number(input.value));
    if (!Number.isFinite(hours) || hours < 1) return;
    settings = { ...settings, weeklyGoalHours: Math.min(10_000, hours) };
    void setStored('settings', settings);
  });
  return el(
    'label',
    { className: 'goal' },
    el('span', { textContent: 'Meta semanal (horas de sessão)' }),
    input,
  );
}

function statusChip(): HTMLElement {
  if (!settings.collectorUrl) {
    const minutes = Math.round(settings.pollMinutes);
    return el('span', {
      className: 'status-chip',
      textContent: `local · a cada ${minutes} min`,
    });
  }
  if (collectorStatus && !collectorStatus.ok) {
    return el('span', {
      className: 'status-chip bad',
      textContent: 'coletor com erro',
      title: collectorStatus.error ?? '',
    });
  }
  const at = collector?.collectedAt ? secondsSince(collector.collectedAt) : null;
  return el('span', {
    className: 'status-chip ok',
    textContent: at === null ? 'coletor' : `coletor · ${formatAge(at)}`,
  });
}

function numberField(
  label: string,
  key: 'idleMinutes' | 'idleCpuPercent' | 'reminderLeadHours',
  min: number,
  max: number,
): HTMLElement {
  const input = el('input', { type: 'number' });
  input.min = String(min);
  input.max = String(max);
  input.value = String(settings[key]);
  input.addEventListener('change', () => {
    const value = Math.round(Number(input.value));
    if (!Number.isFinite(value)) return;
    settings = { ...settings, [key]: Math.min(max, Math.max(min, value)) };
    void setStored('settings', settings);
  });
  return el('label', { className: 'goal' }, el('span', { textContent: label }), input);
}

function booleanToggle(label: string, key: 'idleAlert' | 'resetReminder'): HTMLElement {
  const input = el('input', { type: 'checkbox' });
  input.checked = settings[key];
  input.addEventListener('change', () => {
    settings = { ...settings, [key]: input.checked };
    void setStored('settings', settings).then(() => requestRefresh());
  });
  return el('label', { className: 'toggle' }, input, el('span', { textContent: label }));
}

/** Intervalo de leitura em segundo plano, alerta de sessão parada e despertador da cota. */
function monitorOptions(): HTMLElement {
  const select = el('select', {});
  for (const minutes of [1, 5, 10, 15, 30, 60]) {
    const option = el('option', { textContent: `${minutes} min` });
    option.value = String(minutes);
    option.selected = settings.pollMinutes === minutes;
    select.append(option);
  }
  select.addEventListener('change', () => {
    settings = { ...settings, pollMinutes: Number(select.value) };
    void setStored('settings', settings);
  });
  return card(
    'Segundo plano e avisos',
    el('div', {
      className: 'muted',
      textContent:
        'Com o Chrome aberto (mesmo sem o painel), a extensão lê o Kaggle neste intervalo. Intervalos maiores gastam menos, mas CPU/RAM viram estimativa.',
    }),
    el('label', { className: 'field' }, el('span', { textContent: 'Ler a cada' }), select),
    booleanToggle('Avisar quando uma sessão interativa estiver parada', 'idleAlert'),
    numberField('Parada há (min)', 'idleMinutes', 5, 240),
    numberField('CPU abaixo de (%)', 'idleCpuPercent', 1, 50),
    booleanToggle(
      'Despertador: avisar antes de a cota reiniciar e quando reiniciar',
      'resetReminder',
    ),
    numberField('Avisar quantas horas antes (0 desliga)', 'reminderLeadHours', 0, 72),
  );
}

function collectorOptions(): HTMLElement {
  const url = el('input', { type: 'url' });
  url.placeholder = 'https://kaggle-monitor-collector.seu-usuario.workers.dev';
  url.value = settings.collectorUrl;
  url.autocomplete = 'off';
  const token = el('input', { type: 'password' });
  token.placeholder = 'READ_TOKEN';
  token.value = settings.collectorToken;
  token.autocomplete = 'off';
  const message = el('span', { className: 'muted', textContent: testMessage });

  const save = el('button', { type: 'button', textContent: 'Salvar e testar' });
  save.addEventListener('click', () => {
    const origin = normalizeCollectorUrl(url.value);
    if (url.value.trim() && !origin) {
      testMessage = 'Endereço inválido: use https://…';
      render();
      return;
    }
    settings = { ...settings, collectorUrl: origin ?? '', collectorToken: token.value.trim() };
    testMessage = 'Testando…';
    void setStored('settings', settings)
      .then(async () => {
        if (!origin) {
          collector = undefined;
          testMessage = 'Coletor desligado.';
          return;
        }
        await fetchCollectorSummary(origin, settings.collectorToken);
        testMessage = 'Conectado.';
        requestRefresh();
      })
      .catch((error: unknown) => {
        testMessage = error instanceof Error ? error.message : String(error);
      })
      .finally(() => render());
  });

  return el(
    'section',
    { className: 'card' },
    el('div', { className: 'card-head' }, el('h2', { textContent: 'Coletor (Cloudflare)' })),
    el('div', {
      className: 'muted',
      textContent:
        'Roda 24 h por dia, sem o Chrome. A senha fica só neste navegador e vai apenas ao seu coletor.',
    }),
    el('label', { className: 'field' }, el('span', { textContent: 'Endereço' }), url),
    el('label', { className: 'field' }, el('span', { textContent: 'Senha de leitura' }), token),
    el('div', { className: 'field-actions' }, save, message),
  );
}

function render(): void {
  // Não redesenha enquanto você digita em um campo de texto (apagaria o que foi escrito).
  const focused = document.activeElement;
  if (focused instanceof HTMLInputElement && focused.type !== 'checkbox') return;
  const s = snapshot;
  const scrollTop = document.body.scrollTop || document.documentElement.scrollTop;
  const children: HTMLElement[] = [];

  children.push(
    el(
      'header',
      {},
      el('h1', { textContent: 'Kaggle: consumo' }),
      el(
        'span',
        { className: 'muted' },
        statusChip(),
        s?.updatedAt ? `  ${formatClock(new Date(s.updatedAt))}` : '',
      ),
    ),
  );

  if (s?.error) {
    const banner = el('div', { className: 'banner' }, el('p', { textContent: s.error.message }));
    if (s.error.kind === 'not-logged-in') {
      banner.append(
        el('a', {
          className: 'link-button',
          href: 'https://www.kaggle.com/account/login',
          target: '_blank',
          textContent: 'Abrir o Kaggle',
        }),
      );
    }
    children.push(banner);
  }

  const summary = collector ?? localSummary;
  for (const warning of health) {
    children.push(
      el(
        'div',
        { className: 'banner' },
        el('p', {
          textContent: `O Kaggle pode ter mudado uma rota interna: ${warning.message}`,
        }),
        el('a', {
          className: 'link-button',
          href: `${REPO_URL}/issues/new?title=${encodeURIComponent(`Rota mudou: ${warning.route}`)}`,
          target: '_blank',
          textContent: 'Avisar no GitHub',
        }),
      ),
    );
  }

  if (!s?.quota) {
    if (summary) {
      children.push(
        ...consumptionCards(summary, view, (next) => {
          view = next;
          render();
        }),
      );
    } else if (!s?.error) children.push(card('Carregando…'));
  } else {
    children.push(...quotaCards(s));
    if (summary) {
      children.push(
        ...consumptionCards(summary, view, (next) => {
          view = next;
          render();
        }),
      );
    }
    children.push(liveCard(s));

    if (!summary) {
      const accumulated = accumulatedCard(s);
      if (accumulated) children.push(accumulated);
      const week = weekCard(s);
      if (week) children.push(week);
    }

    const limits = card('Limites simultâneos');
    for (const [label, used, max] of countSessions(s.sessions, s.limits)) {
      limits.append(
        el(
          'div',
          { className: 'row' },
          el('span', { textContent: label }),
          el('span', { className: 'muted', textContent: `${used} de ${max ?? '?'}` }),
        ),
      );
    }
    children.push(limits);
  }

  children.push(
    card(
      'Opções',
      toggle('CPU/RAM/GPU ao vivo (usa o login do Firebase do Kaggle)', 'liveUsage'),
      toggle('Estimar CPU da semana (uma chamada por notebook)', 'weeklyCpu'),
      goalInput(),
    ),
    monitorOptions(),
    collectorOptions(),
    el(
      'footer',
      {},
      el('span', { textContent: 'Monitoramento de consumo - Kaggle' }),
      el('a', { href: REPO_URL, target: '_blank', textContent: 'GitHub' }),
    ),
  );

  app.replaceChildren(...children);
  document.body.scrollTop = scrollTop;
  document.documentElement.scrollTop = scrollTop;
}

function requestRefresh(): void {
  void chrome.runtime.sendMessage({ type: 'refresh' }).catch(() => undefined);
}

async function init(): Promise<void> {
  settings = await getSettings();
  snapshot = await getStored('snapshot');
  history = (await getStored('history')) ?? {};
  ledger = (await getStored('ledger')) ?? {};
  collector = await getStored('collector');
  localSummary = await getStored('localSummary');
  health = (await getStored('health')) ?? [];
  collectorStatus = await getStored('collectorStatus');
  render();
  requestRefresh();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.snapshot) snapshot = changes.snapshot.newValue as Snapshot | undefined;
    if (changes.history) {
      history = (changes.history.newValue as Record<string, HistoryPoint[]> | undefined) ?? {};
    }
    if (changes.ledger) ledger = (changes.ledger.newValue as Ledger | undefined) ?? {};
    if (changes.localSummary) {
      localSummary = changes.localSummary.newValue as CollectorSummary | undefined;
    }
    if (changes.health) health = (changes.health.newValue as HealthWarning[] | undefined) ?? [];
    if (changes.collector) collector = changes.collector.newValue as CollectorSummary | undefined;
    if (changes.collectorStatus) {
      collectorStatus = changes.collectorStatus.newValue as typeof collectorStatus;
    }
    if (changes.settings)
      settings = { ...DEFAULT_SETTINGS, ...(changes.settings.newValue as Partial<Settings>) };
    render();
  });
  setInterval(requestRefresh, POLL_MS);
  // Redesenha para atualizar os tempos, exceto enquanto uma opção está em foco.
  setInterval(() => {
    const active = document.activeElement;
    if (!active || active === document.body) render();
  }, REDRAW_MS);
}

void init();
