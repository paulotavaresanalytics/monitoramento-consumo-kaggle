type Child = Node | string | null | undefined | false;

/**
 * Cria elementos sem `innerHTML`: textos entram sempre como `textContent`, então títulos de
 * notebooks e mensagens vindas do Kaggle nunca são interpretados como HTML.
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<
    Record<'className' | 'textContent' | 'title' | 'href' | 'type' | 'target', string>
  > = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) (node as unknown as Record<string, string>)[key] = value;
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child);
  }
  return node;
}

export function bar(
  percent: number,
  tone: '' | 'ok' | 'warn' | 'bad' = '',
  kind: '' | 'cpu' | 'ram' | 'batch' | 'interactive' = '',
): HTMLElement {
  const fill = el('span');
  fill.style.width = `${Math.min(100, Math.max(0, percent)).toFixed(1)}%`;
  const track = el('div', { className: `bar ${kind} ${tone}`.replace(/\s+/g, ' ').trim() }, fill);
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-valuenow', String(Math.round(percent)));
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  return track;
}

/** Barra fica vermelha acima de 90% de uso, amarela acima de 75%. */
export function usageTone(percent: number): 'ok' | 'warn' | 'bad' {
  if (percent >= 90) return 'bad';
  if (percent >= 75) return 'warn';
  return 'ok';
}

/** Cria elementos SVG; textos entram como nós de texto, nunca como HTML. */
export function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  ...children: (Node | string)[]
): SVGElementTagNameMap[K] {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  for (const child of children) node.append(child);
  return node;
}
