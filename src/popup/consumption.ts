import type {
  CollectorSummary,
  GroupTotals,
  Kind,
  NotebookTotals,
  WindowSummary,
} from '../kaggle/aggregate';
import { formatBytes, formatCoreHours, formatDuration, formatGbHours } from '../shared/format';
import { areaChart, COLORS, stackedBars, type StackedBar } from './charts';
import { bar, el } from './dom';

export type View = 'h24' | 'week';

const HOUR = 3600;
const MAX_NOTEBOOKS = 5;

const KIND_TITLE: Record<Kind, string> = {
  interactive: 'Sessões interativas',
  batch: 'Commits (execuções salvas)',
};

const hoursOf = (seconds: number) => seconds / HOUR;

function legendDot(color: string, text: string): HTMLElement {
  const dot = el('span', { className: 'dot' });
  dot.style.background = color;
  return el('span', {}, dot, text);
}

function segmented(view: View, onView: (view: View) => void): HTMLElement {
  const make = (value: View, label: string) => {
    const button = el('button', {
      type: 'button',
      className: value === view ? 'seg active' : 'seg',
      textContent: label,
    });
    button.addEventListener('click', () => onView(value));
    return button;
  };
  return el('div', { className: 'segmented' }, make('h24', '24 h'), make('week', 'Semana'));
}

function windowLabel(view: View, window: WindowSummary): string {
  if (view === 'h24') return 'Soma das últimas 24 horas, atualizada pelo coletor a cada minuto.';
  const fmt = (ms: number) =>
    new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  return `Semana da cota: ${fmt(window.start)} a ${fmt(window.end - 1)} (dias em UTC, como o Kaggle).`;
}

function chartCard(view: View, window: WindowSummary): HTMLElement | null {
  const bars: StackedBar[] = window.buckets.map((bucket) => {
    const date = new Date(bucket.t);
    const label =
      view === 'h24'
        ? String(date.getHours()).padStart(2, '0')
        : date.toLocaleDateString('pt-BR', { weekday: 'narrow', timeZone: 'UTC' }).toUpperCase();
    const when =
      view === 'h24'
        ? date.toLocaleString('pt-BR', {
            day: '2-digit',
            month: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          })
        : date.toLocaleDateString('pt-BR', {
            weekday: 'short',
            day: '2-digit',
            month: '2-digit',
            timeZone: 'UTC',
          });
    return {
      label,
      first: hoursOf(bucket.interactiveSeconds),
      second: hoursOf(bucket.batchSeconds),
      tooltip: `${when}: interativas ${formatDuration(bucket.interactiveSeconds)}, commits ${formatDuration(bucket.batchSeconds)}`,
    };
  });
  const chart = stackedBars(
    bars,
    [COLORS.interactive, COLORS.batch],
    view === 'h24' ? 'Tempo de execução por hora' : 'Tempo de execução por dia',
    view === 'h24' ? 4 : 1,
  );
  if (!chart) return null;
  return el(
    'div',
    { className: 'chart-block' },
    el('div', {
      className: 'muted',
      textContent:
        view === 'h24' ? 'Horas de execução por hora (relógio local)' : 'Horas de execução por dia',
    }),
    chart,
    el(
      'div',
      { className: 'legend' },
      legendDot(COLORS.interactive, 'interativas'),
      legendDot(COLORS.batch, 'commits'),
    ),
  );
}

function tile(
  label: string,
  value: string,
  note: string,
  tone: 'cpu' | 'ram' | 'gpu' | 'tpu',
  dim = false,
): HTMLElement {
  return el(
    'div',
    { className: `tile ${tone}${dim ? ' dim' : ''}` },
    el('div', { className: 'tile-label', textContent: label }),
    el('div', { className: 'tile-value', textContent: value }),
    el('div', { className: 'tile-note', textContent: note }),
  );
}

