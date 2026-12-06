// Fork (Board): as tasks de um site do Jira Cloud, lidas por HTTPS (só GET, server/board/jira-http.ts) e normalizadas.
//
// Por padrão (`scope: "project"`) vêm todas as tasks dos espaços configurados: o time é pequeno e o quadro é dele. Com
// `scope: "mine"`, só aquelas em que sou responsável ou relator. Entram as abertas e as concluídas nos últimos
// `doneWindowDays` dias; os pais que a consulta não trouxe vêm numa segunda consulta, como contexto.
//
// O status sai do mapa do quadro (`status_map`, fonte "jira", pelo nome do status) e, sem mapeamento, da categoria do
// status no Jira (a fazer / em andamento / concluído). As etiquetas `Função:Projeto` ficam nas tags; quem as separa é a
// montagem do card (board.ts).
import type { NormalizedItem, Role, SourceResult, SourceStatus } from '../../../shared/board';
import type { JiraConfig } from '../config';
import { asArr, asStr, isObj, type BoardCtx } from '../ctx';
import { JiraError, jiraReader, type JiraReader } from '../jira-http';
import { getAppSetting, setAppSetting } from '../settings';
import type { StatusMapper } from '../status';

const PAGE_SIZE = 100;
const SPRINT_SCHEMA = 'com.pyxis.greenhopper.jira:gh-sprint';
export const BASE_FIELDS = ['summary', 'status', 'issuetype', 'priority', 'labels', 'assignee', 'reporter', 'created', 'updated', 'parent', 'subtasks', 'project', 'description'];

/** Categoria do status no Jira -> coluna, quando o nome do status não está no mapa. */
const CATEGORY_STATUS: Record<string, SourceStatus> = { new: 'todo', indeterminate: 'doing', done: 'done' };

export interface JiraIssue {
  id: string;
  key: string;
  summary: string;
  statusName: string;
  statusCategory: string | null;
  type: string;
  projectKey: string;
  projectName: string;
  priority: string | null;
  labels: string[];
  assigneeId: string | null;
  assigneeName: string | null;
  reporterId: string | null;
  reporterName: string | null;
  createdAt: string;
  updatedAt: string;
  parentId: string | null;
  parentKey: string | null;
  subtasks: { total: number; done: number };
  sprint: string | null;
  descriptionHtml: string | null;
}

