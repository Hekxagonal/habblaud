// Fork (Board): os cards como a página e a Iris recebem (GET /api/board/items, /items/:id e /cards/find) e o resumo que
// vai no snapshot. Lê só o banco do quadro: nada daqui chama as fontes, fora os detalhes de /cards/find (que passam
// pelo cache de server/board/source-cache.ts).
import type {
  BoardCard,
  BoardResponse,
  BoardRoomCard,
  BoardSummary,
  CardLink,
  CardRepo,
  ChildSummary,
  DetailSection,
  ItemDetails,
  LocalStatus,
  RepoFolderSource,
  Role,
  SourceStatus,
} from '../../shared/board';
import { BOARD_ROOM_MAX, claudeStatusOf, isStoryType, parseWorkLabel } from '../../shared/board';
import { findCard, isCreatedByClaude, listCardRows, toCardRow, type CardDbRow, type CardRow as Row, type ItemLocalRow, type ItemRow } from './cards';
import { BoardError, type BoardCtx } from './ctx';
import { STATUS_LABEL } from './labels';
import { loadRepoContext, resolveRepoFolder, workLabelFolders, type RepoContext } from './repos';
import { azureMarkdown, looksLikeHtml } from './rich-text';
import { getLocalStatusOptions } from './settings';
import { getSourceDetails, sourceUnavailable } from './source-cache';
import { detailsForAgents, fetchDetailsByUrl, type AgentDetails } from './source-details';

interface CardContext {
  repo: RepoContext;
  /** Todo card guardado que o sync ainda devolve, inclusive os de contexto. */
  byId: Map<string, Row>;
  childrenOf: Map<string, Row[]>;
}

/**
 * Dados dos plugins por card: id do plugin -> id do card -> dados. Recebe os cards do quadro (os filhos estão dentro
 * deles) e o que devolver para o id de um card ou de um filho vai em `plugins[<id do plugin>]`.
 */
export type CardExtras = (cards: BoardCard[]) => Record<string, Record<string, unknown>>;

const NOT_FROM_ME: Role[] = ['author', 'child'];
const isMine = (item: ItemRow): boolean => item.roles.some((r) => !NOT_FROM_ME.includes(r));

// Uma consulta só para o quadro todo (sem o `raw` das fontes: ver listCardRows).
function loadCardContext(ctx: BoardCtx): CardContext {
  const rows = listCardRows(ctx, 'i.missing_since IS NULL');
  const childrenOf = new Map<string, Row[]>();
  for (const row of rows) {
    if (!row.item.parentId) continue;
    const list = childrenOf.get(row.item.parentId) ?? [];
    list.push(row);
    childrenOf.set(row.item.parentId, list);
  }
  return {
    repo: loadRepoContext(ctx),
    byId: new Map(rows.map((r) => [r.item.id, r])),
    childrenOf,
  };
}

const activeAgent = (local: ItemLocalRow | null): boolean => local?.agent?.status === 'working' || local?.agent?.status === 'waiting';

// Os cards do quadro: tudo o que o último sync ainda devolve, menos os que eu ocultei e os que são só contexto (aparecem
// dentro da história deles). Os que saíram do sync continuam no banco, mas não aqui. A janela dos concluídos
// (`doneWindowDays`) é aplicada pelo sync, na consulta às fontes: aqui nada é cortado por data, como no My Workflow.
const boardRows = (c: CardContext): Row[] => [...c.byId.values()].filter((row) => !row.item.context && !row.local?.hidden);

// Card local cujo selo do agente foi limpo (a tarefa dele foi fechada na Iris): sai do quadro e só volta com algum
// filtro ligado.
const hiddenUnlessFiltered = ({ item, local }: Row): boolean => item.source === 'local' && !local?.agent && !!local?.agentClearedAt;

// Os filhos abertos primeiro; depois, os mexidos por último.
const childOrder = (a: Row, b: Row): number =>
  Number(a.item.sourceStatus === 'done') - Number(b.item.sourceStatus === 'done') || b.item.updatedAt.localeCompare(a.item.updatedAt);

function localStatus(local: ItemLocalRow | null): LocalStatus {
  const agent = local?.agent ?? null;
  return {
    claude: claudeStatusOf(agent),
    claudeTaskId: agent?.taskId ?? null,
    agent,
    manual: local?.manualStatus ?? null,
  };
}

const link = (item: ItemRow): CardLink => ({ id: item.id, ref: item.ref, title: item.title, type: item.type });

