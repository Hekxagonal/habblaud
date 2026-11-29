// Fork (Iris): o ícone da Iris, o mesmo do app Android (assistent-iris, ic_launcher_foreground: uma íris vetorial em
// 108x108). Aqui ele vem recortado no círculo de fora, sem a margem do ícone adaptável: vira o selo dela onde os
// agentes têm o selo da conta (barra lateral, cabeçalho da gaveta, etiqueta do nome no canvas). Puro: sem DOM.

/** Um círculo do ícone no espaço do app (108x108). */
export interface IrisCircle {
  cx: number;
  cy: number;
  r: number;
  fill: string;
}

/** Os círculos do ícone do app, de fora para dentro (íris, anel claro, pupila e o brilho). */
export const IRIS_ICON_CIRCLES: readonly IrisCircle[] = [
  { cx: 54, cy: 54, r: 24, fill: '#8b5cf6' },
  { cx: 54, cy: 54, r: 15, fill: '#c4b5fd' },
  { cx: 54, cy: 54, r: 7, fill: '#16141f' },
  { cx: 59, cy: 49, r: 2.5, fill: '#ffffff' },
];

/** O recorte: só o círculo de fora (54 ± 24), sem a margem do ícone adaptável. */
export const IRIS_ICON_VIEWBOX = '30 30 48 48';

/** O SVG do ícone (o tamanho vem do CSS; sem width/height ele ocupa a caixa). */
export function irisIconSvg(title = ''): string {
  const circles = IRIS_ICON_CIRCLES.map((c) => `<circle cx="${c.cx}" cy="${c.cy}" r="${c.r}" fill="${c.fill}"/>`).join('');
  const label = title ? `<title>${escapeXml(title)}</title>` : '';
  const aria = title ? 'role="img"' : 'aria-hidden="true" focusable="false"';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${IRIS_ICON_VIEWBOX}" ${aria}>${label}${circles}</svg>`;
}

/** Os círculos num disco de centro (x, y) e raio r (o círculo de fora vira o disco todo). */
export function irisIconAt(x: number, y: number, r: number): IrisCircle[] {
  const k = r / IRIS_ICON_CIRCLES[0].r;
  const o = IRIS_ICON_CIRCLES[0];
  return IRIS_ICON_CIRCLES.map((c) => ({ cx: x + (c.cx - o.cx) * k, cy: y + (c.cy - o.cy) * k, r: c.r * k, fill: c.fill }));
}

/** O que o desenho no canvas usa (o teste passa um contexto falso). */
export type IrisIconCtx = Pick<CanvasRenderingContext2D, 'beginPath' | 'arc' | 'fill'> & { fillStyle: CanvasRenderingContext2D['fillStyle'] };

/** Desenha o ícone num disco (a etiqueta do nome no canvas, no lugar do selo da conta). */
export function drawIrisIcon(ctx: IrisIconCtx, x: number, y: number, r: number): void {
  for (const c of irisIconAt(x, y, r)) {
    ctx.beginPath();
    ctx.arc(c.cx, c.cy, c.r, 0, Math.PI * 2);
    ctx.fillStyle = c.fill;
    ctx.fill();
  }
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[ch]!);
}
