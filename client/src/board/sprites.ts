// Fork (Board): os sprites do quadro, feitos em código (nenhum arquivo de imagem), no mesmo jeito do módulo de arte
// (client/src/art/api.ts): luz de cima e da esquerda, contorno de 1 px cinza-azulado escuro, 3 a 4 tons por material.
// Cada sprite é desenhado num PixelBuf (puro, testado em sprites.test.ts) em 1x e vira uma data URL que o CSS usa
// ampliada por um fator inteiro (PX), com `image-rendering: pixelated`: o papel e a placa como `border-image` (as
// bordas não esticam), a ardósia como fundo repetido, o alfinete e o selo do agente como fundo de um elemento.
import { mix, ramp, shade, withAlpha } from '../art/core/color';
import { PixelBuf } from '../art/core/pixbuf';
import { pixelIcon } from '../ui/icons';
import type { BoardSource, ClaudeStatus, MrSource } from '../../../shared/board';
import { AGENT_GLOW, CHALK, OUTLINE, PAPERS, PLATE, SLATE, WARN, WOOD, type PaperKind } from './palette';

/** Pixels de tela por pixel de sprite. */
export const PX = 2;

const SHADOW = '#0b0f14';

// ---------------------------------------------------------------- papel (o card)

/** Tamanho do sprite do papel e as fatias do border-image (em px do sprite): cima, direita, baixo, esquerda. */
export const PAPER_SIZE = 14;
export const PAPER_SLICE = { top: 3, right: 7, bottom: 7, left: 3 } as const;
/** Quanto do sprite fica para fora da caixa do card: a sombra em degrau, à direita e embaixo. */
export const PAPER_OUTSET = 2;
/** Lado da folha dentro do sprite (com o contorno); o resto é a sombra. */
const SHEET = PAPER_SIZE - PAPER_OUTSET;
/** Tamanho da dobra do canto de baixo à direita. */
const FOLD = 3;

/**
 * Uma folha de papel pregada no quadro: contorno, luz em cima e à esquerda, borda escura embaixo e à direita, cantos
 * em degrau, o canto de baixo à direita dobrado e uma sombra dura em dois degraus. `warn` troca a borda de dentro
 * pela laranja da história sem filhos.
 */
export function paperBuf(kind: PaperKind, opts: { warn?: boolean } = {}): PixelBuf {
  const b = new PixelBuf(PAPER_SIZE, PAPER_SIZE);
  const p = ramp(PAPERS[kind].base, 0.045);
  const last = SHEET - 1; // coluna e linha do contorno de fora
  const inner = last - 1; // última coluna e linha do papel
  b.rect(0, 0, SHEET, SHEET, OUTLINE);
  b.rect(1, 1, SHEET - 2, SHEET - 2, p.base);
  b.hline(1, inner, 1, opts.warn ? WARN : p.hi);
  b.vline(1, 1, inner, opts.warn ? WARN : p.hi);
  b.hline(1, inner, inner, opts.warn ? shade(WARN, -0.08) : p.dk);
  b.vline(inner, 1, inner, opts.warn ? shade(WARN, -0.08) : p.dk);
  // Cantos em degrau (o de baixo à direita é a dobra).
  b.clear(0, 0);
  b.clear(last, 0);
  b.clear(0, last);
  // A dobra: corta o canto na diagonal, fecha o contorno por ela e desenha a ponta virada.
  const diag = 2 * inner - FOLD;
  for (let y = 0; y < SHEET; y++) {
    for (let x = 0; x < SHEET; x++) {
      if (x + y > diag) b.clear(x, y);
      else if (x + y === diag && x >= inner - FOLD && y >= inner - FOLD) b.set(x, y, OUTLINE);
    }
  }
  for (let i = 0; i < FOLD; i++) b.set(inner - 1 - i, inner - FOLD + i, p.hi);
  for (let i = 0; i < FOLD - 1; i++) b.set(inner - 2 - i, inner - FOLD + i, p.dk);
  hardShadow(b);
  return b;
}

/** Sombra dura embaixo e à direita, em dois degraus (o de perto mais escuro), calculada sobre a silhueta atual. */
function hardShadow(b: PixelBuf, near = 0.42, far = 0.2): void {
  const solid = (x: number, y: number) => b.alpha(x, y) > 0;
  const marks: [number, number, number][] = [];
  for (let y = 0; y < b.h; y++) {
    for (let x = 0; x < b.w; x++) {
      if (solid(x, y)) continue;
      if (solid(x - 1, y - 1)) marks.push([x, y, near]);
      else if (solid(x - 2, y - 2)) marks.push([x, y, far]);
    }
  }
  for (const [x, y, a] of marks) b.set(x, y, withAlpha(SHADOW, a));
}

