// Fork (Board): busca de card, cards locais, o selo do agente e os dados locais de um card. É o que está por trás das
// rotas que a Iris chama (/api/board/cards/find, /local-cards, /items/:id/agent) e das do próprio quadro. Tudo aqui é
// só local: nada é escrito no Azure DevOps nem no GitLab.
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { AgentBadge, AgentStatus, BoardSource, CardAnalysis, ItemLocalUpdate, NoteEntry, Role, SourceStatus } from '../../shared/board';
import { NOTE_MAX, SOURCE_STATUSES } from '../../shared/board';
import { BoardError, type BoardCtx } from './ctx';
import { bool, json } from './db';
import { STATUS_LABEL } from './labels';
import { toFolder } from './repos';
import { readBody } from './validate';

// --- Linhas do banco -----------------------------------------------------------------------------------------------

/** Uma linha de `items` como o SQLite devolve. */
export interface ItemDbRow {
  id: string;
  source: BoardSource;
  origin: string;
  ref: string;
  title: string;
  url: string;
  project: string;
  project_short: string;
  roles: string;
  type: string;
  source_state: string;
  source_status: SourceStatus;
  source_status_mapped: number;
  priority: number | null;
  tags: string;
  iteration: string | null;
  checklist_done: number | null;
  checklist_total: number | null;
  created_at: string;
  updated_at: string;
  raw: string | null;
  first_seen_at: string;
  synced_at: string;
  missing_since: string | null;
  linked_repo_ids: string | null;
  links_checked_for: string | null;
  context: number;
  parent_id: string | null;
}

/** O card guardado, com o JSON já lido. É também a resposta de POST /local-cards (a Iris lê id, ref, title e projectShort). */
export interface ItemRow {
  id: string;
  source: BoardSource;
  origin: string;
  ref: string;
  title: string;
  url: string;
  project: string;
  projectShort: string;
  roles: Role[];
  context: boolean;
  parentId: string | null;
  type: string;
  sourceState: string;
  sourceStatus: SourceStatus;
  sourceStatusMapped: boolean;
  priority: number | null;
  tags: string[];
  iteration: string | null;
  checklistDone: number | null;
  checklistTotal: number | null;
  createdAt: string;
  updatedAt: string;
  raw: unknown;
  firstSeenAt: string;
  syncedAt: string;
  missingSince: string | null;
  linkedRepoIds: string[] | null;
  linksCheckedFor: string | null;
}

export function toItemRow(r: ItemDbRow): ItemRow {
  return {
    id: r.id,
    source: r.source,
    origin: r.origin,
    ref: r.ref,
    title: r.title,
    url: r.url,
    project: r.project,
    projectShort: r.project_short,
    roles: json<Role[]>(r.roles, []),
    context: bool(r.context),
    parentId: r.parent_id,
    type: r.type,
    sourceState: r.source_state,
    sourceStatus: r.source_status,
    sourceStatusMapped: bool(r.source_status_mapped),
    priority: r.priority,
    tags: json<string[]>(r.tags, []),
    iteration: r.iteration,
    checklistDone: r.checklist_done,
    checklistTotal: r.checklist_total,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    raw: json<unknown>(r.raw, null),
    firstSeenAt: r.first_seen_at,
    syncedAt: r.synced_at,
    missingSince: r.missing_since,
    linkedRepoIds: json<string[] | null>(r.linked_repo_ids, null),
    linksCheckedFor: r.links_checked_for,
  };
}

/** Uma linha de `item_local` como o SQLite devolve. */
export interface ItemLocalDbRow {
  item_id: string;
  pinned: number;
  hidden: number;
  note: string | null;
  manual_status: string | null;
  manual_status_at: string | null;
  repo_folder: string | null;
  agent: string | null;
  agent_cleared_at: string | null;
  agent_repo_folder: string | null;
  notes_inbox: string | null;
  analysis: string | null;
}

/** Os dados locais de um card, com o JSON já lido (a resposta de PATCH /items/:id). */
export interface ItemLocalRow {
  itemId: string;
  pinned: boolean;
  hidden: boolean;
  note: string | null;
  manualStatus: string | null;
  manualStatusAt: string | null;
  repoFolder: string | null;
  agent: AgentBadge | null;
  agentClearedAt: string | null;
  agentRepoFolder: string | null;
  notesInbox: NoteEntry[] | null;
  analysis: CardAnalysis | null;
}

