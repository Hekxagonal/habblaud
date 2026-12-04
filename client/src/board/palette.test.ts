import { describe, expect, it } from 'vitest';
import { BOARD_COLORS } from '../../../shared/board';
import { OUTLINE, PAPERS, PLATE, PLATE_INK, STRIPS, TONES_DARK, TONES_PAPER, boardColor, contrast, luminance, paletteCss } from './palette';

/** Contraste mínimo do texto pequeno (WCAG AA). */
const AA = 4.5;
const PANEL = '#141821';

describe('contraste', () => {
  it('a conta do WCAG: preto no branco dá 21', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#777777', '#777777')).toBe(1);
    expect(luminance('#ffffff')).toBeCloseTo(1, 5);
  });

  it('as etiquetas passam em AA nos painéis escuros', () => {
    for (const c of BOARD_COLORS) {
      expect(contrast(TONES_DARK[c].fg, TONES_DARK[c].bg), `${c} sobre o próprio fundo`).toBeGreaterThanOrEqual(AA);
      // A tracejada (camada local) não tem fundo: o texto fica direto no painel.
      expect(contrast(TONES_DARK[c].fg, PANEL), `${c} sobre o painel`).toBeGreaterThanOrEqual(AA);
    }
  });

  it('as etiquetas passam em AA sobre cada papel', () => {
    for (const c of BOARD_COLORS) {
      expect(contrast(TONES_PAPER[c].fg, TONES_PAPER[c].bg), `${c} sobre o próprio fundo`).toBeGreaterThanOrEqual(AA);
      for (const [kind, paper] of Object.entries(PAPERS)) expect(contrast(TONES_PAPER[c].fg, paper.base), `${c} sobre o papel ${kind}`).toBeGreaterThanOrEqual(AA);
    }
  });

  it('a tinta e a tinta fraca passam em AA em cada papel', () => {
    for (const [kind, paper] of Object.entries(PAPERS)) {
      expect(contrast(paper.ink, paper.base), `tinta no papel ${kind}`).toBeGreaterThanOrEqual(7);
      expect(contrast(paper.muted, paper.base), `tinta fraca no papel ${kind}`).toBeGreaterThanOrEqual(AA);
    }
  });

  it('o texto das faixas das fontes e o das placas passam em AA', () => {
    for (const [source, strip] of Object.entries(STRIPS)) expect(contrast(strip.ink, strip.bg), `faixa ${source}`).toBeGreaterThanOrEqual(AA);
    expect(contrast(PLATE_INK, PLATE)).toBeGreaterThanOrEqual(AA);
  });

  it('as cores fixas do board.css sobre o papel também', () => {
    // .bd-card__warn, .bd-card__pinned, .bd-kids__more e o checklist completo.
    for (const ink of ['#8a3a00', '#9c1c1c', '#1f4f96', '#1b653a']) for (const paper of Object.values(PAPERS)) expect(contrast(ink, paper.base), ink).toBeGreaterThanOrEqual(AA);
  });

  it('o contorno se destaca de cada papel', () => {
    for (const paper of Object.values(PAPERS)) expect(contrast(OUTLINE, paper.base)).toBeGreaterThanOrEqual(7);
  });
});

describe('paletteCss', () => {
  const css = paletteCss();

  it('tem uma regra por cor nos painéis e outra no papel', () => {
    for (const c of BOARD_COLORS) {
      expect(css).toContain(`.bd-tag--${c}{--tg-fg:${TONES_DARK[c].fg}`);
      expect(css).toContain(`.bd-paper .bd-tag--${c}{--tg-fg:${TONES_PAPER[c].fg}`);
    }
  });

  it('tem os papéis, as faixas e as cores da tela', () => {
    for (const kind of Object.keys(PAPERS)) expect(css).toContain(`.bd-paper--${kind}{--paper:`);
    for (const source of Object.keys(STRIPS)) expect(css).toContain(`.bd-src--${source}{--strip:`);
    expect(css).toContain(`.bd-screen,.bd-office{--bd-outline:${OUTLINE}`);
  });
});

describe('boardColor', () => {
  it('cor desconhecida vira cinza', () => {
    expect(boardColor('blue')).toBe('blue');
    expect(boardColor('rosa-choque')).toBe('gray');
    expect(boardColor(null)).toBe('gray');
    expect(boardColor(undefined)).toBe('gray');
  });
});