/** "2026-12-06T02:38:36.194-0300" -> ISO em UTC. */
export function jiraDate(v: string): string | null {
  const d = new Date(v.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** A sprint que vale para o card: a ativa; senão a próxima; senão a última fechada. */
function sprintName(v: unknown): string | null {
  const sprints = asArr(v).filter(isObj);
  const pick = (state: string) => sprints.filter((s) => s.state === state && typeof s.name === 'string');
  const chosen = pick('active')[0] ?? pick('future')[0] ?? pick('closed').at(-1);
  return chosen ? asStr(chosen.name) : null;
}

/**
 * Confere as tasks de uma página. Uma task fora do formato derruba a consulta inteira: pular a task faria o sync
 * marcar o card como sumido.
 */
export function parseIssues(data: unknown, sprintField: string | null): JiraIssue[] {
  const bad = (why: string): never => {
    throw new JiraError(`o Jira devolveu JSON fora do formato esperado: ${why}`);
  };
  if (!isObj(data) || !Array.isArray(data.issues)) bad('a busca não devolveu uma lista de issues');
  return asArr((data as { issues: unknown }).issues).map((v, i) => {
    if (!isObj(v) || typeof v.id !== 'string' || typeof v.key !== 'string' || !isObj(v.fields)) return bad(`issue ${i} sem id, key ou fields`);
    const f = v.fields;
    const key = v.key;
    if (typeof f.summary !== 'string') bad(`${key} sem summary`);
    const status = isObj(f.status) ? f.status : null;
    if (!status || typeof status.name !== 'string') return bad(`${key} sem status`);
    const project = isObj(f.project) ? f.project : null;
    if (!project || typeof project.key !== 'string') return bad(`${key} sem project`);
    const created = typeof f.created === 'string' ? jiraDate(f.created) : null;
    const updated = typeof f.updated === 'string' ? jiraDate(f.updated) : null;
    if (!created || !updated) return bad(`${key} sem created ou updated`);
    if (f.labels !== undefined && f.labels !== null && (!Array.isArray(f.labels) || f.labels.some((l) => typeof l !== 'string'))) bad(`${key} com labels fora do formato`);
    const person = (p: unknown) => (isObj(p) && typeof p.accountId === 'string' ? { id: p.accountId, name: asStr(p.displayName) || null } : null);
    const assignee = person(f.assignee);
    const reporter = person(f.reporter);
    const parent = isObj(f.parent) && typeof f.parent.id === 'string' ? f.parent : null;
    const subtasks = asArr(f.subtasks).filter(isObj);
    const category = isObj(status.statusCategory) && typeof status.statusCategory.key === 'string' ? status.statusCategory.key : null;
    const rendered = isObj(v.renderedFields) && typeof v.renderedFields.description === 'string' ? v.renderedFields.description : null;
    return {
      id: v.id,
      key,
      summary: asStr(f.summary),
      statusName: status.name,
      statusCategory: category,
      type: isObj(f.issuetype) && typeof f.issuetype.name === 'string' ? f.issuetype.name : 'Task',
      projectKey: project.key,
      projectName: asStr(project.name) || project.key,
      priority: isObj(f.priority) && typeof f.priority.name === 'string' ? f.priority.name : null,
      labels: (f.labels as string[] | undefined) ?? [],
      assigneeId: assignee?.id ?? null,
      assigneeName: assignee?.name ?? null,
      reporterId: reporter?.id ?? null,
      reporterName: reporter?.name ?? null,
      createdAt: created,
      updatedAt: updated,
      parentId: parent ? asStr(parent.id) : null,
      parentKey: parent ? asStr(parent.key) || null : null,
      subtasks: {
        total: subtasks.length,
        done: subtasks.filter((s) => isObj(s.fields) && isObj(s.fields.status) && isObj(s.fields.status.statusCategory) && s.fields.status.statusCategory.key === 'done').length,
      },
      sprint: sprintField ? sprintName(f[sprintField]) : null,
      descriptionHtml: rendered && rendered.trim() ? rendered : null,
    };
  });
}

/** Meu accountId: o do board.json ou o achado pela busca de usuários com o meu e-mail (guardado no banco). */
async function resolveMe(ctx: BoardCtx, cfg: JiraConfig, reader: JiraReader): Promise<string | null> {
  if (cfg.me.accountId) return cfg.me.accountId;
  const email = cfg.me.email!.toLowerCase();
  const cacheKey = `jira:${cfg.name}:accountId:${email}`;
  const cached = getAppSetting<string | null>(ctx, cacheKey, null);
  if (cached) return cached;
  const users = asArr(await reader.get('/user/search', { query: email })).filter((u) => isObj(u) && typeof u.accountId === 'string' && u.accountType !== 'app') as Record<string, unknown>[];
  const exact = users.filter((u) => asStr(u.emailAddress).toLowerCase() === email);
  const found = exact.length === 1 ? exact[0] : users.length === 1 ? users[0] : undefined;
  if (!found) return null;
  const id = asStr(found.accountId);
  setAppSetting(ctx, cacheKey, id);
  return id;
}

/** O campo de sprint: o do board.json ou o achado na lista de campos (guardado no banco). */
export async function resolveSprintField(ctx: BoardCtx, cfg: JiraConfig, reader: JiraReader): Promise<string | null> {
  if (cfg.sprintField) return cfg.sprintField;
  const cacheKey = `jira:${cfg.name}:sprintField`;
  const cached = getAppSetting<string | null>(ctx, cacheKey, null);
  if (cached) return cached;
  const field = asArr(await reader.get('/field')).find((f) => isObj(f) && isObj(f.schema) && f.schema.custom === SPRINT_SCHEMA);
  const id = isObj(field) && typeof field.id === 'string' && /^customfield_\d+$/.test(field.id) ? field.id : null;
  if (id) setAppSetting(ctx, cacheKey, id);
  return id;
}

/** Busca por JQL com paginação por `nextPageToken`, até `max` tasks. `truncated` = havia mais. */
export async function searchAll(reader: JiraReader, jql: string, fields: string[], max: number, sprintField: string | null): Promise<{ issues: JiraIssue[]; truncated: boolean }> {
  const issues: JiraIssue[] = [];
  const seenTokens = new Set<string>();
  let token: string | undefined;
  for (;;) {
    const data = await reader.get('/search/jql', {
      jql,
      fields: fields.join(','),
      expand: 'renderedFields',
      maxResults: Math.min(PAGE_SIZE, max - issues.length),
      nextPageToken: token,
    });
    issues.push(...parseIssues(data, sprintField));
    const next = isObj(data) && typeof data.nextPageToken === 'string' && data.isLast !== true ? data.nextPageToken : undefined;
    if (!next) return { issues, truncated: false };
    if (issues.length >= max) return { issues, truncated: true };
    if (seenTokens.has(next)) throw new JiraError('o Jira repetiu a mesma página da busca');
    seenTokens.add(next);
    token = next;
  }
}

const quoteJql = (s: string): string => `"${s.replace(/["\\]/g, '\\$&')}"`;

export function jiraIssueJql(cfg: JiraConfig, doneWindowDays: number, me: string | null): string {
  const parts = [`project in (${cfg.projects.map(quoteJql).join(', ')})`, `(statusCategory != Done OR updated >= -${doneWindowDays}d)`];
  if (cfg.scope === 'mine') parts.push(`(assignee = ${quoteJql(me!)} OR reporter = ${quoteJql(me!)})`);
  return `${parts.join(' AND ')} ORDER BY updated DESC`;
}

function normalize(issue: JiraIssue, cfg: JiraConfig, me: string | null, mapStatus: StatusMapper, context: boolean): NormalizedItem {
  let { status, mapped } = mapStatus('jira', issue.statusName);
  if (!mapped && issue.statusCategory && CATEGORY_STATUS[issue.statusCategory]) status = CATEGORY_STATUS[issue.statusCategory]!;
  const roles: Role[] = [];
  if (!context && me) {
    if (issue.assigneeId === me) roles.push('assignee');
    if (issue.reporterId === me) roles.push('author');
  }
  return {
    id: `jira:${cfg.name}:${issue.id}`,
    source: 'jira',
    origin: cfg.name,
    ref: issue.key,
    title: issue.summary,
    url: `https://${cfg.site}/browse/${issue.key}`,
    project: issue.projectName,
    projectShort: issue.projectName,
    roles,
    context,
    parentId: issue.parentId ? `jira:${cfg.name}:${issue.parentId}` : null,
    repoFolder: null,
    repoFolderSource: null,
    type: issue.type,
    sourceState: issue.statusName,
    sourceStatus: status,
    sourceStatusMapped: mapped,
    priority: issue.priority ? (cfg.priorityMap[issue.priority.toLowerCase()] ?? null) : null,
    tags: issue.labels,
    iteration: issue.sprint,
    checklist: issue.subtasks.total > 0 ? { done: issue.subtasks.done, total: issue.subtasks.total } : null,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    // Um resumo pequeno: o resto (comentários, vínculos) vem sob demanda (source-details.ts).
    raw: {
      key: issue.key,
      projectKey: issue.projectKey,
      statusCategory: issue.statusCategory,
      priority: issue.priority,
      assignee: issue.assigneeName,
      assigneeId: issue.assigneeId,
      reporter: issue.reporterName,
      reporterId: issue.reporterId,
      parentKey: issue.parentKey,
      descriptionHtml: issue.descriptionHtml,
    },
  };
}

export async function fetchJira(ctx: BoardCtx, cfg: JiraConfig, doneWindowDays: number, mapStatus: StatusMapper, reader: JiraReader = jiraReader(ctx, cfg)): Promise<SourceResult> {
  const [me, sprintField] = await Promise.all([resolveMe(ctx, cfg, reader), resolveSprintField(ctx, cfg, reader)]);
  if (cfg.scope === 'mine' && !me) throw new JiraError(`não achei a conta de ${cfg.me.email} no Jira; ponha jira.me.accountId no board.json`);
  const fields = sprintField ? [...BASE_FIELDS, sprintField] : BASE_FIELDS;

  const { issues, truncated } = await searchAll(reader, jiraIssueJql(cfg, doneWindowDays, me), fields, cfg.maxIssues, sprintField);
  const byId = new Map(issues.map((i) => [i.id, i]));

  // Os pais que a busca não trouxe (de outro espaço, ou concluídos há mais tempo), como contexto.
  const missingParents = [...new Set(issues.flatMap((i) => (i.parentId && !byId.has(i.parentId) ? [i.parentId] : [])))].filter((id) => /^\d+$/.test(id));
  const parents: JiraIssue[] = [];
  for (let i = 0; i < missingParents.length; i += PAGE_SIZE) {
    const chunk = missingParents.slice(i, i + PAGE_SIZE);
    const found = await searchAll(reader, `id in (${chunk.join(', ')})`, fields, chunk.length, sprintField);
    parents.push(...found.issues.filter((p) => !byId.has(p.id)));
  }

  const notes: string[] = [];
  if (truncated) notes.push(`só as ${cfg.maxIssues} tasks mudadas mais recentemente (jira.maxIssues)`);
  if (!me) notes.push(`não achei a conta de ${cfg.me.email} no Jira: os cards ficam sem o meu papel`);
  return {
    source: 'jira',
    origin: cfg.name,
    items: [...issues.map((i) => normalize(i, cfg, me, mapStatus, false)), ...parents.map((p) => normalize(p, cfg, me, mapStatus, true))],
    ...(notes.length ? { note: notes.join('; ') } : {}),
  };
}