export function toItemLocalRow(r: ItemLocalDbRow): ItemLocalRow {
  return {
    itemId: r.item_id,
    pinned: bool(r.pinned),
    hidden: bool(r.hidden),
    note: r.note,
    manualStatus: r.manual_status,
    manualStatusAt: r.manual_status_at,
    repoFolder: r.repo_folder,
    agent: json<AgentBadge | null>(r.agent, null),
    agentClearedAt: r.agent_cleared_at,
    agentRepoFolder: r.agent_repo_folder,
    notesInbox: json<NoteEntry[] | null>(r.notes_inbox, null),
    analysis: json<CardAnalysis | null>(r.analysis, null),
  };
}

/** Um card com os dados locais dele (null = o card ainda não tem linha em item_local). */
export interface CardRow {
  item: ItemRow;
  local: ItemLocalRow | null;
}

/** Uma linha de `items i LEFT JOIN item_local l` (as colunas das duas tabelas não se repetem). */
export type CardDbRow = ItemDbRow & { [K in keyof ItemLocalDbRow]: ItemLocalDbRow[K] | null };

export const toCardRow = (r: CardDbRow): CardRow => ({ item: toItemRow(r), local: r.item_id === null ? null : toItemLocalRow(r as ItemLocalDbRow) });

// As colunas de `items` (alias `i`) para as listas. O `raw` (o JSON da fonte, com a descrição inteira) fica de fora: só
// o dos cards locais é lido, para o "criado pelo Claude".
const ITEM_LIST_COLUMNS = [
  'id', 'source', 'origin', 'ref', 'title', 'url', 'project', 'project_short', 'roles', 'type', 'source_state', 'source_status',
  'source_status_mapped', 'priority', 'tags', 'iteration', 'checklist_done', 'checklist_total', 'created_at', 'updated_at', 'first_seen_at',
  'synced_at', 'missing_since', 'linked_repo_ids', 'links_checked_for', 'context', 'parent_id',
]
  .map((c) => `i.${c}`)
  .join(', ');

/** Os cards (alias `i`) com os dados locais (alias `l`), numa consulta só e sem o `raw` das fontes. */
export function listCardRows(ctx: BoardCtx, where: string): CardRow[] {
  return ctx.db
    .all<CardDbRow>(
      `SELECT ${ITEM_LIST_COLUMNS}, CASE WHEN i.source = 'local' THEN i.raw END AS raw, l.*
       FROM items i LEFT JOIN item_local l ON l.item_id = i.id WHERE ${where}`,
    )
    .map(toCardRow);
}

const nowIso = (ctx: BoardCtx): string => ctx.now().toISOString();

/** Qualquer card guardado, pelo id (inclusive os que saíram do quadro). */
export function getItem(ctx: BoardCtx, id: string): ItemRow | null {
  const row = ctx.db.get<ItemDbRow>('SELECT * FROM items WHERE id = ?', id);
  return row ? toItemRow(row) : null;
}

const itemsWhere = (ctx: BoardCtx, where: string, ...params: string[]): ItemRow[] =>
  ctx.db.all<ItemDbRow>(`SELECT * FROM items WHERE ${where}`, ...params).map(toItemRow);

/** Erro de regra de card local (vira 400 nas rotas). */
export class CardError extends BoardError {
  constructor(message: string) {
    super(400, message);
    this.name = 'CardError';
  }
}

const notFound = (id: string, extra?: Record<string, unknown>): BoardError => new BoardError(404, `card não encontrado: ${id}`, extra);

// --- Pastas ----------------------------------------------------------------------------------------------------------

// O repositório varrido que contém `cwd` (o mais fundo); senão, se cwd está dentro de reposRoot, a pasta de primeiro
// nível dele lá; senão null.
function cwdToFolder(ctx: BoardCtx, cwd: string | null | undefined): string | null {
  if (!cwd) return null;
  const target = path.resolve(cwd).toLowerCase();
  const within = (dir: string) => {
    const d = path.resolve(dir).toLowerCase();
    return target === d || target.startsWith(d + path.sep);
  };

  const match = ctx.db
    .all<{ folder: string; abs_path: string }>('SELECT folder, abs_path FROM repos')
    .filter((r) => within(r.abs_path))
    .sort((a, b) => b.abs_path.length - a.abs_path.length)[0];
  if (match) return match.folder;

  const root = ctx.config().reposRoot;
  if (!root || !within(root) || target === path.resolve(root).toLowerCase()) return null;
  const top = path.join(root, path.relative(root, path.resolve(cwd)).split(path.sep)[0] ?? '');
  return existsSync(top) ? toFolder(root, top) : null;
}

