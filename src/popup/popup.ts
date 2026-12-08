import type { ResourceUsage, SessionInfo, SessionLimits, Snapshot } from '../kaggle/types';
import { acceleratorLabel, formatBytes, formatDuration, ratioPercent } from '../shared/format';
import {
  DEFAULT_SETTINGS,
  getSettings,
  getStored,
  setStored,
  type Settings,
} from '../shared/storage';
import { bar, el, usageTone } from './dom';

const REPO_URL = 'https://github.com/paulotavaresanalytics/monitoramento-consumo-kaggle';
/** Kaggle: 4 núcleos, então 400% é o teto de `cpuPct`. */
const CPU_CORES = 4;
const POLL_MS = 10_000;

const app = document.getElementById('app') as HTMLElement;
let snapshot: Snapshot | undefined;
let settings: Settings = DEFAULT_SETTINGS;

function quotaBlock(
  label: string,
  bucket: { totalSeconds: number; usedSeconds: number; remainingSeconds: number },
) {
  const usedPercent = ratioPercent(bucket.usedSeconds, bucket.totalSeconds);
  return el(
    'div',
    {},
    el(
      'div',
      { className: 'row' },
      el('strong', { textContent: label }),
      el('span', {
        textContent: `restam ${formatDuration(bucket.remainingSeconds)} de ${formatDuration(bucket.totalSeconds)}`,
      }),
    ),
    bar(usedPercent, usageTone(usedPercent)),
  );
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
  const rows = [
    el(
      'div',
      { className: 'row' },
      el('span', { textContent: 'CPU' }),
      el('span', {
        className: 'muted',
        textContent: `${Math.round(usage.cpuPct)}% de ${CPU_CORES * 100}%`,
      }),
    ),
    bar(cpuPercent, usageTone(cpuPercent)),
    el(
      'div',
      { className: 'row' },
      el('span', { textContent: 'RAM' }),
      el('span', {
        className: 'muted',
        textContent: `${formatBytes(usage.ramBytes)} de ${formatBytes(usage.ramLimitBytes)}`,
      }),
    ),
    bar(ramPercent, usageTone(ramPercent)),
  ];
  if (hasAccelerator) {
    const gpuMemory = ratioPercent(usage.gpuMemoryBytes, usage.gpuMemoryLimitBytes);
    rows.push(
      el(
        'div',
        { className: 'row' },
        el('span', { textContent: 'GPU' }),
        el('span', {
          className: 'muted',
          textContent: `${Math.round(usage.gpuPct)}% · memória ${formatBytes(usage.gpuMemoryBytes)} de ${formatBytes(usage.gpuMemoryLimitBytes)}`,
        }),
      ),
      bar(ratioPercent(usage.gpuPct, 100), usageTone(usage.gpuPct)),
      bar(gpuMemory, usageTone(gpuMemory)),
    );
  }
  return rows;
}

function sessionCard(session: SessionInfo, usage: ResourceUsage | null | undefined): HTMLElement {
  const elapsed = session.dateCreated
    ? formatDuration((Date.now() - new Date(session.dateCreated).getTime()) / 1000)
    : '—';
  const card = el(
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
    el('div', { className: 'muted', textContent: `rodando há ${elapsed}` }),
  );
  if (session.type === 'BATCH') {
    card.append(
      el('div', {
        className: 'muted',
        textContent: 'Commits não expõem CPU/RAM ao vivo; só tempo e acelerador.',
      }),
    );
    return card;
  }
  if (usage) {
    card.append(...usageRows(usage, Boolean(session.accelerator)));
    if (usage.idleTimeoutTime) {
      const idle = (new Date(usage.idleTimeoutTime).getTime() - Date.now()) / 1000;
      card.append(
        el('div', {
          className: 'muted',
          textContent: `cai por ociosidade em ${formatDuration(idle)}`,
        }),
      );
    }
  } else if (settings.liveUsage) {
    card.append(
      el('div', { className: 'muted', textContent: 'Aguardando a primeira leitura de uso…' }),
    );
  }
  return card;
}

function toggle(label: string, key: keyof Settings): HTMLElement {
  const input = el('input', { type: 'checkbox' });
  input.checked = settings[key];
  input.addEventListener('change', () => {
    settings = { ...settings, [key]: input.checked };
    void setStored('settings', settings).then(() => requestRefresh());
  });
  return el('label', { className: 'toggle' }, input, el('span', { textContent: label }));
}

