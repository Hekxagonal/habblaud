// Fork (Board): o quadro de cards do Habblaud (docs/board.md). Tipos trocados entre o servidor (server/board/), a
// página (client/src/board/), os plugins (shared/board-plugin.ts) e a Iris (rotas /api/board/*). Sem imports do
// servidor nem do navegador aqui.
//
// O quadro junta os cards do Azure DevOps e do GitLab (lidos, só para leitura, pelas CLIs `az` e `glab`), os do Jira
// Cloud (lidos por HTTPS, só GET, com o token do .env) e os cards locais. Nada daqui entra em `agents`, no feed nem vai ao Habblaud World: o resumo vai em `OfficeSnapshot.board` e o
// resto sai pelas rotas /api/board/*.

export type BoardSource = 'azure' | 'gitlab' | 'jira' | 'local';

// Um card tem duas camadas de status, independentes e sempre mostradas lado a lado:
//  - status na fonte: o que o Azure DevOps / GitLab dizem (ou o próprio quadro, nos cards locais). Vem do sync e
//    decide a coluna.
//  - status local: só existe no banco do quadro (selo do agente + um status escolhido à mão). Nunca vai às fontes.
export type SourceStatus = 'todo' | 'doing' | 'review' | 'validation' | 'done';
export const SOURCE_STATUSES: readonly SourceStatus[] = ['todo', 'doing', 'review', 'validation', 'done'];

/** Como o selo do agente aparece no card ("abandoned" aparece como "failed"). */
export type ClaudeStatus = 'working' | 'waiting' | 'done' | 'failed';
/** Estado da tarefa de agente num card. As tarefas moram na Iris, que grava o selo por PUT /api/board/items/:id/agent. */
export type AgentStatus = ClaudeStatus | 'abandoned';
export interface AgentBadge {
  status: AgentStatus;
  title: string;
  taskId: string;
  updatedAt: string;
}

// Anotações do card (contrato em assistent-iris/docs/fluxo-anotacoes.md). A Iris põe as anotações novas na caixa de
// entrada, analisa e junta tudo na nota do card.
export type NoteSource = 'agent' | 'user' | 'iris';
export interface NoteEntry {
  id: string;
  at: string;
  source: NoteSource;
  author: string;
  taskId?: string;
  /** Até 4000 caracteres. */
  text: string;
}

/** pending: esperando a Iris; requested: pedido pelo botão; running: a Iris está analisando; failed: erro. */
export type AnalysisStatus = 'pending' | 'requested' | 'running' | 'failed';
export interface CardAnalysis {
  status?: AnalysisStatus;
  since?: string;
  reason?: string;
  lastAnalyzedAt?: string;
}

export interface LocalStatus {
  claude: ClaudeStatus | null;
  claudeTaskId: string | null;
  agent: AgentBadge | null;
  /** Opção escolhida à mão, ex.: "Foco", "Bloqueado". */
  manual: string | null;
}

/**
 * Meu papel no card. Os fixos: assignee, author, reviewer e child (meu nome está num filho do card). Os demais vêm de
 * `azure.identityFields` no board.json (ex.: "frontend", "backend").
 */
export type Role = string;

/** `label`: pela etiqueta `Função:Projeto` de um card do Jira (o projeto dá a pasta). */
export type RepoFolderSource = 'manual' | 'remote' | 'link' | 'rule' | 'agent' | 'children' | 'label';

/** Uma pasta de código de um card. `path`: o caminho absoluto; null se a pasta não está (mais) no disco. */
export interface CardRepo {
  folder: string;
  path: string | null;
}

const STORY_TYPES = new Set(['user story', 'product backlog item']);

/** Tipos do Azure que são histórias: aparecem no quadro com os filhos dentro. */
export function isStoryType(type: string): boolean {
  return STORY_TYPES.has(type.trim().toLowerCase());
}

/** Um card como a fonte devolve, já normalizado (server/board/sources/). */
export interface NormalizedItem {
  /** "ado:158327" | "gitlab:<host>:32641" | "jira:<nome>:10042" | "local:<id>" */
  id: string;
  source: BoardSource;
  origin: string;
  ref: string;
  title: string;
  url: string;
  project: string;
  projectShort: string;
  roles: Role[];
  /** true = veio só como contexto (um pai, ou um filho que a consulta principal não trouxe): não é card do quadro. */
  context: boolean;
  parentId: string | null;
  repoFolder: string | null;
  repoFolderSource: RepoFolderSource | null;
  type: string;
  sourceState: string;
  sourceStatus: SourceStatus;
  sourceStatusMapped: boolean;
  /** 1 alta … 4 baixa */
  priority: number | null;
  tags: string[];
  iteration: string | null;
  checklist: { done: number; total: number } | null;
  createdAt: string;
  updatedAt: string;
  raw: unknown;
}

