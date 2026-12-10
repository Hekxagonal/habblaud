// Fork (Board): as cores do quadro num lugar só (puro, testado em palette.test.ts). As etiquetas usam as chaves de
// BOARD_COLORS em dois fundos: os painéis escuros da interface e o papel dos cards. Cada tom de texto passa de 4,5:1
// sobre o fundo dele (AA). O CSS destas cores é gerado aqui (paletteCss) para os valores não ficarem em dois lugares.
import { BOARD_COLORS, type BoardColor, type BoardSource, type ClaudeStatus } from '../../../shared/board';

/** Um tom de etiqueta: texto, fundo e linha da borda. */
export interface Tone {
  fg: string;
  bg: string;
  line: string;
}

/** Etiquetas sobre os painéis escuros (fundo do painel: #161a23). */
export const TONES_DARK: Readonly<Record<BoardColor, Tone>> = {
  gray: { fg: '#c3cbdb', bg: '#262b38', line: '#4a5266' },
  red: { fg: '#ff9a9a', bg: '#3a1f25', line: '#8a3c44' },
  orange: { fg: '#ffb27a', bg: '#3a2a1e', line: '#8a5a34' },
  gold: { fg: '#ffcf70', bg: '#38301c', line: '#86702e' },
  green: { fg: '#7fe0a8', bg: '#1c3329', line: '#2f7a55' },
  cyan: { fg: '#6fe0dc', bg: '#17333a', line: '#2a7a80' },
  blue: { fg: '#8cc4ff', bg: '#1b2c44', line: '#33609a' },
  purple: { fg: '#c3a6ff', bg: '#2a2444', line: '#5d4a9a' },
  magenta: { fg: '#ff9ed6', bg: '#3a2036', line: '#8a3f78' },
};

/** Etiquetas sobre o papel dos cards. */
export const TONES_PAPER: Readonly<Record<BoardColor, Tone>> = {
  gray: { fg: '#454b5c', bg: '#e4dfd2', line: '#a8a395' },
  red: { fg: '#9c1c1c', bg: '#f8d5d0', line: '#d98880' },
  orange: { fg: '#8a3a00', bg: '#fbdcbc', line: '#df9a55' },
  gold: { fg: '#6b4f00', bg: '#f6e3a1', line: '#c9a53a' },
  green: { fg: '#1b653a', bg: '#d3ecd6', line: '#7fbf8d' },
  cyan: { fg: '#0c5a61', bg: '#cdeaea', line: '#6fb9bb' },
  blue: { fg: '#1f4f96', bg: '#d4e2f6', line: '#86a9de' },
  purple: { fg: '#53349a', bg: '#e2d9f5', line: '#a892dc' },
  magenta: { fg: '#8a1d66', bg: '#f6d5ea', line: '#d98ec0' },
};

/** Contorno de 1 px de todo objeto em pixels do quadro (o cinza-azulado escuro do escritório, nunca preto). */
export const OUTLINE = '#2b3245';

export type PaperKind = 'white' | 'yellow' | 'blue';

/** O papel de cada card: cor de base, tinta do texto e tinta do texto secundário. */
export const PAPERS: Readonly<Record<PaperKind, { base: string; ink: string; muted: string }>> = {
  /** Folha comum: cards do Azure, do GitLab e do Jira. */
  white: { base: '#f3efe4', ink: '#232836', muted: '#545a6b' },
  /** Post-it: cards locais. */
  yellow: { base: '#f7e39a', ink: '#272414', muted: '#5a5126' },
  /** Folha azulada: cards locais criados por um agente. */
  blue: { base: '#d5e6f8', ink: '#1c2536', muted: '#48566e' },
};

/** A faixa colorida do topo do card, por fonte: fundo, borda de baixo e texto. */
export const STRIPS: Readonly<Record<BoardSource, { bg: string; edge: string; ink: string }>> = {
  azure: { bg: '#2a66b8', edge: '#1d4a8a', ink: '#ffffff' },
  gitlab: { bg: '#e8873a', edge: '#b3601f', ink: '#2a1602' },
  jira: { bg: '#6a4fc4', edge: '#4b3592', ink: '#ffffff' },
  local: { bg: '#566074', edge: '#3c4456', ink: '#ffffff' },
};

/** A faixa dos PRs do GitHub (o GitHub só aparece nos merge requests, não é fonte de cards). */
export const GITHUB_STRIP = { bg: '#30363d', edge: '#161b22', ink: '#ffffff' } as const;

/** O quadro de ardósia (o mesmo verde dos quadros das salas, um pouco mais fechado) e a moldura de madeira. */
export const SLATE = '#2b443c';
export const CHALK = '#e3e9df';
export const WOOD = '#8f6238';
export const PLATE = '#d2a467';
export const PLATE_INK = '#2c1d0e';
/** O destaque da história sem filhos. */
export const WARN = '#ef8a1d';
/**
 * A luz do selo do agente em cada estado: a mesma no sprite do selo (board/sprites.ts) e nos papéis dos quadros do
 * escritório (board/world-draw.ts, que não pode importar a interface: a cena Visita também desenha o escritório).
 */
export const AGENT_GLOW: Readonly<Record<ClaudeStatus, string>> = { working: '#4fd18b', waiting: '#ffb547', done: '#6aa8ff', failed: '#ff6b6b' };

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** Luminância relativa (WCAG) de uma cor "#rrggbb". */
export function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** Contraste (WCAG) entre duas cores opacas: de 1 a 21. */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** As regras de cor das etiquetas: `.bd-tag--<cor>` nos painéis e `.bd-paper .bd-tag--<cor>` no papel. */
export function paletteCss(): string {
  const rule = (sel: string, t: Tone) => `${sel}{--tg-fg:${t.fg};--tg-bg:${t.bg};--tg-line:${t.line}}`;
  const out: string[] = [];
  for (const c of BOARD_COLORS) out.push(rule(`.bd-tag--${c}`, TONES_DARK[c]));
  for (const c of BOARD_COLORS) out.push(rule(`.bd-paper .bd-tag--${c}`, TONES_PAPER[c]));
  for (const [kind, p] of Object.entries(PAPERS)) out.push(`.bd-paper--${kind}{--paper:${p.base};--ink:${p.ink};--ink-muted:${p.muted}}`);
  for (const [source, s] of Object.entries(STRIPS)) out.push(`.bd-src--${source}{--strip:${s.bg};--strip-edge:${s.edge};--strip-ink:${s.ink}}`);
  out.push(`.bd-src--github{--strip:${GITHUB_STRIP.bg};--strip-edge:${GITHUB_STRIP.edge};--strip-ink:${GITHUB_STRIP.ink}}`);
  out.push(`.bd-screen,.bd-office{--bd-outline:${OUTLINE};--bd-slate:${SLATE};--bd-chalk:${CHALK};--bd-plate-ink:${PLATE_INK};--bd-warn:${WARN}}`);
  return out.join('\n');
}

/** Cor conhecida, ou cinza (as opções de status local guardam a cor como texto). */
export function boardColor(color: string | null | undefined): BoardColor {
  return (BOARD_COLORS as readonly string[]).includes(color ?? '') ? (color as BoardColor) : 'gray';
}
