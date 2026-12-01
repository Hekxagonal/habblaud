// Academia. Coordenadas de desenho = footprint (base em y = h*TILE).
import { ramp } from '../core/color';
import type { PixelBuf } from '../core/pixbuf';
import { floorSheet, type BufFurniture } from '../core/sprite';
import { M, contact } from './kit';

/** Cor do estofado do banco por variante. */
const PAD: Readonly<Record<string, string>> = { red: '#c94a4a', black: '#3a3f4b', blue: '#3f6fb8' };

/** Anilha vista de lado (disco de pé, face para leste/oeste): retângulo alto de cantos arredondados. */
function plate(b: PixelBuf, x: number, cy: number, w: number, h: number, color: string): void {
  const m = ramp(color, 0.08);
  const y0 = cy - Math.floor(h / 2);
  b.rect(x, y0, w, h, m.base);
  b.vline(x, y0 + 1, y0 + h - 2, m.lt);
  b.vline(x + w - 1, y0 + 1, y0 + h - 2, m.dk);
  b.hline(x, x + w - 1, y0, m.hi);
  b.hline(x, x + w - 1, y0 + h - 1, m.dd);
  b.clear(x, y0);
  b.clear(x + w - 1, y0);
  b.clear(x, y0 + h - 1);
  b.clear(x + w - 1, y0 + h - 1);
}

/**
 * Supino (2x2): banco no sentido norte-sul, com o rack na cabeceira (norte) e a barra com anilhas
 * apoiada nos ganchos, atravessando leste-oeste. Simétrico em torno de x = 15,5.
 */
export function benchPress(variant: string | undefined): BufFurniture {
  const s = floorSheet(2, 2, 16, 6);
  const b = s.buf;
  const frame = M.graphite;
  const steel = M.steel;
  const pad = ramp(PAD[variant ?? 'red'] ?? PAD.red, 0.08);
  const mx = (x: number): number => 31 - x;

  // Base do rack: barra no chão ligando os pés dos dois montantes (passa por baixo do banco).
  b.hline(2, 29, 9, frame.dk);
  b.hline(2, 29, 8, frame.base);
  for (const x of [2, 22]) b.hline(x, x + 7, 10, frame.dd);

  // Montantes do rack, com furos de regulagem e ganchos (J-hooks) na altura da barra.
  for (const x of [5, mx(6)]) {
    b.rect(x, -14, 2, 22, frame.base);
    b.vline(x, -14, 7, frame.lt);
    b.hline(x, x + 1, -14, frame.hi);
    for (let y = -11; y <= 5; y += 3) b.set(x + 1, y, frame.dd);
  }
  for (const x of [4, mx(7)]) b.hline(x, x + 3, -6, frame.dk);

  // Banco: estrutura em T na ponta sul e estofado com costura.
  b.rect(15, 25, 2, 4, frame.base);
  b.vline(15, 25, 28, frame.lt);
  b.hline(11, 20, 29, frame.dk);
  b.hline(11, 20, 28, frame.base);
  b.rect(12, 4, 8, 19, pad.lt);
  b.hline(12, 19, 4, pad.base);
  b.vline(12, 5, 21, pad.hi);
  b.vline(19, 5, 21, pad.base);
  b.hline(13, 18, 10, pad.base); // costura entre encosto e assento
  b.rect(12, 22, 8, 3, pad.base);
  b.hline(12, 19, 24, pad.dk);
  b.vline(19, 22, 24, pad.dk);
  b.set(13, 6, pad.hi);
  b.set(14, 6, pad.hi);
  b.clear(12, 4);
  b.clear(19, 4);

  // Barra apoiada nos ganchos, com colares e anilhas dos dois lados.
  b.hline(-4, 35, -8, steel.hi);
  b.hline(-4, 35, -7, steel.dk);
  for (const x of [3, mx(3)]) b.rect(x, -10, 1, 5, steel.dd);
  plate(b, 0, -7, 3, 15, '#353a48');
  plate(b, mx(2), -7, 3, 15, '#353a48');
  plate(b, -2, -7, 2, 11, '#3f7fd8');
  plate(b, mx(-1), -7, 2, 11, '#3f7fd8');
  for (const x of [-4, mx(-3)]) b.rect(x, -9, 2, 4, steel.base);

  b.outline();
  contact(b, 1, 6, 30, 5, 0.18);
  contact(b, 10, 26, 12, 5, 0.22);
  return { base: s };
}