function tiles(kind: Kind, g: GroupTotals): HTMLElement {
  const measured = g.measuredSeconds > 0;
  const missing =
    kind === 'batch' ? 'Kaggle não informa (veja o repórter)' : 'sem leitura no período';
  return el(
    'div',
    { className: 'tiles' },
    tile(
      'CPU',
      measured ? formatCoreHours(g.cpuCoreSeconds) : 'n/d',
      measured ? `medida em ${formatDuration(g.measuredSeconds)}` : missing,
      'cpu',
      !measured,
    ),
    tile(
      'RAM',
      measured ? formatGbHours(g.ramByteSeconds) : 'n/d',
      measured
        ? `média ${formatBytes(g.ramByteSeconds / Math.max(1, g.measuredSeconds))}`
        : missing,
      'ram',
      !measured,
    ),
    tile('GPU', formatDuration(g.gpuSeconds), 'tempo com GPU', 'gpu'),
    tile('TPU', formatDuration(g.tpuSeconds), 'tempo com TPU', 'tpu'),
  );
}

function notebookRow(nb: NotebookTotals, maxWall: number): HTMLElement {
  const parts = [
    `${nb.runs} ${nb.runs === 1 ? 'execução' : 'execuções'}`,
    formatDuration(nb.wallSeconds),
  ];
  if (nb.gpuSeconds > 0) parts.push(`GPU ${formatDuration(nb.gpuSeconds)}`);
  if (nb.tpuSeconds > 0) parts.push(`TPU ${formatDuration(nb.tpuSeconds)}`);
  if (nb.measuredSeconds > 0) {
    parts.push(formatCoreHours(nb.cpuCoreSeconds), formatGbHours(nb.ramByteSeconds));
  }
  return el(
    'div',
    { className: 'nb-row' },
    el('div', { className: 'title', textContent: nb.title, title: nb.title }),
    el('div', { className: 'muted', textContent: parts.join(' · ') }),
    bar(
      maxWall > 0 ? (nb.wallSeconds / maxWall) * 100 : 0,
      '',
      nb.kind === 'batch' ? 'batch' : 'interactive',
    ),
  );
}

function groupCard(kind: Kind, view: View, summary: CollectorSummary): HTMLElement {
  const window = summary.windows[view];
  const g = window[kind];
  const notebooks = window.notebooks.filter((n) => n.kind === kind);
  const active = summary.sessions.filter(
    (s) => (s.type === 'BATCH' ? 'batch' : 'interactive') === kind,
  );
  const tag = el('span', {
    className: `tag kind-${kind}`,
    textContent:
      active.length > 0 ? `${active.length} ativa${active.length > 1 ? 's' : ''}` : 'nenhuma ativa',
  });
  const section = el(
    'section',
    { className: `card kind-card kind-${kind}` },
    el('div', { className: 'card-head' }, el('h2', { textContent: KIND_TITLE[kind] }), tag),
    el('div', {
      className: 'muted',
      textContent: `${g.runs} ${g.runs === 1 ? 'execução' : 'execuções'} · ${formatDuration(g.wallSeconds)} de relógio`,
    }),
    tiles(kind, g),
  );

  if (view === 'h24') {
    const series = summary.series.filter((p) => p.kind === kind);
    const chart = areaChart(
      [
        { color: COLORS.ram, values: series.map((p) => p.ramPct) },
        { color: COLORS.cpu, values: series.map((p) => p.cpuPct) },
      ],
      `CPU e RAM médios por hora, ${KIND_TITLE[kind]}`,
    );
    if (chart) {
      section.append(
        el('div', { className: 'muted', textContent: 'CPU e RAM médios por hora (% do limite)' }),
        chart,
        el(
          'div',
          { className: 'legend' },
          legendDot(COLORS.cpu, 'CPU'),
          legendDot(COLORS.ram, 'RAM'),
        ),
      );
    }
  }

  if (notebooks.length === 0) {
    section.append(el('div', { className: 'muted', textContent: 'Nada executado neste período.' }));
  } else {
    const maxWall = Math.max(...notebooks.map((n) => n.wallSeconds));
    for (const nb of notebooks.slice(0, MAX_NOTEBOOKS)) section.append(notebookRow(nb, maxWall));
    if (notebooks.length > MAX_NOTEBOOKS) {
      section.append(
        el('div', {
          className: 'muted',
          textContent: `+ ${notebooks.length - MAX_NOTEBOOKS} notebooks`,
        }),
      );
    }
  }
  return section;
}