export interface SourceResult {
  source: BoardSource;
  origin: string;
  items: NormalizedItem[];
  note?: string;
}

export interface CardLink {
  id: string;
  ref: string;
  title: string;
  type: string;
}

export interface ChildSummary extends CardLink {
  sourceState: string;
  sourceStatus: SourceStatus;
  local: LocalStatus;
  /** Meu nome num dos campos de identidade do filho. */
  mine: boolean;
  /** Dados dos plugins para este filho (id do plugin -> dados). */
  plugins?: Record<string, unknown>;
}

/** O card como a página e a Iris recebem (GET /api/board/items). */
export interface BoardCard {
  id: string;
  source: BoardSource;
  origin: string;
  ref: string;
  title: string;
  url: string;
  project: string;
  projectShort: string;
  roles: Role[];
  type: string;
  sourceState: string;
  sourceStatus: SourceStatus;
  sourceStatusMapped: boolean;
  local: LocalStatus;
  /** Card local criado por uma sessão de agente (POST /api/board/local-cards com createdBy "claude"). */
  createdByClaude: boolean;
  /** Card local cujo selo foi limpo: só aparece com algum filtro ligado. */
  hiddenUnlessFiltered: boolean;
  priority: number | null;
  tags: string[];
  iteration: string | null;
  checklist: { done: number; total: number } | null;
  updatedAt: string;
  pinned: boolean;
  note: string | null;
  inboxCount: number;
  analysis: CardAnalysis | null;
  /** Todas as pastas do código do card, a principal primeiro. Só uma história tem mais de uma: as dos filhos dela. */
  repos: CardRepo[];
  /** A pasta principal (a primeira de `repos`), relativa a reposRoot ("cultbr/gestao-frontend"). */
  repoFolder: string | null;
  repoFolderSource: RepoFolderSource | null;
  /** Caminho absoluto da pasta principal; null se ela não está (mais) no disco. */
  repoPath: string | null;
  parent: CardLink | null;
  children: ChildSummary[];
  /** Dados dos plugins para este card (id do plugin -> dados; shared/board-plugin.ts `cardExtras`). */
  plugins?: Record<string, unknown>;
  /** Jira: as etiquetas `Função:Projeto` do card (elas saem de `tags`). */
  work?: WorkLabel[];
  /** Jira: o card não tem nenhuma etiqueta `Função:Projeto`. */
  workMissing?: boolean;
}

/** Uma etiqueta `Função:Projeto` do Jira ("desenvolvimento:forseti"): o tipo do trabalho e o repositório. */
export interface WorkLabel {
  /** A etiqueta como está no Jira. */
  label: string;
  /** A função, com a primeira letra maiúscula ("Desenvolvimento"). */
  fn: string;
  /** O projeto em minúsculas ("forseti"): o nome da pasta do repositório. */
  project: string;
}

const WORK_LABEL_RE = /^([A-Za-zÀ-ÿ]+):([A-Za-z0-9._-]+)$/;

/** "desenvolvimento:forseti" -> {fn: "Desenvolvimento", project: "forseti"}; outra etiqueta -> null. */
export function parseWorkLabel(label: string): WorkLabel | null {
  const m = WORK_LABEL_RE.exec(label.trim());
  if (!m) return null;
  const fn = m[1]!.toLowerCase();
  return { label, fn: fn.charAt(0).toUpperCase() + fn.slice(1), project: m[2]!.toLowerCase() };
}

export interface RepoInfo {
  folder: string;
  absPath: string;
  remoteUrl: string | null;
}

export interface RepoRule {
  source: BoardSource | 'any';
  /** Trecho do título/tags, ou /regex/ (sem diferenciar maiúsculas). */
  match: string;
  folder: string;
}

/** Cor: uma das chaves de BOARD_COLORS. */
export interface LocalStatusOption {
  label: string;
  color: string;
}

/** Cores das etiquetas (status local, plugins). O cliente decide o tom de cada uma. */
export const BOARD_COLORS = ['gray', 'red', 'orange', 'gold', 'green', 'cyan', 'blue', 'purple', 'magenta'] as const;
export type BoardColor = (typeof BOARD_COLORS)[number];

export interface DetailSection {
  title: string;
  format: 'html' | 'markdown';
  content: string;
}

