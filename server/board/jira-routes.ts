// Fork (Board): as leituras do Jira que a Iris pede ao quadro (GET /api/board/jira/search e /jira/users). Só leitura,
// com o token do quadro (server/board/jira-http.ts): criar e editar no Jira é com a Iris, com a conta dela.
import { parseWorkLabel } from '../../shared/board';
import type { JiraConfig } from './config';
import { asArr, asStr, BoardError, isObj, type BoardCtx } from './ctx';
import { JiraError, jiraReader } from './jira-http';
import { BASE_FIELDS, resolveSprintField, searchAll } from './sources/jira';

const MAX_JQL = 2000;
const MAX_RESULTS = 50;

function siteOf(ctx: BoardCtx, name: string | null): JiraConfig {
  const sites = ctx.config().jira;
  if (!sites.length) throw new BoardError(409, 'nenhum site do Jira no board.json');
  if (!name) return sites[0]!;
  const site = sites.find((j) => j.name === name.trim().toLowerCase());
  if (!site) throw new BoardError(404, `site do Jira desconhecido: ${name} (os do board.json: ${sites.map((j) => j.name).join(', ')})`);
  return site;
}

/** Erro do Jira -> 502 com a mensagem (o 400 do JQL inválido vira 400). */
const fromJira = (err: unknown): never => {
  if (err instanceof JiraError) throw new BoardError(err.status === 400 ? 400 : 502, err.message);
  throw err;
};

/** GET /jira/search?jql=&site=&max= — tasks por JQL (até 50), com o card do quadro de cada uma quando ele existe. */
export async function jiraSearchResponse(ctx: BoardCtx, jql: string | null, site: string | null, max: string | null) {
  const q = (jql ?? '').trim();
  if (!q) throw new BoardError(400, 'jql: obrigatório (ex.: project = SCRUM AND statusCategory != Done)');
  if (q.length > MAX_JQL) throw new BoardError(400, `jql: no máximo ${MAX_JQL} caracteres`);
  const limit = Math.min(MAX_RESULTS, Math.max(1, Number.parseInt(max ?? '', 10) || 20));
  const cfg = siteOf(ctx, site);
  const reader = jiraReader(ctx, cfg);
  try {
    const sprintField = await resolveSprintField(ctx, cfg, reader);
    const { issues, truncated } = await searchAll(reader, q, sprintField ? [...BASE_FIELDS, sprintField] : BASE_FIELDS, limit, sprintField);
    const ids = issues.map((i) => `jira:${cfg.name}:${i.id}`);
    const stored = new Set(ids.length ? ctx.db.all<{ id: string }>(`SELECT id FROM items WHERE id IN (${ids.map(() => '?').join(', ')})`, ...ids).map((r) => r.id) : []);
    return {
      site: cfg.name,
      truncated,
      issues: issues.map((i) => {
        const work = i.labels.flatMap((l) => parseWorkLabel(l) ?? []);
        const cardId = `jira:${cfg.name}:${i.id}`;
        return {
          key: i.key,
          cardId: stored.has(cardId) ? cardId : null,
          url: `https://${cfg.site}/browse/${i.key}`,
          title: i.summary,
          type: i.type,
          status: i.statusName,
          statusCategory: i.statusCategory,
          priority: i.priority,
          assignee: i.assigneeName,
          assigneeId: i.assigneeId,
          reporter: i.reporterName,
          labels: i.labels,
          work: work.map((w) => w.label),
          parentKey: i.parentKey,
          sprint: i.sprint,
          updatedAt: i.updatedAt,
        };
      }),
    };
  } catch (err) {
    return fromJira(err);
  }
}

/** GET /jira/users?query=&site= — quem pode ser responsável nos espaços do site (para achar o accountId). */
export async function jiraUsersResponse(ctx: BoardCtx, query: string | null, site: string | null) {
  const cfg = siteOf(ctx, site);
  const reader = jiraReader(ctx, cfg);
  const q = (query ?? '').trim().slice(0, 100);
  try {
    const byId = new Map<string, { accountId: string; name: string; active: boolean }>();
    for (const project of cfg.projects) {
      const users = asArr(await reader.get('/user/assignable/search', { project, query: q || undefined, maxResults: 50 }));
      for (const u of users) {
        if (!isObj(u) || typeof u.accountId !== 'string' || u.accountType === 'app') continue;
        byId.set(u.accountId, { accountId: u.accountId, name: asStr(u.displayName), active: u.active !== false });
      }
    }
    return { site: cfg.name, users: [...byId.values()].sort((a, b) => a.name.localeCompare(b.name)) };
  } catch (err) {
    return fromJira(err);
  }
}