const repoOf = ({ item, local }: Row, repo: RepoContext) =>
  resolveRepoFolder(item, { manual: local?.repoFolder ?? null, agent: local?.agentRepoFolder ?? null }, repo);

/**
 * As pastas do card, a principal primeiro. A história (User Story) tem a soma das pastas dos filhos dela, a com mais
 * filhos na frente; a escolhida à mão vem antes de todas. Só sem nenhuma pasta nos filhos vale a da própria história.
 * O card do Jira tem as pastas de todas as etiquetas `Função:Projeto` (depois da escolhida à mão, se houver).
 */
function reposOf(row: Row, c: CardContext): { repos: CardRepo[]; source: RepoFolderSource | null } {
  const own = repoOf(row, c.repo);
  let source = own.source;
  let folders = own.folder ? [own.folder] : [];
  if (row.item.source === 'jira' && (source === 'label' || source === 'manual')) {
    folders = [...new Set([...folders, ...workLabelFolders(row.item, c.repo)])];
  }
  if (row.item.source === 'azure' && isStoryType(row.item.type)) {
    const count = new Map<string, number>();
    for (const child of c.childrenOf.get(row.item.id) ?? []) {
      const { folder } = repoOf(child, c.repo);
      if (folder) count.set(folder, (count.get(folder) ?? 0) + 1);
    }
    const fromChildren = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([folder]) => folder);
    if (source === 'manual') folders = [...new Set([...folders, ...fromChildren])];
    else if (fromChildren.length) {
      folders = fromChildren;
      source = 'children';
    }
  }
  return { repos: folders.map((folder) => ({ folder, path: c.repo.absPathByFolder.get(folder) ?? null })), source };
}

function toBoardCard(row: Row, c: CardContext): BoardCard {
  const { item, local } = row;
  const { repos, source: repoFolderSource } = reposOf(row, c);
  const parent = item.parentId ? c.byId.get(item.parentId) : undefined;
  // Jira: as etiquetas `Função:Projeto` saem das tags e viram `work`; card sem nenhuma ganha o aviso `workMissing`.
  const work = item.source === 'jira' ? item.tags.flatMap((t) => parseWorkLabel(t) ?? []) : [];
  return {
    id: item.id,
    source: item.source,
    origin: item.origin,
    ref: item.ref,
    title: item.title,
    url: item.url,
    project: item.project,
    projectShort: item.projectShort,
    roles: item.roles,
    type: item.type,
    sourceState: item.sourceState,
    sourceStatus: item.sourceStatus,
    sourceStatusMapped: item.sourceStatusMapped,
    local: localStatus(local),
    createdByClaude: isCreatedByClaude(item),
    hiddenUnlessFiltered: hiddenUnlessFiltered(row),
    priority: item.priority,
    tags: item.source === 'jira' ? item.tags.filter((t) => !parseWorkLabel(t)) : item.tags,
    ...(item.source === 'jira' ? { work, workMissing: work.length === 0 } : {}),
    iteration: item.iteration,
    checklist: item.checklistTotal != null ? { done: item.checklistDone ?? 0, total: item.checklistTotal } : null,
    updatedAt: item.updatedAt,
    pinned: local?.pinned ?? false,
    note: local?.note ?? null,
    inboxCount: local?.notesInbox?.length ?? 0,
    analysis: local?.analysis ?? null,
    repos,
    repoFolder: repos[0]?.folder ?? null,
    repoFolderSource,
    repoPath: repos[0]?.path ?? null,
    parent: parent ? link(parent.item) : null,
    children: [...(c.childrenOf.get(item.id) ?? [])].sort(childOrder).map(
      ({ item: child, local: childLocal }): ChildSummary => ({
        ...link(child),
        sourceState: child.sourceState,
        sourceStatus: child.sourceStatus,
        local: localStatus(childLocal),
        mine: isMine(child),
      }),
    ),
  };
}