/** Um comentário na fonte: de um card ou de um MR/PR. `context`: arquivo e linha (revisão de código). */
export interface SourceComment {
  author: string;
  at: string;
  format: 'html' | 'markdown';
  content: string;
  context?: string | null;
  status?: string | null;
}

export type SourceLinkGroup = 'item' | 'code' | 'file' | 'web';
export interface SourceLink {
  group: SourceLinkGroup;
  label: string;
  ref: string | null;
  title: string | null;
  state: string | null;
  url: string | null;
  /** Quando é um card guardado aqui (abre no quadro). */
  itemId: string | null;
}

/** GET /api/board/items/:id/source */
export type ItemSourceResponse =
  | { available: false; reason: string }
  | {
      available: true;
      comments: SourceComment[];
      links: SourceLink[];
      fetchedAt: string;
      cached: boolean;
      error?: string;
      note?: string;
    };

/** GET /api/board/items/:id */
export interface ItemDetails {
  card: BoardCard;
  sections: DetailSection[];
  createdAt: string;
  firstSeenAt: string;
  syncedAt: string;
  missingSince: string | null;
  inbox: NoteEntry[];
}

/** GET /api/board/items/:id/notes e cada card de GET /api/board/notes/queue (contrato com a Iris). */
export interface CardNotes {
  id: string;
  ref: string;
  title: string;
  project: string;
  note: string | null;
  inbox: NoteEntry[];
  analysis: CardAnalysis | null;
}

// --- MRs / PRs -------------------------------------------------------------------------------------------------------

export type MrStatus = 'open' | 'merged' | 'closed';
export type MrRole = 'author' | 'reviewer' | 'assignee';
export interface MrReviewer {
  name: string;
  vote: string | null;
  required: boolean;
}
export interface MrLink {
  itemId: string;
  ref: string;
  title: string;
  type: string | null;
  state: string | null;
  url: string | null;
}
export interface MrLinkView extends MrLink {
  /** É um card guardado aqui: abre os detalhes no quadro. */
  stored: boolean;
}

/** De onde vem um MR/PR. */
export type MrSource = 'azure' | 'gitlab' | 'github';
export const MR_SOURCES: readonly MrSource[] = ['azure', 'gitlab', 'github'];

export interface MergeRequestView {
  /** "azure:<org>:117523" | "gitlab:<host>:56050" | "github:<dono>:2456" */
  id: string;
  source: MrSource;
  origin: string;
  ref: string;
  title: string;
  description: string | null;
  url: string;
  project: string;
  repo: string;
  status: MrStatus;
  sourceState: string;
  draft: boolean;
  author: string;
  roles: MrRole[];
  reviewers: MrReviewer[];
  sourceBranch: string;
  targetBranch: string;
  mergeStatus: string | null;
  links: MrLinkView[];
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  syncedAt: string;
  mergeCommit: string | null;
  /** O commit da ponta do PR (só no GitHub): o merge pedido pela tela vale para ele. */
  headSha?: string | null;
  /** O repositório está na lista de escrita das configurações: dá para comentar, editar, revisar e mergear por aqui. */
  writable?: boolean;
  /** Dados dos plugins para este MR (id do plugin -> dados; `mrExtras`). */
  plugins?: Record<string, unknown>;
}

export interface MrSyncState {
  origin: string;
  last: { startedAt: string; ok: boolean | null; error: string | null };
  lastOkAt: string | null;
}

/** GET /api/board/merge-requests */
export interface MergeRequestsResponse {
  mergeRequests: MergeRequestView[];
  days: number;
  running: boolean;
  syncs: MrSyncState[];
}

/** GET /api/board/merge-requests/:id/comments */
export interface MrCommentsResponse {
  mr: { id: string; ref: string; title: string; url: string; status: string };
  comments: SourceComment[];
  fetchedAt: string;
  cached: boolean;
  error?: string;
}

// --- Quadro, sync e configurações ------------------------------------------------------------------------------------

/** GET /api/board/items */
export interface BoardResponse {
  cards: BoardCard[];
  localStatusOptions: LocalStatusOption[];
  repoFolders: string[];
  doneWindowDays: number;
  /** Estados de filho que o card da história esconde (board.json `azure.hiddenChildStates`), em minúsculas. */
  hiddenChildStates: string[];
  /** Rótulos dos papéis vindos de `azure.identityFields` (papel -> rótulo). */
  roleLabels: Record<string, string>;
  generatedAt: string;
}

/** Fontes do serviço de sync. As dos plugins têm o id "p:<plugin>:<fonte>". */
export type CoreSyncSource = 'azure' | 'gitlab' | 'jira' | 'mrs';
export type SyncSourceId = CoreSyncSource | `p:${string}`;

