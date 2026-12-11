import { el, svgEl } from './dom';

export const COLORS = {
  navy: '#1f2d52',
  amber: '#f2a623',
  /** CPU e RAM têm cores próprias para não se confundir com GPU/TPU (azul e âmbar). */
  cpu: '#0f9d8a',
  ram: '#8a4fd3',
  /** Interativas e commits têm cores próprias nos gráficos de consumo acumulado. */
  interactive: '#3b6fd8',
  batch: '#d9480f',
  track: '#e6eaf2',
  grid: '#dfe5ef',
  text: '#6b7488',
};

const WIDTH = 328;

export interface BarGroup {
  label: string;
  /** Horas usadas. */
  used: number;
  /** Horas restantes. */
  remaining: number;
}

function niceMax(value: number): number {
  const steps = [2, 5, 10, 20, 30, 50, 100];
  return steps.find((step) => step >= value) ?? Math.ceil(value / 10) * 10;
}

function hours(value: number): string {
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)}h`;
}

/** Barras lado a lado (usado em âmbar, restante em azul) por acelerador. */
export function barChart(groups: BarGroup[]): SVGSVGElement {
  const height = 140;
  const left = 30;
  const top = 16;
  const bottom = 22;
  const plotHeight = height - top - bottom;
  const max = niceMax(Math.max(1, ...groups.flatMap((g) => [g.used, g.remaining])));
  const svg = svgEl('svg', {
    viewBox: `0 0 ${WIDTH} ${height}`,
    width: '100%',
    role: 'img',
    'aria-label': 'Horas usadas e restantes de cada acelerador',
  });

  for (const fraction of [0, 0.5, 1]) {
    const y = top + plotHeight * (1 - fraction);
    svg.append(
      svgEl('line', { x1: left, x2: WIDTH, y1: y, y2: y, stroke: COLORS.grid, 'stroke-width': 1 }),
      svgEl(
        'text',
        { x: left - 6, y: y + 3, 'text-anchor': 'end', 'font-size': 9, fill: COLORS.text },
        `${Math.round(max * fraction)}h`,
      ),
    );
  }

  const groupWidth = (WIDTH - left) / Math.max(1, groups.length);
  const barWidth = 26;
  groups.forEach((group, index) => {
    const center = left + groupWidth * (index + 0.5);
    const bars: [number, number, string][] = [
      [center - barWidth - 3, group.used, COLORS.amber],
      [center + 3, group.remaining, COLORS.navy],
    ];
    for (const [x, value, color] of bars) {
      const barHeight = Math.max(1, (value / max) * plotHeight);
      const y = top + plotHeight - barHeight;
      svg.append(
        svgEl('rect', { x, y, width: barWidth, height: barHeight, rx: 3, fill: color }),
        svgEl(
          'text',
          {
            x: x + barWidth / 2,
            y: y - 4,
            'text-anchor': 'middle',
            'font-size': 9,
            'font-weight': 600,
            fill: COLORS.navy,
          },
          hours(value),
        ),
      );
    }
    svg.append(
      svgEl(
        'text',
        {
          x: center,
          y: height - 6,
          'text-anchor': 'middle',
          'font-size': 10,
          'font-weight': 600,
          fill: COLORS.text,
        },
        group.label,
      ),
    );
  });
  return svg;
}

/** Anel com o percentual no centro. */
export function donut(percent: number, caption: string): SVGSVGElement {
  const size = 132;
  const radius = 48;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.min(100, Math.max(0, percent));
  const common = { cx: 66, cy: 66, r: radius, fill: 'none', 'stroke-width': 14 };
  return svgEl(
    'svg',
    {
      viewBox: `0 0 ${size} ${size}`,
      width: size,
      height: size,
      role: 'img',
      'aria-label': `${Math.round(clamped)}% ${caption}`,
    },
    svgEl('circle', { ...common, stroke: COLORS.track }),
    svgEl('circle', {
      ...common,
      stroke: COLORS.amber,
      'stroke-linecap': 'round',
      'stroke-dasharray': `${(circumference * clamped) / 100} ${circumference}`,
      transform: 'rotate(-90 66 66)',
    }),
    svgEl(
      'text',
      {
        x: 66,
        y: 68,
        'text-anchor': 'middle',
        'font-size': 24,
        'font-weight': 600,
        fill: COLORS.navy,
      },
      `${Math.round(clamped)}%`,
    ),
    svgEl(
      'text',
      { x: 66, y: 84, 'text-anchor': 'middle', 'font-size': 9, fill: COLORS.text },
      caption,
    ),
  );
}

export interface AreaSeries {
  color: string;
  /** Percentuais de 0 a 100. */
  values: number[];
}

/** Áreas sobrepostas (0 a 100%); devolve `null` com menos de 2 pontos. */
export function areaChart(
  series: AreaSeries[],
  label = 'Uso recente de CPU e RAM',
): SVGSVGElement | null {
  const count = Math.max(0, ...series.map((s) => s.values.length));
  if (count < 2) return null;
  const height = 110;
  const left = 30;
  const top = 8;
  const bottom = 8;
  const plotHeight = height - top - bottom;
  const x = (index: number) => left + ((WIDTH - left) * index) / (count - 1);
  const y = (percent: number) => top + plotHeight * (1 - Math.min(100, Math.max(0, percent)) / 100);
  const svg = svgEl('svg', {
    viewBox: `0 0 ${WIDTH} ${height}`,
    width: '100%',
    role: 'img',
    'aria-label': label,
  });
  for (const fraction of [0, 0.5, 1]) {
    const lineY = top + plotHeight * (1 - fraction);
    svg.append(
      svgEl('line', {
        x1: left,
        x2: WIDTH,
        y1: lineY,
        y2: lineY,
        stroke: COLORS.grid,
        'stroke-width': 1,
      }),
      svgEl(
        'text',
        { x: left - 6, y: lineY + 3, 'text-anchor': 'end', 'font-size': 9, fill: COLORS.text },
        `${Math.round(fraction * 100)}%`,
      ),
    );
  }
  for (const item of series) {
    const line = item.values.map(
      (v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`,
    );
    const base = top + plotHeight;
    const lastX = x(item.values.length - 1).toFixed(1);
    svg.append(
      svgEl('path', {
        d: `${line.join(' ')} L${lastX},${base} L${left},${base} Z`,
        fill: item.color,
        'fill-opacity': 0.3,
      }),
      svgEl('path', {
        d: line.join(' '),
        fill: 'none',
        stroke: item.color,
        'stroke-width': 2,
        'stroke-linejoin': 'round',
      }),
    );
  }
  return svg;
}

