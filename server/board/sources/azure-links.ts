// Fork (Board): um work item do Azure DevOps não é de um repositório, mas os links de commit / PR / branch dele são:
// "vstfs:///Git/Commit/{projectId}%2F{repoId}%2F{sha}". Aqui se leem esses links (um `az boards work-item show` por
// card que mudou) e a lista de repositórios da organização, para o card ganhar a pasta do checkout local.
import { CliError } from '../cli';
import type { AzureConfig } from '../config';
import { asArr, asStr, isObj, type BoardCtx } from '../ctx';
import { normalizeRemote } from '../repos';

const CONCURRENCY = 4;

/** vstfs:///Git/{Commit|PullRequestId|Ref}/{projectId}/{repoId}/... (com escape) */
export function repoIdFromArtifact(url: string): string | null {
  const m = url.match(/^vstfs:\/\/\/Git\/[^/]+\/(.+)$/i);
  if (!m) return null;
  let rest = m[1]!;
  try {
    rest = decodeURIComponent(rest);
  } catch {
    /* fica como veio */
  }
  const parts = rest.split('/');
  return parts.length >= 2 ? parts[1]!.toLowerCase() : null;
}

async function pool<T>(inputs: T[], size: number, run: (input: T) => Promise<void>): Promise<void> {
  const queue = [...inputs];
  await Promise.all(
    Array.from({ length: Math.min(size, queue.length) }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) await run(next);
    }),
  );
}

/** Id do repositório -> remoto normalizado, de todo projeto onde tenho card. Devolve quantos guardou. */
export async function refreshAzureRepos(ctx: BoardCtx, cfg: AzureConfig, projects: string[]): Promise<number> {
  const now = ctx.now().toISOString();
  let count = 0;
  for (const project of projects) {
    const args = ['repos', 'list', '--org', cfg.org, '--project', project, '--detect', 'false', '--output', 'json'];
    const list = await ctx.cli.json('az', args, { timeoutMs: 60_000 });
    if (!Array.isArray(list)) throw new CliError('az retornou JSON fora do formato esperado: a lista de repositórios não é uma lista', 'az', args);
    ctx.db.tx(() => {
      for (const r of asArr(list)) {
        if (!isObj(r) || typeof r.id !== 'string' || typeof r.name !== 'string') continue;
        const remoteKey = normalizeRemote(asStr(r.remoteUrl));
        if (!remoteKey) continue;
        const projectName = isObj(r.project) ? asStr(r.project.name, project) : project;
        ctx.db.run(
          `INSERT INTO azure_repos (id, org, project, name, remote_key, fetched_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET org = excluded.org, project = excluded.project, name = excluded.name, remote_key = excluded.remote_key, fetched_at = excluded.fetched_at`,
          r.id.toLowerCase(),
          cfg.org,
          projectName,
          r.name,
          remoteKey,
          now,
        );
        count++;
      }
    });
  }
  return count;
}

/** Lê os links de git dos cards do Azure cujo updatedAt mudou desde a última leitura. */
export async function refreshAzureLinks(ctx: BoardCtx, cfg: AzureConfig): Promise<{ checked: number; failed: number }> {
  // Só os cards do quadro: os de contexto (filhos e pais que vieram junto com as minhas histórias) não precisam de
  // pasta própria.
  const pending = ctx.db.all<{ id: string; updated_at: string }>(
    `SELECT id, updated_at FROM items
     WHERE source = 'azure' AND missing_since IS NULL AND context = 0 AND (links_checked_for IS NULL OR links_checked_for <> updated_at)`,
  );

  let failed = 0;
  await pool(pending, CONCURRENCY, async ({ id, updated_at }) => {
    const workItemId = id.replace(/^ado:/, '');
    try {
      const wi = await ctx.cli.json(
        'az',
        ['boards', 'work-item', 'show', '--id', workItemId, '--expand', 'relations', '--org', cfg.org, '--detect', 'false', '--output', 'json'],
        { timeoutMs: 60_000 },
      );
      if (!isObj(wi)) throw new Error('formato inesperado');
      const repoIds = [
        ...new Set(
          asArr(wi.relations)
            .map((r) => (isObj(r) ? repoIdFromArtifact(asStr(r.url)) : null))
            .filter((x): x is string => !!x),
        ),
      ];
      ctx.db.run('UPDATE items SET linked_repo_ids = ?, links_checked_for = ? WHERE id = ?', JSON.stringify(repoIds), updated_at, id);
    } catch {
      failed++; // tenta de novo no próximo sync (links_checked_for não muda)
    }
  });
  return { checked: pending.length - failed, failed };
}