export interface SyncSourceState {
  id: SyncSourceId;
  label: string;
  running: boolean;
  queued: boolean;
  last: { startedAt: string; finishedAt: string | null; ok: boolean | null; error: string | null; note?: string | null } | null;
  lastOkAt: string | null;
  /** Próximo sync automático (ISO); null com o automático desligado. */
  nextAutoAt: string | null;
}

/** GET /api/board/sync/status */
export interface SyncStatusResponse {
  running: boolean;
  queued: boolean;
  autoSync: boolean;
  sources: SyncSourceState[];
}

/** POST /api/board/sync {sources?} */
export interface SyncRequest {
  sources?: SyncSourceId[];
}
export interface SyncSourceResult {
  ok: boolean;
  error?: string;
  note?: string;
  timedOut?: boolean;
}
/** A resposta do POST /api/board/sync (o servidor acrescenta os detalhes de cada fonte: server/board/sync-service.ts). */
export interface SyncResult {
  /** Todas as fontes pedidas deram certo. */
  ok: boolean;
  sources: Partial<Record<SyncSourceId, SyncSourceResult>>;
}

export interface StatusRow {
  source: Exclude<BoardSource, 'local'>;
  sourceState: string;
  /** null = sem mapeamento (cai em "todo"). */
  sourceStatus: SourceStatus | null;
  cardCount: number;
}

/** Intervalos do sync automático, em segundos: "cards" (cards e MRs), "openMrs" (MRs abertos) e os das fontes de plugin. */
export type SyncIntervals = Record<string, number>;

export interface SyncIntervalInfo {
  key: string;
  label: string;
  seconds: number;
  min: number;
  max: number;
}

/** GET /api/board/settings */
export interface BoardSettingsResponse {
  autoSync: boolean;
  intervals: SyncIntervalInfo[];
  statusRows: StatusRow[];
  localStatusOptions: LocalStatusOption[];
  reposRoot: string;
  repos: (RepoInfo & { scannedAt: string })[];
  repoRules: RepoRule[];
  /** As fontes configuradas no board.json (sem credenciais: elas ficam com as CLIs). */
  sources: { source: Exclude<BoardSource, 'local'>; origin: string; label: string }[];
  /** O erro do board.json quando o arquivo está inválido (o quadro segue com a configuração anterior). */
  configError?: string;
  plugins: BoardPluginInfo[];
  storage: { dbBytes: number; freeBytes: number; tables: { name: string; rows: number }[] };
  /** A escrita em MRs/PRs: os repositórios que podem entrar na lista (os de `github[]`) e os que estão nela. */
  mrWrite: { available: string[]; repos: string[] };
}

/** PUT /api/board/settings: só o que veio muda. */
export interface BoardSettingsUpdate {
  autoSync?: boolean;
  intervals?: SyncIntervals;
  statusMap?: { source: Exclude<BoardSource, 'local'>; sourceState: string; sourceStatus: SourceStatus | null }[];
  localStatusOptions?: LocalStatusOption[];
  repoRules?: RepoRule[];
  /** A lista de repositórios com escrita ("dono/repo"), inteira. */
  mrWriteRepos?: string[];
}

// --- Escrita em MRs / PRs (só GitHub, só repositórios da lista de escrita) -------------------------------------------

export type MrWriteOp = 'comment' | 'edit' | 'review' | 'merge';
/** Quem pediu a escrita, como o pedido se declara: a página do quadro ou a Iris (depois do cartão de permissão). */
export type MrWriteVia = 'page' | 'iris';

/** POST /api/board/merge-requests/:id/comments */
export interface MrCommentRequest {
  body: string;
  /** O id de um comentário de revisão (de código): a resposta entra na conversa dele. */
  replyTo?: number;
  via?: MrWriteVia;
}

/** PATCH /api/board/merge-requests/:id: só o que veio muda. */
export interface MrEditRequest {
  title?: string;
  description?: string;
  targetBranch?: string;
  /** "closed" fecha sem mergear; "open" reabre. */
  state?: 'open' | 'closed';
  addReviewers?: string[];
  removeReviewers?: string[];
  via?: MrWriteVia;
}

/** POST /api/board/merge-requests/:id/review */
export interface MrReviewRequest {
  event: 'approve' | 'request_changes' | 'comment';
  body?: string;
  via?: MrWriteVia;
}

/** POST /api/board/merge-requests/:id/merge: só a página, com a confirmação da tela. */
export interface MrMergeRequest {
  /** O commit da ponta que a tela mostrou (`headSha`): se o PR ganhou commit depois, o GitHub recusa. */
  sha: string;
  confirm: true;
}