// Põe os dados dos plugins nos cards e nos filhos. Um plugin que falha não derruba o quadro: os cards saem sem os dados.
function applyExtras(ctx: BoardCtx, cards: BoardCard[], extras: CardExtras | undefined): void {
  if (!extras || !cards.length) return;
  let byPlugin: Record<string, Record<string, unknown>>;
  try {
    byPlugin = extras(cards);
  } catch (err) {
    ctx.log.warn(`quadro: os dados dos plugins falharam: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const put = (target: { id: string; plugins?: Record<string, unknown> }, plugin: string, byCard: Record<string, unknown>) => {
    const data = byCard[target.id];
    if (data !== undefined) (target.plugins ??= {})[plugin] = data;
  };
  for (const [plugin, byCard] of Object.entries(byPlugin)) {
    if (!byCard) continue;
    for (const card of cards) {
      put(card, plugin, byCard);
      for (const child of card.children) put(child, plugin, byCard);
    }
  }
}

export function getRepoFolders(ctx: BoardCtx): string[] {
  return ctx.db.all<{ folder: string }>('SELECT folder FROM repos ORDER BY folder').map((r) => r.folder);
}

// Os rótulos dos papéis que vêm do board.json. Um papel fixo (ex.: "assignee") sem `label` fica de fora, para a página
// usar o texto traduzido dela; um papel próprio sem `label` aparece com o próprio nome.
function roleLabels(ctx: BoardCtx): Record<string, string> {
  const fixed = new Set(['assignee', 'author', 'reviewer', 'child']);
  const labels: Record<string, string> = {};
  for (const f of ctx.config().azure?.identityFields ?? []) {
    if (f.label) labels[f.role] = f.label;
    else if (!fixed.has(f.role)) labels[f.role] ??= f.role;
  }
  return labels;
}

// Os cards que eu ocultei (PATCH /items/:id {hidden: true}) e que o sync ainda devolve; os locais arquivados entram.
const hiddenRows = (c: CardContext): Row[] => [...c.byId.values()].filter((row) => !row.item.context && !!row.local?.hidden);

/**
 * GET /items — todos os cards do quadro, lidos do banco local, com as listas de que a tela precisa. Com `hidden`
 * (GET /items?hidden=1), no lugar deles vão só os cards ocultos, para a tela oferecer "mostrar de novo".
 */
export function getBoardCards(ctx: BoardCtx, extras?: CardExtras, opts: { hidden?: boolean } = {}): BoardResponse {
  const c = loadCardContext(ctx);
  const cards = (opts.hidden ? hiddenRows(c) : boardRows(c)).map((row) => toBoardCard(row, c));
  applyExtras(ctx, cards, extras);
  const config = ctx.config();
  return {
    cards,
    localStatusOptions: getLocalStatusOptions(ctx),
    repoFolders: getRepoFolders(ctx),
    doneWindowDays: config.doneWindowDays,
    hiddenChildStates: config.azure?.hiddenChildStates ?? [],
    roleLabels: roleLabels(ctx),
    generatedAt: ctx.now().toISOString(),
  };
}

// --- Resumo do snapshot --------------------------------------------------------------------------------------------

const IN_PROGRESS: SourceStatus[] = ['doing', 'review', 'validation'];

// Quem vai primeiro nos quadros das salas: card com um agente trabalhando ou esperando (o de atividade mais recente
// antes), depois os fixados, depois os em andamento / revisão / validação (o mexido por último antes). Fora disso, null.
// O card que o agente acabou de finalizar sai (é quando a Iris tira o papel) até o selo ser limpo.
function roomRank({ item, local }: Row): { tier: number; at: number } | null {
  const time = (iso: string | undefined) => Date.parse(iso ?? '') || 0;
  if (activeAgent(local)) return { tier: 0, at: time(local?.agent?.updatedAt) };
  if (item.sourceStatus === 'done') return null;
  if (local?.pinned) return { tier: 1, at: time(item.updatedAt) };
  if (local?.agent?.status === 'done') return null;
  if (IN_PROGRESS.includes(item.sourceStatus)) return { tier: 2, at: time(item.updatedAt) };
  return null;
}

/**
 * A parte do resumo do snapshot que sai do banco: quantos cards por coluna, os cards em andamento de cada pasta de
 * repositório (pelo caminho absoluto) e os do prédio todo. É chamado a cada mudança no banco: poucas consultas, nenhuma
 * por card.
 */
export function boardSummaryParts(ctx: BoardCtx): Pick<BoardSummary, 'counts' | 'rooms' | 'lobby' | 'lastSyncAt'> {
  const c = loadCardContext(ctx);
  const counts: BoardSummary['counts'] = { todo: 0, doing: 0, review: 0, validation: 0, done: 0 };
  const ranked: { row: Row; tier: number; at: number; paths: string[] }[] = [];
  for (const row of boardRows(c)) {
    // O que só aparece com filtro não está à vista no quadro: não conta.
    if (hiddenUnlessFiltered(row)) continue;
    counts[row.item.sourceStatus]++;
    const rank = roomRank(row);
    if (!rank) continue;
    ranked.push({ row, ...rank, paths: reposOf(row, c).repos.flatMap((r) => (r.path ? [r.path] : [])) });
  }
  ranked.sort((a, b) => a.tier - b.tier || b.at - a.at || a.row.item.id.localeCompare(b.row.item.id));

  const roomCard = ({ item, local }: Row): BoardRoomCard => ({
    id: item.id,
    ref: item.ref,
    title: item.title,
    source: item.source,
    sourceStatus: item.sourceStatus,
    claude: claudeStatusOf(local?.agent),
  });
  const rooms: BoardSummary['rooms'] = {};
  for (const { row, paths } of ranked) {
    for (const path of paths) {
      const list = (rooms[path] ??= []);
      if (list.length < BOARD_ROOM_MAX) list.push(roomCard(row));
    }
  }
  // O último sync que deu certo, das fontes do núcleo (cards e MRs); as fontes dos plugins têm a etiqueta delas.
  const last = ctx.db.get<{ at: string | null }>("SELECT max(finished_at) AS at FROM sync_runs WHERE ok = 1 AND source NOT LIKE 'p:%'");
  return { counts, rooms, lobby: ranked.slice(0, BOARD_ROOM_MAX).map(({ row }) => roomCard(row)), lastSyncAt: last?.at ?? null };
}

// --- Detalhes de um card -------------------------------------------------------------------------------------------

const AZURE_SECTIONS: [field: string, title: string][] = [
  ['System.Description', 'Descrição'],
  ['Microsoft.VSTS.Common.AcceptanceCriteria', 'Critérios de aceite'],
  ['Microsoft.VSTS.TCM.ReproSteps', 'Passos para reproduzir'],
];

// O texto longo guardado em `raw`: os campos do Azure DevOps são HTML ou Markdown (campo a campo; ver looksLikeHtml), os
// do GitLab são Markdown e a descrição do Jira vem em HTML.
function detailSections(item: ItemRow): DetailSection[] {
  const raw = (item.raw ?? {}) as Record<string, unknown>;
  if (item.source === 'azure') {
    const fields = (raw.fields ?? {}) as Record<string, unknown>;
    const formats = (raw.multilineFieldsFormat ?? {}) as Record<string, unknown>;
    return AZURE_SECTIONS.flatMap(([field, title]): DetailSection[] => {
      const content = fields[field];
      if (typeof content !== 'string' || !content.trim()) return [];
      const format = formats[field];
      const declared = typeof format === 'string' ? format.toLowerCase() : undefined;
      const markdown = declared === 'markdown' || (!declared && !looksLikeHtml(content));
      return [markdown ? { title, format: 'markdown', content: azureMarkdown(content) } : { title, format: 'html', content }];
    });
  }
  if (item.source === 'gitlab' && typeof raw.description === 'string' && raw.description.trim()) {
    return [{ title: 'Descrição', format: 'markdown', content: raw.description }];
  }
  // Jira: a descrição já renderizada em HTML pelo próprio Jira (expand=renderedFields; sources/jira.ts).
  if (item.source === 'jira' && typeof raw.descriptionHtml === 'string' && raw.descriptionHtml.trim()) {
    return [{ title: 'Descrição', format: 'html', content: raw.descriptionHtml }];
  }
  return [];
}

/** Qualquer card guardado, inclusive os que já não estão no quadro. null se não existe. */
export function getItemDetails(ctx: BoardCtx, id: string, extras?: CardExtras): ItemDetails | null {
  const row = ctx.db.get<CardDbRow>('SELECT i.*, l.* FROM items i LEFT JOIN item_local l ON l.item_id = i.id WHERE i.id = ?', id);
  if (!row) return null;

  const { item, local } = toCardRow(row);
  const card = toBoardCard({ item, local }, loadCardContext(ctx));
  applyExtras(ctx, [card], extras);
  return {
    card,
    sections: detailSections(item),
    createdAt: item.createdAt,
    firstSeenAt: item.firstSeenAt,
    syncedAt: item.syncedAt,
    missingSince: item.missingSince,
    inbox: local?.notesInbox ?? [],
  };
}

/** GET /items/:id — os detalhes do card para o modal (descrição, datas...). 404 se o card não existe. */
export function itemDetailsResponse(ctx: BoardCtx, id: string, extras?: CardExtras): ItemDetails {
  const details = getItemDetails(ctx, id, extras);
  if (!details) throw new BoardError(404, `card não encontrado: ${id}`);
  return details;
}

// --- GET /cards/find -------------------------------------------------------------------------------------------------

/** O card como a Iris e a CLI dos agentes recebem (a Iris lê `repoPath`: não mude os nomes). */
export interface FoundCard {
  id: string;
  ref: string;
  source: BoardCard['source'];
  title: string;
  url: string | null;
  /** "<origem> / <projeto>" */
  project: string;
  sourceState: string;
  column: string;
  localStatus: LocalStatus;
  /** A pasta principal do card; `repos` tem todas (uma história pode ter várias). */
  repoFolder: string | null;
  repoPath: string | null;
  repos: CardRepo[];
  note: string | null;
}

export type FindCardResponse =
  | { ok: true; card: null; details: AgentDetails; hint: string }
  | { ok: true; card: FoundCard; details: AgentDetails | null; detailsFetchedAt?: string; detailsCached?: boolean; detailsError?: string };

function cardView(ctx: BoardCtx, id: string): FoundCard | null {
  const c = getItemDetails(ctx, id)?.card;
  if (!c) return null;
  return {
    id: c.id,
    ref: c.ref,
    source: c.source,
    title: c.title,
    url: c.url || null,
    project: `${c.origin} / ${c.project}`,
    sourceState: c.sourceState,
    column: STATUS_LABEL[c.sourceStatus],
    localStatus: c.local,
    repoFolder: c.repoFolder,
    repoPath: c.repoPath,
    repos: c.repos,
    note: c.note,
  };
}

/**
 * GET /cards/find?ref=<ref | URL | id do card>[&refresh=1] — um card e os detalhes dele na fonte (descrição,
 * comentários, vínculos). Vai a cópia de item_source_cache enquanto o card não muda lá; `refresh` lê de novo. É o que
 * um agente precisa para trabalhar num card: o `claude-task show` da Iris e a ferramenta ver_card dela chamam isto.
 *
 * Erros (BoardError com {ok: false}): 400 sem `ref`; 409 ref ambígua, com `candidates`; 404 card não encontrado; 502 a
 * fonte não respondeu (só para um endereço de card que não está no quadro).
 */
export async function findCardResponse(ctx: BoardCtx, ref: string | null | undefined, opts: { refresh?: boolean } = {}): Promise<FindCardResponse> {
  const fail = (status: number, error: string, extra?: Record<string, unknown>): BoardError => new BoardError(status, error, { ok: false, ...extra });
  const input = ref?.trim() ?? '';
  if (!input) throw fail(400, 'uso: /api/board/cards/find?ref=<ref|URL|id>');

  const found = findCard(ctx, input);
  if (found && 'candidates' in found) {
    throw fail(409, `"${input}" é ambíguo: use o id`, { candidates: found.candidates.map((c) => ({ id: c.id, ref: c.ref, title: c.title })) });
  }
  if (!found) {
    // Não é um dos meus cards: ainda dá para ler direto da fonte, pelo endereço.
    let details = null;
    try {
      details = /^https?:\/\//.test(input) ? await fetchDetailsByUrl(ctx, input) : null;
    } catch (err) {
      throw fail(502, sourceUnavailable(err).message);
    }
    if (!details) throw fail(404, `card não encontrado: ${input} (sincronize o quadro ou passe a URL)`);
    return { ok: true, card: null, details: detailsForAgents(details), hint: 'Card fora do app: use `start --new-card` para registrar a tarefa.' };
  }

  const card = cardView(ctx, found.item.id)!;
  let details: AgentDetails | null = null;
  let detailsAt: { detailsFetchedAt: string; detailsCached: boolean } | undefined;
  let detailsError: string | undefined;
  try {
    const got = await getSourceDetails(ctx, found.item, opts);
    if (got) {
      details = detailsForAgents(got.details);
      detailsAt = { detailsFetchedAt: got.fetchedAt, detailsCached: got.cached };
      if (got.error) detailsError = `não foi possível ler da fonte agora (vai a cópia de ${got.fetchedAt}): ${got.error}`;
    }
  } catch (err) {
    detailsError = sourceUnavailable(err).message;
  }
  return { ok: true, card, details, ...detailsAt, ...(detailsError ? { detailsError } : {}) };
}
