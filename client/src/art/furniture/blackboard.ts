// Quadro negro de parede (mount 'wall'), onde se pregam bilhetes. Coordenadas de desenho como em
// wall.ts: x = 0 na borda esquerda do trecho, y = 0 na linha do rodapé.
import { ramp } from '../core/color';
import type { PixelBuf } from '../core/pixbuf';
import { rectAt, wallSheet, type BufFurniture } from '../core/sprite';
import { M } from './kit';

/** Quantos papéis cabem no quadro (state 0 = vazio .. 3 = cheio). */
export const BLACKBOARD_NOTES = 3;

const SLATE = ramp('#2f4a3f', 0.05);
const CHALK = 'rgba(232,238,230,0.55)';
const CHALK_FAINT = 'rgba(232,238,230,0.16)';

interface Note {
  x: number;
  y: number;
  w: number;
  h: number;
  paper: string;
  ink: string;
  /** 'pin' = tachinha colorida no topo; 'tape' = fita adesiva translúcida. */
  hold: 'pin' | 'tape';
  pin?: string;
  /** Canto inferior direito dobrado. */
  fold?: boolean;
}

/** As posições fixas, na ordem em que os papéis são pregados. */
const NOTES: readonly Note[] = [
  { x: 6, y: -24, w: 7, h: 9, paper: '#f4f1e8', ink: '#8a93a6', hold: 'pin', pin: '#e05a5a', fold: true },
  { x: 15, y: -22, w: 6, h: 6, paper: '#f6d75a', ink: '#b08a2a', hold: 'pin', pin: '#3f7fd8' },
  { x: 22, y: -24, w: 5, h: 7, paper: '#f29bb8', ink: '#b5587a', hold: 'tape' },
];

function note(b: PixelBuf, n: Note): void {
  const p = ramp(n.paper, 0.05);
  // Sombra do papel no quadro (abaixo e à direita).
  b.hline(n.x + 1, n.x + n.w, n.y + n.h, SLATE.dd);
  b.vline(n.x + n.w, n.y + 1, n.y + n.h, SLATE.dd);
  b.rect(n.x, n.y, n.w, n.h, p.base);
  b.hline(n.x, n.x + n.w - 1, n.y, p.lt);
  b.vline(n.x + n.w - 1, n.y + 1, n.y + n.h - 1, p.dk);
  // Linhas de texto curtas.
  for (let y = n.y + 2, i = 0; y < n.y + n.h - 1; y += 2, i++) {
    const len = n.w - 3 - (i % 2);
    if (len > 0) b.hline(n.x + 1, n.x + len, y, n.ink);
  }
  if (n.fold) {
    const fx = n.x + n.w - 1;
    const fy = n.y + n.h - 1;
    b.set(fx, fy, SLATE.dd);
    b.set(fx - 1, fy, p.dk);
    b.set(fx, fy - 1, p.dk);
  }
  if (n.hold === 'pin') {
    const cx = n.x + Math.floor(n.w / 2);
    const pin = ramp(n.pin ?? '#e05a5a', 0.1);
    b.set(cx, n.y - 1, pin.base);
    b.set(cx - 1, n.y - 1, pin.lt);
    b.set(cx, n.y, pin.dk);
    b.set(cx - 1, n.y - 2, pin.hi);
  } else {
    b.rect(n.x + 1, n.y - 1, n.w - 2, 2, 'rgba(236,240,245,0.55)');
  }
}

/** Quadro negro 2 tiles: moldura de madeira, ardósia verde-escura com marcas de giz e bandeja. */
export function blackboard(state: number): BufFurniture {
  const s = wallSheet(2);
  const b = s.buf;
  const wood = M.oakDark;
  const x = 2;
  const y = -27;
  const w = 28;
  const h = 19;

  // Moldura.
  b.rect(x, y, w, h, wood.base);
  b.hline(x, x + w - 1, y, wood.hi);
  b.vline(x, y, y + h - 1, wood.lt);
  b.vline(x + w - 1, y, y + h - 1, wood.dk);
  b.hline(x, x + w - 1, y + h - 1, wood.dk);

  // Ardósia, com a borda de cima/esquerda na sombra da moldura.
  const ix = x + 2;
  const iy = y + 2;
  const iw = w - 4;
  const ih = h - 4;
  b.rect(ix, iy, iw, ih, SLATE.base);
  b.hline(ix, ix + iw - 1, iy, SLATE.dk);
  b.vline(ix, iy, iy + ih - 1, SLATE.dk);

  // Marcas de giz apagado (manchas largas e quase transparentes) e um rabisco esquecido no canto.
  b.line(ix + 3, iy + 10, ix + 12, iy + 8, CHALK_FAINT, 2);
  b.line(ix + 14, iy + 12, ix + 22, iy + 11, CHALK_FAINT, 2);
  b.hline(ix + 16, ix + 21, iy + 4, CHALK_FAINT);
  b.hline(ix + 2, ix + 5, iy + ih - 3, CHALK);
  b.set(ix + 7, iy + ih - 3, CHALK);
  b.hline(ix + 9, ix + 10, iy + ih - 3, CHALK);

  // Bandeja com giz e apagador.
  b.rect(x + 2, y + h, w - 4, 2, wood.base);
  b.hline(x + 2, x + w - 3, y + h, wood.lt);
  b.rect(x + 6, y + h - 1, 3, 1, '#f4f4ef');
  b.rect(x + 10, y + h - 1, 2, 1, '#f2c14e');
  b.rect(x + w - 11, y + h - 2, 5, 2, '#5a4a3a');
  b.hline(x + w - 11, x + w - 7, y + h - 1, '#d9d4c8');

  const n = Math.max(0, Math.min(BLACKBOARD_NOTES, Math.floor(state)));
  for (let i = 0; i < n; i++) note(b, NOTES[i]);

  b.outline();
  for (let yy = y; yy <= y + h + 2; yy++) b.under(x + w, yy, 'rgba(30,34,52,0.16)');
  for (let xx = x + 1; xx <= x + w; xx++) b.under(xx, y + h + 2, 'rgba(30,34,52,0.16)');
  s.rects = { board: rectAt(s, ix, iy, iw, ih) };
  return { base: s };
}