function render(): void {
  const s = snapshot;
  const children: HTMLElement[] = [];

  const refreshButton = el('button', { type: 'button', textContent: 'Atualizar' });
  refreshButton.addEventListener('click', () => requestRefresh());
  children.push(el('header', {}, el('h1', { textContent: 'Kaggle: consumo' }), refreshButton));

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

  if (!s?.quota) {
    if (!s?.error) children.push(el('section', {}, el('p', { textContent: 'Carregando…' })));
  } else {
    const refresh = s.quota.refreshAt ? new Date(s.quota.refreshAt) : null;
    children.push(
      el(
        'section',
        {},
        el('h2', { textContent: 'Cota semanal' }),
        quotaBlock('GPU', s.quota.gpu),
        quotaBlock('TPU', s.quota.tpu),
        refresh &&
          el('div', {
            className: 'muted',
            textContent: `Reinicia em ${formatDuration((refresh.getTime() - Date.now()) / 1000)} (${refresh.toLocaleString('pt-BR')})`,
          }),
      ),
    );

    const sessionsSection = el('section', {}, el('h2', { textContent: 'Sessões ativas' }));
    if (s.sessions.length === 0) {
      sessionsSection.append(
        el('div', { className: 'muted', textContent: 'Nenhuma sessão ativa.' }),
      );
    }
    for (const session of s.sessions) {
      sessionsSection.append(sessionCard(session, s.usage[String(session.kernelRunId)]));
    }
    children.push(sessionsSection);

    const limitsSection = el('section', {}, el('h2', { textContent: 'Limites simultâneos' }));
    for (const [label, used, max] of countSessions(s.sessions, s.limits)) {
      limitsSection.append(
        el(
          'div',
          { className: 'row' },
          el('span', { textContent: label }),
          el('span', { className: 'muted', textContent: `${used} de ${max ?? '?'}` }),
        ),
      );
    }
    children.push(limitsSection);

    if (settings.weeklyCpu) {
      children.push(
        el(
          'section',
          {},
          el('h2', { textContent: 'CPU na semana (estimativa)' }),
          s.weeklyCpu
            ? el('div', {
                textContent: `${formatDuration(s.weeklyCpu.seconds)} (commits ${formatDuration(s.weeklyCpu.commitSeconds)} + interativas ${formatDuration(s.weeklyCpu.interactiveSeconds)})`,
              })
            : el('div', { className: 'muted', textContent: 'Calculando…' }),
          el('div', {
            className: 'muted',
            textContent:
              'O Kaggle não tem cota de CPU. Sessões interativas só contam depois que a extensão as viu.',
          }),
        ),
      );
    }
  }

  children.push(
    el(
      'section',
      {},
      el('h2', { textContent: 'Opções' }),
      toggle('CPU/RAM/GPU ao vivo (usa o login do Firebase do Kaggle)', 'liveUsage'),
      toggle('Estimar CPU da semana (uma chamada por notebook)', 'weeklyCpu'),
    ),
    el(
      'footer',
      {},
      el('span', {
        textContent: s?.updatedAt
          ? `Atualizado às ${new Date(s.updatedAt).toLocaleTimeString('pt-BR')}`
          : '',
      }),
      el('a', { href: REPO_URL, target: '_blank', textContent: 'GitHub' }),
    ),
  );

  app.replaceChildren(...children);
}

function requestRefresh(): void {
  void chrome.runtime.sendMessage({ type: 'refresh' }).catch(() => undefined);
}

async function init(): Promise<void> {
  settings = await getSettings();
  snapshot = await getStored('snapshot');
  render();
  requestRefresh();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.snapshot) snapshot = changes.snapshot.newValue as Snapshot | undefined;
    if (changes.settings)
      settings = { ...DEFAULT_SETTINGS, ...(changes.settings.newValue as Partial<Settings>) };
    render();
  });
  setInterval(requestRefresh, POLL_MS);
  // Redesenha a cada segundo (tempos decorridos), exceto enquanto uma opção está em foco.
  setInterval(() => {
    const active = document.activeElement;
    if (!active || active === document.body) render();
  }, 1000);
}

void init();
