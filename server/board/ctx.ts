// Fork (Board): o contexto que as funções do quadro recebem (no lugar dos globais do My Workflow): banco,
// configuração, CLIs e relógio. Os testes montam um com banco em memória e CLI de mentira (server/board/test-ctx.ts).
import type { BoardCli } from './cli';
import type { BoardConfig } from './config';
import type { BoardDb } from './db';

export interface BoardCtx {
  db: BoardDb;
  /** A configuração em uso (relida do board.json quando ele muda). */
  config(): BoardConfig;
  /** O erro do board.json, quando o arquivo está inválido (segue valendo a configuração anterior). */
  configError?(): string | undefined;
  cli: BoardCli;
  /** Pasta de dados do Habblaud (onde ficam o board.db, o board.json e os plugins). */
  dataDir: string;
  now(): Date;
  log: { info(msg: string): void; warn(msg: string): void };
  /** As chaves `BOARD_*` do ambiente ou do .env (o token do Jira). Sem isso, nenhum segredo. */
  secret?(key: string): string | undefined;
  /** Para os testes: quem faz as chamadas HTTPS (o Jira). Padrão: o fetch do Node. */
  fetch?: typeof fetch;
}

/** Erro com status HTTP, para as rotas (server/board/http.ts). */
export class BoardError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Campos a mais na resposta (ex.: {candidates}). */
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'BoardError';
  }
}

// Conferência leve do JSON das CLIs (no lugar do zod): devolvem o valor com o tipo certo ou um padrão.
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const asObj = (v: unknown): Record<string, unknown> => (isObj(v) ? v : {});
export const asStr = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : fallback);
export const asStrOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
export const asNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export const asBool = (v: unknown): boolean => v === true;