const WEEKDAYS = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];

/** Calendário do mês de `today`, com a janela da cota em azul e hoje em âmbar. */
export function calendar(today: Date, windowStart: Date, windowEnd: Date): HTMLElement {
  const year = today.getFullYear();
  const month = today.getMonth();
  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const grid = el('div', { className: 'calendar' });
  for (const letter of WEEKDAYS)
    grid.append(el('span', { className: 'weekday', textContent: letter }));
  for (let blank = 0; blank < firstWeekday; blank++) grid.append(el('span'));
  for (let day = 1; day <= daysInMonth; day++) {
    const noon = new Date(year, month, day, 12).getTime();
    const classes = ['day'];
    if (noon >= windowStart.getTime() && noon < windowEnd.getTime()) classes.push('in-window');
    if (day === today.getDate()) classes.push('today');
    grid.append(el('span', { className: classes.join(' '), textContent: String(day) }));
  }
  return grid;
}

export interface StackedBar {
  label: string;
  /** Horas da primeira série (embaixo). */
  first: number;
  /** Horas da segunda série (em cima). */
  second: number;
  tooltip: string;
}

/** Barras empilhadas em horas (interativas embaixo, commits em cima); `null` se não há barras. */
export function stackedBars(
  bars: StackedBar[],
  colors: [string, string],
  label: string,
  labelEvery = 1,
): SVGSVGElement | null {
  if (bars.length === 0) return null;
  const height = 130;
  const left = 30;
  const top = 10;
  const bottom = 20;
  const plotHeight = height - top - bottom;
  const max = niceMax(Math.max(1, ...bars.map((b) => b.first + b.second)));
  const svg = svgEl('svg', {
    viewBox: `0 0 ${WIDTH} ${height}`,
    width: '100%',
    role: 'img',
    'aria-label': label,
  });
  for (const fraction of [0, 0.5, 1]) {
    const y = top + plotHeight * (1 - fraction);
    svg.append(
      svgEl('line', { x1: left, x2: WIDTH, y1: y, y2: y, stroke: COLORS.grid, 'stroke-width': 1 }),
      svgEl(
        'text',
        { x: left - 6, y: y + 3, 'text-anchor': 'end', 'font-size': 9, fill: COLORS.text },
        `${Math.round(max * fraction)}h`,
      ),
    );
  }
  const slot = (WIDTH - left) / bars.length;
  const barWidth = Math.max(3, slot * 0.68);
  bars.forEach((bar, index) => {
    const x = left + slot * index + (slot - barWidth) / 2;
    const firstHeight = (bar.first / max) * plotHeight;
    const secondHeight = (bar.second / max) * plotHeight;
    const group = svgEl('g', {}, svgEl('title', {}, bar.tooltip));
    if (firstHeight > 0) {
      group.append(
        svgEl('rect', {
          x,
          y: top + plotHeight - firstHeight,
          width: barWidth,
          height: Math.max(1, firstHeight),
          rx: 2,
          fill: colors[0],
        }),
      );
    }
    if (secondHeight > 0) {
      group.append(
        svgEl('rect', {
          x,
          y: top + plotHeight - firstHeight - secondHeight,
          width: barWidth,
          height: Math.max(1, secondHeight),
          rx: 2,
          fill: colors[1],
        }),
      );
    }
    svg.append(group);
    if (index % labelEvery === 0) {
      svg.append(
        svgEl(
          'text',
          {
            x: x + barWidth / 2,
            y: height - 6,
            'text-anchor': 'middle',
            'font-size': 9,
            fill: COLORS.text,
          },
          bar.label,
        ),
      );
    }
  });
  return svg;
}
