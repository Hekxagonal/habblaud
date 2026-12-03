// Fork (Board): o desenho dos cards de verdade na ardósia do quadro de pé (`blackboard_stand`, rects.board), no jeito
// das partes dinâmicas da arte (client/src/art/dynamic.ts): só fillRect com coordenadas inteiras, em pixels do mundo,
// sem texto (um papel tem 6 px de largura: a ref e o título ficam na dica, board/world-ui.ts).
//
// Cada papel repete o card da tela do quadro em miniatura: a folha na cor do papel (branca para Azure e GitLab,
// post-it amarelo para os locais), a faixa do topo na cor da fonte (board/palette.ts) e, no canto de baixo, a luz do
// selo do agente (verde piscando = trabalhando, âmbar piscando = aguardando, azul = finalizou, vermelho = falhou).
// O quadro da recepção ganha embaixo uma faixa com a proporção dos cards por coluna e, durante um sync, um giz girando.
import type { BoardSource, ClaudeStatus, SourceStatus } from '../../../shared/board';
import { mix, ramp, shade } from '../art/core/color';
import { AGENT_GLOW, CHALK, OUTLINE, PAPERS, STRIPS, TONES_DARK } from './palette';
import { countsBar, type WorldNote } from './world';

type Ctx = Pick<CanvasRenderingContext2D, 'fillStyle' | 'fillRect'>;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A ardósia para a qual as posições abaixo foram feitas (a do `blackboard_stand`: 24x15). */
export const SLATE_SIZE = { w: 24, h: 15 } as const;

/** Onde fica cada papel na ardósia, na ordem dos pregos (o do meio um pixel abaixo, como bilhetes pregados à mão). */
export const NOTE_SLOTS: readonly Rect[] = [
  { x: 1, y: 2, w: 6, h: 8 },
  { x: 9, y: 3, w: 6, h: 8 },
  { x: 17, y: 2, w: 6, h: 8 },
];

/** A faixa das colunas e o giz do sync, no rodapé da ardósia da recepção. */
export const COUNTS_RECT: Rect = { x: 1, y: 12, w: 18, h: 2 };
export const SYNC_RECT: Rect = { x: 20, y: 11, w: 3, h: 3 };

/** O tom de cada coluna na faixa (os mesmos das etiquetas da tela do quadro, claros como giz). */
export const STATUS_TONE: Readonly<Record<SourceStatus, string>> = {
  todo: TONES_DARK.gray.fg,
  doing: TONES_DARK.blue.fg,
  review: TONES_DARK.purple.fg,
  validation: TONES_DARK.gold.fg,
  done: TONES_DARK.green.fg,
};

const SLATE_SHADOW = ramp('#2f4a3f', 0.05).dd;
const PIN = ramp('#e05a5a', 0.1);

const paperOf = (source: BoardSource) => PAPERS[source === 'local' ? 'yellow' : 'white'];