// --- Busca de card ---------------------------------------------------------------------------------------------------

export type CardLookup = { item: ItemRow } | { candidates: ItemRow[] } | null;

/**
 * Aceita o id do card ("ado:158327"), uma ref ("BUG#158303", "frontend#549", "SCRUM-12", "L-3", "#158303", "549") ou
 * o endereço do card (Azure DevOps / GitLab / Jira). Mais de um card com a mesma ref: devolve os candidatos.
 */
export function findCard(ctx: BoardCtx, input: string): CardLookup {
  const s = input.trim();
  if (!s) return null;
  const one = (rows: ItemRow[]): CardLookup => (rows.length === 1 ? { item: rows[0]! } : rows.length > 1 ? { candidates: rows } : null);

  if (/^(ado|gitlab|jira|local):/i.test(s)) return one(itemsWhere(ctx, 'id = ?', s));

  // Jira: ".../browse/SCRUM-12" ou "...?selectedIssue=SCRUM-12" (a chave é a ref do card), só dos sites do board.json.
  const jiraUrl = s.match(/^https?:\/\/([^/?#]+).*?(?:\/browse\/|[?&]selectedIssue=)([A-Z][A-Z0-9_]*-\d+)/i);
  if (jiraUrl) {
    const host = jiraUrl[1]!.toLowerCase();
    const sites = new Set(ctx.config().jira.filter((j) => j.site === host).map((j) => j.name));
    return one(itemsWhere(ctx, "source = 'jira' AND upper(ref) = ?", jiraUrl[2]!.toUpperCase()).filter((r) => sites.has(r.origin)));
  }

  const azureUrl = s.match(/_workitems\/edit\/(\d+)/i);
  if (azureUrl) return one(itemsWhere(ctx, 'id = ?', `ado:${azureUrl[1]}`));

  const gitlabUrl = s.match(/^https?:\/\/([^/]+)\/(.+?)\/-\/(?:issues|work_items)\/(\d+)/i);
  if (gitlabUrl) {
    const host = gitlabUrl[1]!;
    const iid = gitlabUrl[3]!;
    let project = gitlabUrl[2]!;
    try {
      project = decodeURIComponent(project);
    } catch {
      /* fica como veio */
    }
    return one(
      itemsWhere(ctx, "source = 'gitlab' AND lower(origin) = ? AND ref LIKE ?", host.toLowerCase(), `%#${iid}`).filter(
        (r) => r.project.toLowerCase() === project.toLowerCase(),
      ),
    );
  }

  // Primeiro a ref exata (sem diferenciar maiúsculas): "BUG#158303", "frontend#549", "L-3".
  const exact = itemsWhere(ctx, 'lower(ref) = ?', s.toLowerCase());
  if (exact.length) return one(exact);

  // Só o número ("158303", "#549"): id do Azure ou iid do GitLab.
  const num = s.match(/^#?(\d+)$/);
  if (num) {
    return one([...itemsWhere(ctx, 'id = ?', `ado:${num[1]}`), ...itemsWhere(ctx, "source = 'gitlab' AND ref LIKE ?", `%#${num[1]}`)]);
  }
  return null;
}

// --- Cards locais ------------------------------------------------------------------------------------------------------

const LOCAL_STATE: Record<SourceStatus, string> = {
  todo: 'A fazer',
  doing: 'Em andamento',
  review: 'Revisão',
  validation: 'Validação',
  done: 'Concluído',
};

// A coluna do card local, levada pelo selo do agente.
const LOCAL_STATUS_FOR_AGENT: Record<AgentStatus, SourceStatus> = {
  working: 'doing',
  waiting: 'doing',
  done: 'done',
  failed: 'todo',
  abandoned: 'todo',
};

function nextLocalRef(ctx: BoardCtx): string {
  const row = ctx.db.get<{ max: number | null }>("SELECT max(cast(substr(ref, 3) AS integer)) AS max FROM items WHERE source = 'local'");
  return `L-${(row?.max ?? 0) + 1}`;
}

export function setLocalCardStatus(ctx: BoardCtx, itemId: string, status: SourceStatus): void {
  ctx.db.run(
    "UPDATE items SET source_status = ?, source_state = ?, updated_at = ? WHERE id = ? AND source = 'local'",
    status,
    LOCAL_STATE[status],
    nowIso(ctx),
    itemId,
  );
}

export interface LocalCardRaw {
  createdBy: 'claude' | 'app';
}

export const isCreatedByClaude = (item: { source: BoardSource; raw: unknown }): boolean =>
  item.source === 'local' && (item.raw as LocalCardRaw | null)?.createdBy === 'claude';

export interface NewLocalCard {
  title: string;
  project?: string | null;
  repoFolder?: string | null;
  createdBy: LocalCardRaw['createdBy'];
}

export function createLocalCard(ctx: BoardCtx, opts: NewLocalCard): ItemRow {
  const title = opts.title.trim();
  if (!title) throw new CardError('título obrigatório');
  const folder = opts.repoFolder ?? null;
  const project = opts.project?.trim() || folder || 'pessoal';
  const now = nowIso(ctx);

  return ctx.db.tx(() => {
    // Três bytes dão 16 milhões de ids: a repetição é rara, mas custa pouco conferir.
    let id = `local:${randomBytes(3).toString('hex')}`;
    while (ctx.db.get('SELECT 1 FROM items WHERE id = ?', id)) id = `local:${randomBytes(3).toString('hex')}`;
    const raw: LocalCardRaw = { createdBy: opts.createdBy };
    ctx.db.run(
      `INSERT INTO items (id, source, origin, ref, title, url, project, project_short, roles, type, source_state, source_status,
         source_status_mapped, priority, tags, iteration, checklist_done, checklist_total, created_at, updated_at, raw, first_seen_at,
         synced_at, missing_since, linked_repo_ids, links_checked_for, context, parent_id)
       VALUES (?, 'local', 'local', ?, ?, '', ?, ?, '["assignee"]', 'Tarefa local', ?, 'todo', 1, NULL, '[]', NULL, NULL, NULL, ?, ?, ?, ?, ?, NULL, NULL, NULL, 0, NULL)`,
      id,
      nextLocalRef(ctx),
      title,
      project,
      project,
      LOCAL_STATE.todo,
      now,
      now,
      JSON.stringify(raw),
      now,
      now,
    );
    if (folder) ctx.db.run('INSERT INTO item_local (item_id, repo_folder) VALUES (?, ?)', id, folder);
    return getItem(ctx, id)!;
  });
}

export function listLocalCards(ctx: BoardCtx, opts: { project?: string; includeDone?: boolean } = {}): ItemRow[] {
  const wanted = opts.project?.toLowerCase();
  return ctx.db
    .all<ItemDbRow>(
      `SELECT i.* FROM items i LEFT JOIN item_local l ON l.item_id = i.id
       WHERE i.source = 'local' AND coalesce(l.hidden, 0) = 0 ORDER BY i.updated_at DESC`,
    )
    .map(toItemRow)
    .filter((i) => opts.includeDone || i.sourceStatus !== 'done')
    .filter((i) => !wanted || i.project.toLowerCase().includes(wanted));
}

/** Arquiva um card local que virou um card de verdade; o selo do agente vai junto. */
export function linkLocalCard(ctx: BoardCtx, localId: string, targetId: string): ItemRow {
  const local = getItem(ctx, localId);
  const target = getItem(ctx, targetId);
  if (!local || local.source !== 'local') throw new CardError(`card local não encontrado: ${localId}`);
  if (!target || target.source === 'local') throw new CardError(`card de destino inválido: ${targetId}`);
  ctx.db.tx(() => {
    const agent = ctx.db.get<{ agent: string | null }>('SELECT agent FROM item_local WHERE item_id = ?', localId)?.agent;
    if (agent) {
      ctx.db.run(
        `INSERT INTO item_local (item_id, agent, agent_cleared_at) VALUES (?, ?, NULL)
         ON CONFLICT(item_id) DO UPDATE SET agent = excluded.agent, agent_cleared_at = NULL`,
        targetId,
        agent,
      );
    }
    ctx.db.run('INSERT INTO item_local (item_id, hidden) VALUES (?, 1) ON CONFLICT(item_id) DO UPDATE SET hidden = 1', localId);
  });
  return target;
}

// --- Selo do agente ------------------------------------------------------------------------------------------------

/**
 * Guarda o selo que a Iris manda para um card. `repoFolder` (onde o agente está trabalhando) é uma pasta dentro de
 * reposRoot ou um caminho absoluto dentro dela; só define a pasta do card quando nada mais define. Um card local
 * acompanha o selo para a coluna dele. Devolve false se o card não existe.
 */
export function setAgentBadge(ctx: BoardCtx, itemId: string, badge: AgentBadge, repoFolder?: string | null): boolean {
  const item = ctx.db.get<{ source: BoardSource }>('SELECT source FROM items WHERE id = ?', itemId);
  if (!item) return false;
  const folder = repoFolder && path.isAbsolute(repoFolder) ? cwdToFolder(ctx, repoFolder) : repoFolder;
  ctx.db.tx(() => {
    const agent = JSON.stringify(badge);
    if (folder) {
      ctx.db.run(
        `INSERT INTO item_local (item_id, agent, agent_cleared_at, agent_repo_folder) VALUES (?, ?, NULL, ?)
         ON CONFLICT(item_id) DO UPDATE SET agent = excluded.agent, agent_cleared_at = NULL, agent_repo_folder = excluded.agent_repo_folder`,
        itemId,
        agent,
        folder,
      );
    } else {
      ctx.db.run(
        `INSERT INTO item_local (item_id, agent, agent_cleared_at) VALUES (?, ?, NULL)
         ON CONFLICT(item_id) DO UPDATE SET agent = excluded.agent, agent_cleared_at = NULL`,
        itemId,
        agent,
      );
    }
    if (item.source === 'local') setLocalCardStatus(ctx, itemId, LOCAL_STATUS_FOR_AGENT[badge.status]);
  });
  return true;
}

/** Tira o selo: o card deixa de estar marcado. Devolve false se o card não existe. */
export function clearAgentBadge(ctx: BoardCtx, itemId: string): boolean {
  if (!ctx.db.get('SELECT 1 FROM items WHERE id = ?', itemId)) return false;
  ctx.db.run('UPDATE item_local SET agent = NULL, agent_cleared_at = ? WHERE item_id = ? AND agent IS NOT NULL', nowIso(ctx), itemId);
  return true;
}

// --- Rotas -----------------------------------------------------------------------------------------------------------
// O que cada rota faz com o corpo já lido como JSON: confere, grava e devolve a resposta. Erros saem como BoardError
// (400 corpo inválido, 404 card não existe); as rotas que a Iris chama levam {ok: false} junto.

const AGENT_STATUSES: readonly AgentStatus[] = ['working', 'waiting', 'done', 'failed', 'abandoned'];
const OK_FALSE = { ok: false };

/** PUT /items/:id/agent — grava (troca) o selo. */
export function putAgentBadge(ctx: BoardCtx, id: string, body: unknown): { ok: true; agent: AgentBadge } {
  const b = readBody(body, OK_FALSE);
  const agent: AgentBadge = {
    status: b.oneOf('status', AGENT_STATUSES),
    title: b.text('title', { max: 300 }),
    taskId: b.text('taskId', { max: 100 }),
    updatedAt: b.isoDate('updatedAt'),
  };
  // Onde o agente está trabalhando: uma pasta dentro de reposRoot ou um caminho absoluto.
  const repoFolder = b.optText('repoFolder', { max: 500, nullish: true });
  if (!setAgentBadge(ctx, id, agent, repoFolder)) throw notFound(id, OK_FALSE);
  return { ok: true, agent };
}

/** DELETE /items/:id/agent — tira o selo. */
export function deleteAgentBadge(ctx: BoardCtx, id: string): { ok: true } {
  if (!clearAgentBadge(ctx, id)) throw notFound(id, OK_FALSE);
  return { ok: true };
}

/** O card local na lista que a Iris recebe. */
export interface LocalCardView {
  id: string;
  ref: string;
  title: string;
  project: string;
  column: string;
  updatedAt: string;
}

/**
 * GET /local-cards[?project=<texto>&all=1] — os cards locais abertos, os mexidos por último primeiro (all=1 inclui os
 * concluídos). Serve para um agente reaproveitar um card em vez de criar outro.
 */
export function localCardsResponse(ctx: BoardCtx, query: { project?: string | null; all?: string | null }): { ok: true; cards: LocalCardView[] } {
  const cards = listLocalCards(ctx, { project: query.project?.trim() || undefined, includeDone: query.all === '1' });
  return {
    ok: true,
    cards: cards.map((c) => ({ id: c.id, ref: c.ref, title: c.title, project: c.project, column: STATUS_LABEL[c.sourceStatus], updatedAt: c.updatedAt })),
  };
}

/** POST /local-cards — "+ Card local" do quadro, ou o card de um agente. A rota responde 201 com o card. */
export function postLocalCard(ctx: BoardCtx, body: unknown): ItemRow {
  const b = readBody(body);
  return createLocalCard(ctx, {
    title: b.text('title', { max: 300 }),
    project: b.optText('project', { min: 0, max: 100 }),
    repoFolder: b.optText('repoFolder', { nullable: true }),
    // "claude": criado por uma sessão de agente (aparece "criado pelo Claude").
    createdBy: b.optOneOf('createdBy', ['claude', 'app'] as const) ?? 'app',
  });
}

/**
 * PATCH /local-cards/:id — os cards locais são os únicos que o quadro pode editar (ele é a fonte deles): título,
 * coluna e `linkTo`, que arquiva o card e passa o selo do agente para um card de verdade.
 */
export function patchLocalCard(ctx: BoardCtx, id: string, body: unknown): { ok: true } | { linkedTo: string } {
  const b = readBody(body);
  const title = b.optText('title', { max: 300 }) ?? undefined;
  const status = b.optOneOf('status', SOURCE_STATUSES);
  const linkTo = b.optText('linkTo', { trim: false }) ?? undefined;

  if (!ctx.db.get("SELECT 1 FROM items WHERE id = ? AND source = 'local'", id)) throw new BoardError(404, `card local não encontrado: ${id}`);
  // Tudo ou nada: um linkTo recusado não deixa o título ou a coluna mudados pela metade.
  return ctx.db.tx(() => {
    if (title) ctx.db.run('UPDATE items SET title = ?, updated_at = ? WHERE id = ?', title, nowIso(ctx), id);
    if (status) setLocalCardStatus(ctx, id, status);
    if (linkTo) return { linkedTo: linkLocalCard(ctx, id, linkTo).id };
    return { ok: true as const };
  });
}

/** PATCH /items/:id — muda os dados locais do card (item_local). Só dado local: nada vai para as fontes. */
export function patchItemLocal(ctx: BoardCtx, id: string, body: unknown): ItemLocalRow {
  const b = readBody(body);
  const patch: ItemLocalUpdate = {};
  if (b.has('manualStatus')) patch.manualStatus = b.optText('manualStatus', { max: 40, nullable: true }) ?? null;
  if (b.has('pinned')) patch.pinned = b.optBool('pinned');
  if (b.has('hidden')) patch.hidden = b.optBool('hidden');
  if (b.has('note')) patch.note = b.optText('note', { min: 0, max: NOTE_MAX, trim: false, nullable: true }) ?? null;
  // null = volta para a pasta automática.
  if (b.has('repoFolder')) patch.repoFolder = b.optText('repoFolder', { nullable: true }) ?? null;

  if (!ctx.db.get('SELECT 1 FROM items WHERE id = ?', id)) throw notFound(id);

  const values: [column: string, value: string | number | null][] = [];
  if (patch.manualStatus !== undefined) {
    values.push(['manual_status', patch.manualStatus], ['manual_status_at', patch.manualStatus ? nowIso(ctx) : null]);
  }
  if (patch.pinned !== undefined) values.push(['pinned', patch.pinned ? 1 : 0]);
  if (patch.hidden !== undefined) values.push(['hidden', patch.hidden ? 1 : 0]);
  if (patch.note !== undefined) values.push(['note', patch.note]);
  if (patch.repoFolder !== undefined) values.push(['repo_folder', patch.repoFolder]);

  return ctx.db.tx(() => {
    if (values.length) {
      const columns = values.map(([column]) => column);
      ctx.db.run(
        `INSERT INTO item_local (item_id, ${columns.join(', ')}) VALUES (?${', ?'.repeat(columns.length)})
         ON CONFLICT(item_id) DO UPDATE SET ${columns.map((c) => `${c} = excluded.${c}`).join(', ')}`,
        id,
        ...values.map(([, value]) => value),
      );
    } else {
      ctx.db.run('INSERT INTO item_local (item_id) VALUES (?) ON CONFLICT(item_id) DO NOTHING', id);
    }
    return toItemLocalRow(ctx.db.get<ItemLocalDbRow>('SELECT * FROM item_local WHERE item_id = ?', id)!);
  });
}
