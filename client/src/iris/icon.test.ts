// Fork (Iris): o ícone da Iris (o mesmo do app Android, recortado no círculo).
import { describe, expect, it } from 'vitest';
import { drawIrisIcon, IRIS_ICON_CIRCLES, IRIS_ICON_VIEWBOX, irisIconAt, irisIconSvg } from './icon';

describe('ícone da Iris', () => {
  it('tem os círculos do ícone do app (108x108): íris, anel, pupila e brilho', () => {
    expect(IRIS_ICON_CIRCLES).toEqual([
      { cx: 54, cy: 54, r: 24, fill: '#8b5cf6' },
      { cx: 54, cy: 54, r: 15, fill: '#c4b5fd' },
      { cx: 54, cy: 54, r: 7, fill: '#16141f' },
      { cx: 59, cy: 49, r: 2.5, fill: '#ffffff' },
    ]);
  });

  it('o SVG é recortado no círculo de fora, sem margem', () => {
    expect(IRIS_ICON_VIEWBOX).toBe('30 30 48 48');
    const svg = irisIconSvg();
    expect(svg).toContain('viewBox="30 30 48 48"');
    expect(svg).toContain('aria-hidden="true"');
    expect(svg.match(/<circle /g)).toHaveLength(4);
    for (const c of ['#8b5cf6', '#c4b5fd', '#16141f', '#ffffff']) expect(svg).toContain(`fill="${c}"`);
  });

  it('com título, vira imagem com nome (escapado)', () => {
    const svg = irisIconSvg('Iris <3');
    expect(svg).toContain('role="img"');
    expect(svg).toContain('<title>Iris &lt;3</title>');
  });

  it('escala para um disco: o círculo de fora ocupa o raio todo e o brilho fica no lugar', () => {
    const [outer, mid, pupil, glint] = irisIconAt(100, 50, 12);
    expect(outer).toMatchObject({ cx: 100, cy: 50, r: 12 });
    expect(mid.r).toBeCloseTo(7.5);
    expect(pupil.r).toBeCloseTo(3.5);
    expect(glint.cx).toBeCloseTo(102.5);
    expect(glint.cy).toBeCloseTo(47.5);
    expect(glint.r).toBeCloseTo(1.25);
  });

  it('desenha no canvas os quatro círculos, de fora para dentro', () => {
    const calls: string[] = [];
    const ctx = {
      fillStyle: '' as string | CanvasGradient | CanvasPattern,
      beginPath: () => calls.push('begin'),
      arc: (x: number, y: number, r: number) => calls.push(`arc ${x} ${y} ${r}`),
      fill() {
        calls.push(`fill ${String(this.fillStyle)}`);
      },
    };
    drawIrisIcon(ctx, 10, 10, 24);
    expect(calls.filter((c) => c.startsWith('fill'))).toEqual(['fill #8b5cf6', 'fill #c4b5fd', 'fill #16141f', 'fill #ffffff']);
    expect(calls[1]).toBe('arc 10 10 24');
  });
});