/** A resposta de uma escrita: o MR relido da fonte e, quando há, o endereço do que foi criado. */
export interface MrWriteResponse {
  mr: MergeRequestView;
  url: string | null;
}

/**
 * GET /api/board/merge-requests/:id/merge-check: se o merge pode ser pedido agora. `blocked` é o motivo quando não
 * pode (o job que grava o número da versão ainda roda no repositório), ou null.
 */
export interface MrMergeCheckResponse {
  blocked: string | null;
}

/** GET /api/board/mr-writes: as últimas escritas pedidas. */
export interface MrWriteLogEntry {
  at: string;
  mrId: string;
  ref: string;
  project: string;
  op: MrWriteOp;
  via: MrWriteVia;
  ok: boolean;
  error: string | null;
  detail: string | null;
}

/** PATCH /api/board/items/:id: só dado local. */
export interface ItemLocalUpdate {
  manualStatus?: string | null;
  pinned?: boolean;
  hidden?: boolean;
  /** Até 2000 caracteres. */
  note?: string | null;
  repoFolder?: string | null;
}

// Limpeza do armazenamento. Nada é apagado sozinho: a tela lista os candidatos e só some o que for escolhido e
// confirmado (o servidor confere de novo cada id).
//  - cards: cards do Azure/GitLab que o sync não devolve mais; mrs: MRs fechados fora da janela de MRs;
//    localCards: cards locais criados há mais de `limits.localDays` dias.
export type CleanupKind = 'cards' | 'mrs' | 'localCards';
export const CLEANUP_KINDS: readonly CleanupKind[] = ['cards', 'mrs', 'localCards'];

export interface CleanupItem {
  id: string;
  ref: string;
  title: string;
  /** "azure:<org>" | "gitlab:<host>"; null = local. */
  sourceKey: string | null;
  sourceLabel: string;
  repo: string | null;
  status: string;
  /** Por que é candidato: fora do sync desde / última atividade / criado em. */
  date: string;
}

export interface CleanupCandidates {
  sources: { key: string; label: string }[];
  limits: { mrDays: number; localDays: number };
  candidates: Record<CleanupKind, CleanupItem[]>;
}

/** GET /api/board/storage */
export type BoardStorageResponse = BoardSettingsResponse['storage'] & CleanupCandidates;

/** Um plugin carregado (GET /api/board/plugins). */
export interface BoardPluginInfo {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  /** Tem client.mjs (GET /api/board/plugins/<id>/client.js). */
  client: boolean;
  /** Muda quando os arquivos do plugin mudam (para o navegador recarregar o client). */
  rev: string;
  error?: string;
}

/** O resumo que vai no snapshot (`OfficeSnapshot.board`). Pequeno: a página busca o resto quando `rev` muda. */
export interface BoardSummary {
  /** Sobe a cada mudança no banco do quadro. */
  rev: number;
  syncing: boolean;
  /** Fontes sincronizando agora. */
  syncingSources: SyncSourceId[];
  lastSyncAt: string | null;
  /** Cards do quadro por coluna (sem os de contexto e os ocultos). */
  counts: Record<SourceStatus, number>;
  /** Até 3 cards em andamento por pasta de repositório (caminho absoluto), para os quadros das salas. */
  rooms: Record<string, BoardRoomCard[]>;
  /** Até 3 cards em andamento do prédio todo, para o quadro da recepção. */
  lobby: BoardRoomCard[];
  /** Muda quando a lista de plugins (ou o client de algum) muda. */
  pluginsRev: string;
}

export interface BoardRoomCard {
  id: string;
  ref: string;
  title: string;
  source: BoardSource;
  sourceStatus: SourceStatus;
  claude: ClaudeStatus | null;
}

export const BOARD_ROOM_MAX = 3;
export const NOTE_MAX = 2000;
export const NOTE_ENTRY_MAX = 4000;

/** Rótulo da coluna (texto em PT: quem mostra passa por tr()). */
export const SOURCE_STATUS_LABEL: Record<SourceStatus, string> = {
  todo: 'A fazer',
  doing: 'Em andamento',
  review: 'Em revisão',
  validation: 'Em validação',
  done: 'Concluído',
};

export function isSourceStatus(v: unknown): v is SourceStatus {
  return typeof v === 'string' && (SOURCE_STATUSES as readonly string[]).includes(v);
}

/** "abandoned" aparece como "failed". */
export function claudeStatusOf(agent: AgentBadge | null | undefined): ClaudeStatus | null {
  if (!agent) return null;
  return agent.status === 'abandoned' ? 'failed' : agent.status;
}