// ---------------------------------------------------------------- alfinete (card fixado)

const PIN_ROWS = ['..ooo..', '.ohhro.', 'ohhrrdo', 'orrrrdo', 'orrrddo', '.orddo.', '..ooo..'] as const;

/** A cabeça de um alfinete, vista de frente, com o brilho em cima à esquerda e a sombra no papel. */
export function pinBuf(color = '#e2504f'): PixelBuf {
  const b = new PixelBuf(9, 9);
  const r = ramp(color, 0.1);
  b.stamp(PIN_ROWS, 0, 0, { o: OUTLINE, h: r.hi, r: r.base, d: r.dk });
  hardShadow(b, 0.36, 0.16);
  return b;
}

// ---------------------------------------------------------------- placa da coluna

export const PLATE_SIZE = { w: 16, h: 13 } as const;
/** Fatias do border-image da placa (só as laterais: a altura é fixa). */
export const PLATE_SLICE = 6;

/** A plaquinha de madeira clara com dois parafusos, presa no topo de cada coluna. */
export function plateBuf(): PixelBuf {
  const { w, h } = PLATE_SIZE;
  const b = new PixelBuf(w, h);
  const p = ramp(PLATE, 0.07);
  const bottom = h - 2; // a última linha é a sombra
  b.rect(0, 0, w, bottom + 1, OUTLINE);
  b.rect(1, 1, w - 2, bottom - 1, p.base);
  b.hline(1, w - 2, 1, p.hi);
  b.vline(1, 2, bottom - 2, p.lt);
  b.hline(1, w - 2, bottom - 1, p.dd);
  b.hline(1, w - 2, bottom - 2, p.dk);
  b.vline(w - 2, 2, bottom - 2, p.dk);
  for (const [x, y] of [[0, 0], [w - 1, 0], [0, bottom], [w - 1, bottom]] as const) b.clear(x, y);
  // Parafusos: cabeça escura com um ponto de luz.
  const mid = Math.floor(bottom / 2);
  for (const x of [3, w - 5]) {
    b.rect(x, mid - 1, 2, 2, shade(PLATE, -0.32));
    b.set(x, mid - 1, p.hi);
  }
  for (let x = 2; x < w; x++) b.set(x, h - 1, withAlpha(SHADOW, 0.34));
  return b;
}

// ---------------------------------------------------------------- ardósia e moldura

export const SLATE_TILE = 32;