/** Cartões do consumo acumulado: janela, gráfico e os dois grupos separados. */
export function consumptionCards(
  summary: CollectorSummary,
  view: View,
  onView: (view: View) => void,
): HTMLElement[] {
  const window = summary.windows[view];
  const head = el(
    'section',
    { className: 'card' },
    el(
      'div',
      { className: 'card-head' },
      el('h2', { textContent: 'Consumo acumulado' }),
      segmented(view, onView),
    ),
    el('div', { className: 'muted', textContent: windowLabel(view, window) }),
  );
  const chart = chartCard(view, window);
  if (chart) head.append(chart);
  const notes: string[] = [];
  if (summary.error) notes.push(`Última coleta falhou: ${summary.error}`);
  if (window.batch.measuredSeconds === 0 && window.batch.runs > 0) {
    notes.push(
      'CPU/RAM de commit só aparecem com o repórter dentro do notebook (docs/COLETOR.md).',
    );
  }
  if (summary.mode === 'local' && summary.pollSeconds) {
    const minutes = Math.round(summary.pollSeconds / 60);
    notes.push(
      minutes > 1
        ? `Modo local: leitura a cada ${minutes} min com o Chrome aberto. CPU/RAM são estimativas (picos entre leituras não aparecem).`
        : 'Modo local: só conta enquanto este Chrome está aberto.',
    );
  }
  for (const note of notes) head.append(el('div', { className: 'muted stale', textContent: note }));
  const cards = [head, groupCard('interactive', view, summary), groupCard('batch', view, summary)];
  const history = historyCard(summary);
  if (history) cards.push(history);
  return cards;
}

const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

/** Histórico por notebook: uma célula por dia da semana da cota (mais escura = mais uso). */
function historyCard(summary: CollectorSummary): HTMLElement | null {
  const rows = summary.history;
  if (!rows || rows.length === 0 || !summary.quota?.refreshAt) return null;
  const end = Date.parse(summary.quota.refreshAt);
  if (!Number.isFinite(end)) return null;
  const start = end - 7 * 86_400_000;
  const peak = Math.max(...rows.flatMap((r) => r.days), 1);
  const section = el(
    'section',
    { className: 'card' },
    el('div', { className: 'card-head' }, el('h2', { textContent: 'Histórico por notebook' })),
    el('div', {
      className: 'muted',
      textContent: 'Horas de relógio por dia (UTC), semana da cota.',
    }),
  );
  const head = el('div', { className: 'history-row' }, el('span', { className: 'history-title' }));
  for (let i = 0; i < 7; i++) {
    head.append(
      el('span', {
        className: 'history-day muted',
        textContent: WEEKDAYS[new Date(start + i * 86_400_000).getUTCDay()] ?? '',
      }),
    );
  }
  section.append(head);
  for (const row of rows) {
    const line = el(
      'div',
      { className: 'history-row' },
      el('span', {
        className: 'history-title',
        textContent: row.title,
        title: `${row.title}: ${formatDuration(row.totalSeconds)} na semana`,
      }),
    );
    for (const seconds of row.days) {
      const cell = el('span', {
        className: 'history-cell',
        textContent: seconds > 0 ? formatDuration(seconds) : '',
        title: seconds > 0 ? formatDuration(seconds) : 'sem uso',
      });
      cell.style.opacity = String(seconds > 0 ? 0.25 + 0.75 * (seconds / peak) : 0.08);
      line.append(cell);
    }
    section.append(line);
  }
  return section;
}