function fill(ctx: Ctx, x: number, y: number, w: number, h: number, color: string): void {
  if (w <= 0 || h <= 0) return;
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

/** A cor da luz do selo agora (as dos estados ativos piscam). */
export function agentLight(status: ClaudeStatus, now: number, k = 0): string {
  const glow = AGENT_GLOW[status];
  if (status === 'working') return Math.floor(now / 600 + k) % 2 === 0 ? glow : mix(glow, '#ffffff', 0.55);
  if (status === 'waiting') return Math.floor(now / 450 + k) % 2 === 0 ? glow : shade(glow, -0.38);
  return glow;
}

/** Um papel no retângulo `r` (px do mundo). */
function drawNote(ctx: Ctx, r: Rect, note: WorldNote, now: number, k: number): void {
  const paper = paperOf(note.source);
  const p = ramp(paper.base, 0.05);
  const strip = STRIPS[note.source];
  // A sombra do papel na ardósia (embaixo e à direita).
  fill(ctx, r.x + 1, r.y + r.h, r.w, 1, SLATE_SHADOW);
  fill(ctx, r.x + r.w, r.y + 1, 1, r.h, SLATE_SHADOW);
  fill(ctx, r.x, r.y, r.w, r.h, p.base);
  fill(ctx, r.x + r.w - 1, r.y + 2, 1, r.h - 2, p.dk);
  fill(ctx, r.x, r.y + r.h - 1, r.w, 1, p.dk);
  // A faixa da fonte.
  fill(ctx, r.x, r.y, r.w, 1, strip.bg);
  fill(ctx, r.x, r.y + 1, r.w, 1, strip.edge);
  // Duas linhas de texto (a de baixo mais curta: o selo fica no canto).
  const ink = mix(paper.base, paper.muted, 0.6);
  fill(ctx, r.x + 1, r.y + 3, r.w - 2, 1, ink);
  fill(ctx, r.x + 1, r.y + 5, note.claude ? 1 : r.w - 3, 1, ink);
  if (note.claude) {
    // O selo do agente: uma luz de 2x2 numa base escura, no canto de baixo à direita.
    const lx = r.x + r.w - 4;
    const ly = r.y + r.h - 4;
    fill(ctx, lx, ly, 3, 3, OUTLINE);
    fill(ctx, lx + 1, ly, 2, 2, agentLight(note.claude, now, k));
  }
  // A tachinha, no meio do topo.
  const cx = r.x + Math.floor(r.w / 2);
  fill(ctx, cx - 1, r.y - 1, 1, 1, PIN.lt);
  fill(ctx, cx, r.y - 1, 1, 1, PIN.base);
  fill(ctx, cx, r.y, 1, 1, PIN.dk);
}

/** Os papéis na ardósia `slate` (px do mundo). Devolve onde cada um ficou, na mesma ordem (para o clique). */
export function drawNotes(ctx: Ctx, slate: Rect, notes: readonly WorldNote[], now: number): Rect[] {
  const out: Rect[] = [];
  const n = Math.min(notes.length, NOTE_SLOTS.length);
  for (let i = 0; i < n; i++) {
    const s = NOTE_SLOTS[i];
    const r = { x: Math.round(slate.x) + s.x, y: Math.round(slate.y) + s.y, w: s.w, h: s.h };
    drawNote(ctx, r, notes[i], now, i);
    out.push(r);
  }
  return out;
}

/** A faixa com a proporção dos cards por coluna (quadro da recepção). */
export function drawCounts(ctx: Ctx, slate: Rect, counts: Readonly<Record<SourceStatus, number>>): void {
  const x0 = Math.round(slate.x) + COUNTS_RECT.x;
  const y0 = Math.round(slate.y) + COUNTS_RECT.y;
  let x = x0;
  for (const seg of countsBar(counts, COUNTS_RECT.w)) {
    const tone = STATUS_TONE[seg.status];
    fill(ctx, x, y0, seg.w, 1, tone);
    fill(ctx, x, y0 + 1, seg.w, 1, shade(tone, -0.22));
    x += seg.w;
  }
}

/** A volta do giz: as 8 casas da borda de um 3x3, no sentido do relógio. */
const ORBIT: readonly (readonly [number, number])[] = [[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [1, 2], [0, 2], [0, 1]];

/** O sinal de sincronizando: um ponto de giz dando voltas, com o rastro apagando atrás. */
export function drawSyncCue(ctx: Ctx, slate: Rect, now: number): void {
  const x0 = Math.round(slate.x) + SYNC_RECT.x;
  const y0 = Math.round(slate.y) + SYNC_RECT.y;
  const head = Math.floor(now / 110) % ORBIT.length;
  for (let i = 0; i < 4; i++) {
    const [dx, dy] = ORBIT[(head - i + ORBIT.length) % ORBIT.length];
    fill(ctx, x0 + dx, y0 + dy, 1, 1, mix('#2f4a3f', CHALK, 1 - i * 0.26));
  }
}