/** Sorteio determinístico por pixel (o mesmo desenho a cada vez). */
function noise(x: number, y: number, seed: number): number {
  let n = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

/** Um ladrilho da ardósia: a cor de base com grãos mais claros e mais escuros e riscos de giz apagado. */
export function slateBuf(): PixelBuf {
  const b = new PixelBuf(SLATE_TILE, SLATE_TILE);
  const light = mix(SLATE, CHALK, 0.07);
  const dark = shade(SLATE, -0.025);
  b.rect(0, 0, SLATE_TILE, SLATE_TILE, SLATE);
  for (let y = 0; y < SLATE_TILE; y++) {
    for (let x = 0; x < SLATE_TILE; x++) {
      const n = noise(x, y, 7);
      if (n < 0.045) b.set(x, y, light);
      else if (n > 0.93) b.set(x, y, dark);
    }
  }
  // Riscos curtos de giz mal apagado.
  for (let i = 0; i < 5; i++) {
    const x = Math.floor(noise(i, 1, 21) * (SLATE_TILE - 8));
    const y = Math.floor(noise(i, 2, 22) * SLATE_TILE);
    const len = 3 + Math.floor(noise(i, 3, 23) * 5);
    b.hline(x, x + len, y, mix(SLATE, CHALK, 0.05));
  }
  return b;
}

export const FRAME_SIZE = 12;
/** Fatia do border-image da moldura: 4 px de madeira e 1 px de sombra dela sobre a ardósia. */
export const FRAME_SLICE = 5;

/** A moldura de madeira do quadro (o miolo fica transparente: a ardósia é o fundo do elemento). */
export function frameBuf(): PixelBuf {
  const n = FRAME_SIZE;
  const b = new PixelBuf(n, n);
  const w = ramp(WOOD, 0.07);
  for (let i = 0; i < 4; i++) {
    const c = i === 0 ? OUTLINE : i === 1 ? w.lt : i === 2 ? w.base : w.dk;
    // Luz de cima e da esquerda: os lados de baixo e da direita ficam um tom abaixo.
    const lower = i === 0 ? OUTLINE : i === 1 ? w.base : i === 2 ? w.dk : w.dd;
    b.hline(i, n - 1 - i, i, c);
    b.vline(i, i, n - 1 - i, c);
    b.hline(i, n - 1 - i, n - 1 - i, lower);
    b.vline(n - 1 - i, i, n - 1 - i, lower);
  }
  // Junta dos cantos (meia-esquadria).
  for (let i = 1; i < 4; i++) for (const [x, y] of [[i, i], [n - 1 - i, i], [i, n - 1 - i], [n - 1 - i, n - 1 - i]] as const) b.set(x, y, w.dd);
  // A sombra da moldura sobre a ardósia, em cima e à esquerda.
  b.hline(4, n - 5, 4, withAlpha(SHADOW, 0.38));
  b.vline(4, 5, n - 5, withAlpha(SHADOW, 0.38));
  return b;
}

// ---------------------------------------------------------------- selo do agente

export const AGENT_SIZE = 9;
/** Quadros da animação de cada estado (lado a lado no sprite). */
export const AGENT_FRAMES: Readonly<Record<ClaudeStatus, number>> = { working: 4, waiting: 2, done: 1, failed: 1 };

const HEAD_ROWS = ['....a....', '....n....', '.ooooooo.', 'ohlllllbo', 'olsssssdo', 'olsssssdo', 'olsssssdo', 'obdddddbo', '.ooooooo.'] as const;

/**
 * A cabeça de um robozinho com a tela do rosto acesa na cor do estado. Trabalhando: os olhos correm de um lado ao
 * outro e a antena pisca. Aguardando: a antena pisca e os olhos viram um traço. Finalizou e falhou: parados.
 */
export function agentBuf(status: ClaudeStatus): PixelBuf {
  const frames = AGENT_FRAMES[status];
  const b = new PixelBuf(AGENT_SIZE * frames, AGENT_SIZE);
  const body = ramp('#c5cfe2', 0.08);
  const glow = AGENT_GLOW[status];
  const screen = '#1a2030';
  for (let f = 0; f < frames; f++) {
    const x0 = f * AGENT_SIZE;
    const antennaOn = status === 'working' ? f % 2 === 0 : status === 'waiting' ? f === 0 : status === 'done';
    b.stamp(HEAD_ROWS, x0, 0, { o: OUTLINE, n: OUTLINE, a: antennaOn ? glow : shade(glow, -0.3), h: body.hi, l: body.lt, b: body.base, d: body.dk, s: screen });
    if (status === 'working') {
      const shift = [-1, 0, 1, 0][f];
      b.set(x0 + 3 + shift, 5, glow);
      b.set(x0 + 5 + shift, 5, glow);
    } else if (status === 'waiting') {
      b.hline(x0 + 3, x0 + 5, 5, f === 0 ? glow : shade(glow, -0.22));
    } else if (status === 'done') {
      // Olhos sorrindo: ^ ^
      b.set(x0 + 2, 5, glow);
      b.set(x0 + 3, 4, glow);
      b.set(x0 + 5, 4, glow);
      b.set(x0 + 6, 5, glow);
    } else {
      // Um X no rosto.
      for (const [x, y] of [[3, 4], [5, 4], [4, 5], [3, 6], [5, 6]] as const) b.set(x0 + x, y, glow);
    }
  }
  return b;
}

// ---------------------------------------------------------------- do buffer para o CSS

/** O buffer como PNG em data URL (só no navegador). */
export function bufDataUrl(buf: PixelBuf): string {
  const c = document.createElement('canvas');
  c.width = buf.w;
  c.height = buf.h;
  c.getContext('2d')?.putImageData(new ImageData(buf.data, buf.w, buf.h), 0, 0);
  return c.toDataURL('image/png');
}

let installed: Record<string, string> | null = null;

/** As variáveis CSS com os sprites (`--bd-spr-...`), geradas uma vez por página. */
export function spriteVars(): Readonly<Record<string, string>> {
  if (installed) return installed;
  const vars: Record<string, string> = {};
  const put = (name: string, buf: PixelBuf) => (vars[`--bd-spr-${name}`] = `url("${bufDataUrl(buf)}")`);
  for (const kind of Object.keys(PAPERS) as PaperKind[]) {
    put(`paper-${kind}`, paperBuf(kind));
    put(`paper-${kind}-warn`, paperBuf(kind, { warn: true }));
  }
  put('pin', pinBuf());
  put('plate', plateBuf());
  put('slate', slateBuf());
  put('frame', frameBuf());
  for (const status of Object.keys(AGENT_FRAMES) as ClaudeStatus[]) put(`agent-${status}`, agentBuf(status));
  installed = vars;
  return vars;
}

/** Põe os sprites nas variáveis CSS do elemento (a raiz da tela do quadro). Sem canvas (teste), não faz nada. */
export function installSprites(root: HTMLElement): void {
  try {
    for (const [name, value] of Object.entries(spriteVars())) root.style.setProperty(name, value);
    // Só com os sprites no lugar o CSS troca as cores lisas pelas imagens.
    root.classList.add('has-sprites');
  } catch (err) {
    // Sem os sprites a tela continua usável: o CSS tem cores lisas por baixo.
    console.warn('[board] não foi possível gerar os sprites', err);
  }
}

// ---------------------------------------------------------------- ícones em pixels (SVG, como em ui/icons.ts)

const ic = (rows: readonly string[]): string => pixelIcon(rows);

/** Ícones do quadro. Os das fontes são genéricos de propósito (nuvem, ramo, monitor): nenhum é a marca de ninguém. */
export const BOARD_ICONS = {
  /** O botão da barra do topo: um quadro com duas colunas de papéis. */
  board: ic(['##########', '#........#', '#.###.##.#', '#.###.##.#', '#.###.##.#', '#.###....#', '#.###.##.#', '#.....##.#', '#........#', '##########']),
  link: ic(['..#####', '.....##', '....#.#', '...#..#', '..#...#', '.#.....', '#......']),
  more: ic(['##', '##', '..', '##', '##', '..', '##', '##']),
  pin: ic(['..###..', '..###..', '..###..', '.#####.', '#######', '...#...', '...#...', '...#...']),
  folder: ic(['####.....', '#########', '#.......#', '#.......#', '#.......#', '#########']),
  filter: ic(['#########', '.#######.', '..#####..', '...###...', '...###...', '...###...', '...##....']),
  plus: ic(['...##...', '...##...', '...##...', '########', '########', '...##...', '...##...', '...##...']),
  sync: ic(['..####.#.', '.#....##.', '#....###.', '#........', '#.......#', '........#', '.###....#', '.##....#.', '.#.####..']),
  check: ic(['.......#', '......##', '#....##.', '##..##..', '.####...', '..##....']),
  checklist: ic(['########', '#......#', '#....#.#', '#...#..#', '#.#.#..#', '#..#...#', '#......#', '########']),
  note: ic(['######.', '#....##', '#.##..#', '#.....#', '#.###.#', '#.....#', '#######']),
  user: ic(['..###..', '..###..', '..###..', '.......', '.#####.', '#######', '#######']),
  eyeOff: ic(['#.......#', '.#.###.#.', '..#...#..', '.#.#.#.#.', '#...#...#', '.#.#.#.#.', '..#...#..', '.#.###.#.', '#.......#']),
  story: ic(['#######', '#.....#', '#.###.#', '#.....#', '#.###.#', '#.....#', '#.#...#', '#######']),
} as const;

const SOURCE_ROWS: Readonly<Record<BoardSource | MrSource, readonly string[]>> = {
  // Nuvem: os cards vêm de um serviço na nuvem.
  azure: ['....###...', '..######..', '.########.', '##########', '##########', '.########.'],
  // Um ramo de git com dois nós.
  gitlab: ['##...##', '##...##', '.#...#.', '.#..##.', '.####..', '.#.....', '##.....', '##.....'],
  // Um losango: a marca de um quadro de tarefas.
  jira: ['...#...', '..###..', '.##.##.', '##...##', '.##.##.', '..###..', '...#...'],
  // A cabeça de um gato, com as orelhas e os olhos: os PRs do GitHub.
  github: ['#.....#', '##...##', '#######', '#.###.#', '#######', '.#####.', '..###..'],
  // Um monitor: o card mora neste computador.
  local: ['#########', '#.......#', '#.......#', '#.......#', '#########', '...###...', '..#####..'],
};

/** O ícone genérico da fonte (SVG em pixels, na cor do texto). */
export function sourceIcon(source: BoardSource | MrSource): string {
  return ic(SOURCE_ROWS[source]);
}

/** Variante do papel por card: os locais são post-its (azulados quando criados por um agente). */
export function paperKindOf(card: { source: BoardSource; createdByClaude: boolean }): PaperKind {
  if (card.source !== 'local') return 'white';
  return card.createdByClaude ? 'blue' : 'yellow';
}
