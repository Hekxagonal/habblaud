// Fork (Board): a lista de repositórios com escrita. O quadro só lê as fontes; a exceção são os PRs dos repositórios
// do GitHub que o usuário pôs nesta lista, na aba Configurações (write.ts). Ela fica no banco (`app_settings`) e só
// vale para o que continua em `github[]` do board.json: um repositório tirado de lá deixa de ter escrita na hora.
import { githubRepoPaths } from '../config';
import type { BoardCtx } from '../ctx';
import { json } from '../db';

const KEY = 'mrWriteRepos';

/** Os repositórios que podem entrar na lista: os de `github[]`, como "dono/repo". */
export const mrWriteAvailable = (ctx: BoardCtx): string[] => githubRepoPaths(ctx.config());

/** Os repositórios com escrita agora ("dono/repo", como estão no board.json). */
export function getMrWriteRepos(ctx: BoardCtx): string[] {
  const row = ctx.db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', KEY);
  const saved = new Set((row ? json<unknown[]>(row.value, []) : []).filter((r): r is string => typeof r === 'string').map((r) => r.toLowerCase()));
  return mrWriteAvailable(ctx).filter((r) => saved.has(r.toLowerCase()));
}

/** Grava a lista inteira. Quem chama já conferiu que cada um está em `mrWriteAvailable`. */
export function setMrWriteRepos(ctx: BoardCtx, repos: string[]): void {
  ctx.db.run('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', KEY, JSON.stringify([...new Set(repos)]));
}

export const isMrWritable = (ctx: BoardCtx, project: string): boolean => getMrWriteRepos(ctx).some((r) => r.toLowerCase() === project.toLowerCase());
