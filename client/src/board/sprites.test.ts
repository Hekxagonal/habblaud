import { describe, expect, it } from 'vitest';
import { AGENT_FRAMES, AGENT_SIZE, BOARD_ICONS, FRAME_SIZE, FRAME_SLICE, PAPER_OUTSET, PAPER_SIZE, PAPER_SLICE, PLATE_SIZE, PLATE_SLICE, SLATE_TILE, agentBuf, frameBuf, paperBuf, paperKindOf, pinBuf, plateBuf, slateBuf, sourceIcon } from './sprites';
import type { PixelBuf } from '../art/core/pixbuf';
import type { ClaudeStatus } from '../../../shared/board';

const OUTLINE = '#2b3245';

const rgb = (b: PixelBuf, x: number, y: number): string => {
  const i = (y * b.w + x) * 4;
  return `#${[b.data[i], b.data[i + 1], b.data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
};
/** A cor e a opacidade de um pixel, para comparar dois. */
const px = (b: PixelBuf, x: number, y: number): string => `${rgb(b, x, y)}/${b.alpha(x, y)}`;
const colors = (b: PixelBuf): Set<string> => {
  const out = new Set<string>();
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) if (b.alpha(x, y) === 255) out.add(rgb(b, x, y));
  return out;
};
const same = (a: PixelBuf, b: PixelBuf): boolean => a.w === b.w && a.h === b.h && a.data.every((v, i) => v === b.data[i]);

describe('papel do card', () => {
  const sheet = PAPER_SIZE - PAPER_OUTSET;

  it('tem o tamanho das fatias do border-image', () => {
    const b = paperBuf('white');
    expect([b.w, b.h]).toEqual([PAPER_SIZE, PAPER_SIZE]);
    expect(PAPER_SLICE.left + PAPER_SLICE.right).toBeLessThan(PAPER_SIZE);
    expect(PAPER_SLICE.top + PAPER_SLICE.bottom).toBeLessThan(PAPER_SIZE);
  });

  it('contorno de 1 px e cantos em degrau', () => {
    const b = paperBuf('white');
    expect(rgb(b, 1, 0)).toBe(OUTLINE);
    expect(rgb(b, 0, 1)).toBe(OUTLINE);
    expect(b.alpha(0, 0)).toBe(0);
    expect(b.alpha(sheet - 1, 0)).toBe(0);
    expect(b.alpha(0, sheet - 1)).toBe(0);
  });

  it('as fatias que esticam são lisas ao longo do lado (o border-image não mostra costura)', () => {
    const b = paperBuf('white');
    const x0 = PAPER_SLICE.left;
    const x1 = PAPER_SIZE - PAPER_SLICE.right;
    const y0 = PAPER_SLICE.top;
    const y1 = PAPER_SIZE - PAPER_SLICE.bottom;
    for (let x = x0; x < x1; x++) for (let y = 0; y < PAPER_SIZE; y++) expect(px(b, x, y)).toBe(px(b, x0, y));
    for (let y = y0; y < y1; y++) for (let x = 0; x < PAPER_SIZE; x++) expect(px(b, x, y)).toBe(px(b, x, y0));
  });

  it('a dobra corta o canto de baixo à direita e a sombra fica fora da folha, meio transparente', () => {
    const b = paperBuf('yellow');
    // O canto da folha foi cortado: ali só há sombra (ou nada).
    expect(b.alpha(sheet - 1, sheet - 1)).toBeLessThan(255);
    let shadow = 0;
    for (let i = 0; i < PAPER_SIZE; i++) {
      for (const [x, y] of [[PAPER_SIZE - 1, i], [i, PAPER_SIZE - 1]] as const) {
        const a = b.alpha(x, y);
        expect(a).toBeLessThan(255);
        if (a > 0) shadow++;
      }
    }
    expect(shadow).toBeGreaterThan(8);
    // Nada de sombra em cima nem à esquerda.
    expect(b.alpha(PAPER_SIZE - 1, 0)).toBe(0);
    expect(b.alpha(0, PAPER_SIZE - 1)).toBe(0);
  });

  it('poucos tons por material (3 a 4, mais o contorno)', () => {
    for (const kind of ['white', 'yellow', 'blue'] as const) expect(colors(paperBuf(kind)).size).toBeLessThanOrEqual(5);
  });

  it('a história sem filhos troca a borda de dentro pela laranja', () => {
    const plain = paperBuf('white');
    const warn = paperBuf('white', { warn: true });
    expect(same(plain, warn)).toBe(false);
    expect(rgb(warn, 3, 1)).toBe('#ef8a1d');
    expect(rgb(warn, 1, 0)).toBe(OUTLINE);
  });

  it('os três papéis são diferentes e o desenho é sempre o mesmo', () => {
    expect(same(paperBuf('white'), paperBuf('yellow'))).toBe(false);
    expect(same(paperBuf('yellow'), paperBuf('blue'))).toBe(false);
    expect(same(paperBuf('blue'), paperBuf('blue'))).toBe(true);
  });

  it('a variante do papel sai da fonte do card', () => {
    expect(paperKindOf({ source: 'azure', createdByClaude: false })).toBe('white');
    expect(paperKindOf({ source: 'gitlab', createdByClaude: false })).toBe('white');
    expect(paperKindOf({ source: 'local', createdByClaude: false })).toBe('yellow');
    expect(paperKindOf({ source: 'local', createdByClaude: true })).toBe('blue');
  });
});

describe('placa, ardósia, moldura e alfinete', () => {
  it('a placa tem as pontas fixas e o meio igual de ponta a ponta', () => {
    const b = plateBuf();
    expect([b.w, b.h]).toEqual([PLATE_SIZE.w, PLATE_SIZE.h]);
    expect(PLATE_SLICE * 2).toBeLessThan(PLATE_SIZE.w);
    for (let x = PLATE_SLICE; x < PLATE_SIZE.w - PLATE_SLICE; x++) for (let y = 0; y < b.h; y++) expect(px(b, x, y)).toBe(px(b, PLATE_SLICE, y));
    expect(b.alpha(0, 0)).toBe(0);
  });

  it('a ardósia é opaca, com poucos tons, e repete igual', () => {
    const b = slateBuf();
    expect([b.w, b.h]).toEqual([SLATE_TILE, SLATE_TILE]);
    for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) expect(b.alpha(x, y)).toBe(255);
    expect(colors(b).size).toBeLessThanOrEqual(4);
    expect(same(b, slateBuf())).toBe(true);
  });

  it('a moldura tem o miolo transparente', () => {
    const b = frameBuf();
    expect([b.w, b.h]).toEqual([FRAME_SIZE, FRAME_SIZE]);
    for (let y = FRAME_SLICE; y < FRAME_SIZE - FRAME_SLICE; y++) for (let x = FRAME_SLICE; x < FRAME_SIZE - FRAME_SLICE; x++) expect(b.alpha(x, y)).toBe(0);
    expect(b.alpha(0, 0)).toBe(255);
    expect(rgb(b, 0, 0)).toBe(OUTLINE);
  });

  it('o alfinete tem contorno e sombra', () => {
    const b = pinBuf();
    expect([b.w, b.h]).toEqual([9, 9]);
    expect(colors(b).has(OUTLINE)).toBe(true);
    expect(b.alpha(0, 0)).toBe(0);
  });
});

describe('selo do agente', () => {
  it('um quadro por passo da animação, lado a lado', () => {
    for (const status of Object.keys(AGENT_FRAMES) as ClaudeStatus[]) {
      const b = agentBuf(status);
      expect([b.w, b.h]).toEqual([AGENT_SIZE * AGENT_FRAMES[status], AGENT_SIZE]);
    }
  });

  it('os quadros de "trabalhando" mudam de um para o outro', () => {
    const b = agentBuf('working');
    const frame = (f: number): string => {
      let s = '';
      for (let y = 0; y < AGENT_SIZE; y++) for (let x = 0; x < AGENT_SIZE; x++) s += px(b, f * AGENT_SIZE + x, y);
      return s;
    };
    expect(frame(0)).not.toBe(frame(1));
    expect(frame(1)).not.toBe(frame(2));
  });

  it('cada estado tem a própria cor', () => {
    const all = (Object.keys(AGENT_FRAMES) as ClaudeStatus[]).map((s) => [...colors(agentBuf(s))].sort().join(','));
    expect(new Set(all).size).toBe(4);
  });
});

describe('ícones', () => {
  it('são SVG em pixels na cor do texto', () => {
    for (const svg of [...Object.values(BOARD_ICONS), sourceIcon('azure'), sourceIcon('gitlab'), sourceIcon('local')]) {
      expect(svg.startsWith('<svg')).toBe(true);
      expect(svg).toContain('currentColor');
      expect(svg).toContain('aria-hidden="true"');
    }
  });

  it('cada fonte tem um ícone diferente', () => {
    expect(new Set([sourceIcon('azure'), sourceIcon('gitlab'), sourceIcon('local')]).size).toBe(3);
  });
});
