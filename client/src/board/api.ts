// Fork (Board): as rotas /api/board/* (docs/board.md) como funções tipadas. O `BoardApi` é o que a tela usa; quem o
// implementa é o `httpApi` (o servidor) ou, no modo demonstração (?mock=1), o `MockApi` de board/mock.ts, que guarda
// tudo na memória da página. Erros chegam como `Error(mensagem)`, com o texto de `{error}` da resposta.
import { tr } from '../../../shared/i18n';
import type {
  BoardPluginInfo,
  BoardResponse,
  BoardSettingsResponse,
  BoardSettingsUpdate,
  CardNotes,
  ItemDetails,
  ItemLocalUpdate,
  ItemSourceResponse,
  MergeRequestsResponse,
  MrCommentsResponse,
  MrEditRequest,
  MrMergeCheckResponse, MrWriteResponse,
  SourceStatus,
  SyncResult,
  SyncSourceId,
  SyncStatusResponse,
} from '../../../shared/board';

/** POST /api/board/local-cards */
export interface NewLocalCard {
  title: string;
  project?: string;
  repoFolder?: string | null;
}

/** PATCH /api/board/local-cards/:id */
export interface LocalCardUpdate {
  title?: string;
  /** A coluna do card local. */
  status?: SourceStatus;
  /** Liga o card local a um card de verdade (e arquiva o local). */
  linkTo?: string;
}

/** Um card de GET /api/board/local-cards. */
export interface LocalCardInfo {
  id: string;
  ref: string;
  title: string;
  project: string;
  column: string;
  updatedAt: string;
}

/** GET /api/board/storage */
export interface BoardStorageInfo {
  dbBytes: number;
  freeBytes: number;
  tables: { name: string; rows: number }[];
  [extra: string]: unknown;
}

export interface BoardApi {
  /** GET /items */
  items(): Promise<BoardResponse>;
  /** GET /items?hidden=1: só os cards ocultos (as Configurações oferecem "mostrar de novo"). */
  hiddenItems(): Promise<BoardResponse>;
  /** GET /items/:id */
  item(id: string): Promise<ItemDetails>;
  /** PATCH /items/:id (só dado local). */
  patchItem(id: string, patch: ItemLocalUpdate): Promise<void>;
  /** GET /items/:id/source[?refresh=1] */
  itemSource(id: string, refresh?: boolean): Promise<ItemSourceResponse>;
  /** POST /items/:id/notes/request (o botão "Analisar Notas com a Iris"). */
  requestAnalysis(id: string): Promise<CardNotes>;
  /** GET /local-cards[?project=&all=1] */
  localCards(opts?: { project?: string; all?: boolean }): Promise<LocalCardInfo[]>;
  /** POST /local-cards */
  createLocalCard(input: NewLocalCard): Promise<{ id: string; ref: string }>;
  /** PATCH /local-cards/:id */
  updateLocalCard(id: string, patch: LocalCardUpdate): Promise<{ linkedTo?: string }>;
  /** GET /merge-requests */
  mergeRequests(): Promise<MergeRequestsResponse>;
  /** GET /merge-requests/:id/comments[?refresh=1] */
  mrComments(id: string, refresh?: boolean): Promise<MrCommentsResponse>;
  /** POST /merge-requests/:id/comments: comenta no PR (só repositórios da lista de escrita). */
  mrComment(id: string, body: string): Promise<MrWriteResponse>;
  /** PATCH /merge-requests/:id: título, descrição, destino, fechar ou reabrir. */
  mrEdit(id: string, patch: MrEditRequest): Promise<MrWriteResponse>;
  /** GET /merge-requests/:id/merge-check: se o merge tem que esperar (o job da versão ainda roda). */
  mrMergeCheck(id: string): Promise<MrMergeCheckResponse>;
  /** POST /merge-requests/:id/merge: mergeia o commit `sha` (o que a tela mostrou), já confirmado na tela. */
  mrMerge(id: string, sha: string): Promise<MrWriteResponse>;
  /** GET /sync/status */
  syncStatus(): Promise<SyncStatusResponse>;
  /** POST /sync: sincroniza agora (tudo, ou só as fontes pedidas) e espera terminar. */
  sync(sources?: SyncSourceId[]): Promise<SyncResult>;
  /** GET /settings */
  settings(): Promise<BoardSettingsResponse>;
  /** PUT /settings: só o que veio muda. */
  saveSettings(update: BoardSettingsUpdate): Promise<BoardSettingsResponse>;
  /** POST /repos/scan */
  scanRepos(): Promise<unknown>;
  /** GET /storage */
  storage(): Promise<BoardStorageInfo>;
  /** POST /storage/cleanup */
  storageCleanup(body: unknown): Promise<unknown>;
  /** POST /storage/vacuum */
  storageVacuum(): Promise<unknown>;
  /** GET /plugins */
  plugins(): Promise<BoardPluginInfo[]>;
  /** Uma rota do plugin: /p/<id><path>. */
  plugin<T = unknown>(id: string, method: string, path: string, body?: unknown): Promise<T>;
}

export const BOARD_API = '/api/board';

const enc = encodeURIComponent;

interface RequestOptions {
  body?: unknown;
  /** Respostas com erro HTTP que ainda assim trazem o resultado (ex.: o sync que falhou numa fonte). */
  accept?: (data: unknown) => boolean;
}

/** Chama uma rota do quadro. `fetchImpl` existe para os testes. */
export async function boardRequest<T>(method: string, path: string, opts: RequestOptions = {}, fetchImpl: typeof fetch = fetch): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
  if (opts.body !== undefined || method === 'POST' || method === 'PUT' || method === 'PATCH') {
    init.headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
    init.body = JSON.stringify(opts.body ?? {});
  }
  let res: Response;
  try {
    res = await fetchImpl(`${BOARD_API}${path}`, init);
  } catch {
    throw new Error(tr('Sem conexão com o Habblaud.'));
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // Resposta sem JSON (204, guard, proxy): segue com null.
  }
  if (res.ok || opts.accept?.(data)) return data as T;
  const error = (data as { error?: unknown } | null)?.error;
  throw new Error(typeof error === 'string' && error ? error : tr('erro {0}', [res.status]));
}

const query = (params: Record<string, string | undefined>): string => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : '';
};

const isSyncResult = (data: unknown): boolean => {
  const sources = (data as { sources?: unknown } | null)?.sources;
  return typeof sources === 'object' && sources !== null && !Array.isArray(sources);
};

/** As fontes que falharam num sync. */
export function failedSources(result: SyncResult): { id: SyncSourceId; error?: string }[] {
  return Object.entries(result.sources).flatMap(([id, r]) => (r && !r.ok ? [{ id: id as SyncSourceId, error: r.error }] : []));
}

/** As rotas de verdade. */
export function httpApi(fetchImpl?: typeof fetch): BoardApi {
  const call = <T>(method: string, path: string, opts?: RequestOptions) => boardRequest<T>(method, path, opts, fetchImpl);
  return {
    items: () => call('GET', '/items'),
    hiddenItems: () => call('GET', '/items?hidden=1'),
    item: (id) => call('GET', `/items/${enc(id)}`),
    patchItem: async (id, patch) => void (await call('PATCH', `/items/${enc(id)}`, { body: patch })),
    itemSource: (id, refresh) => call('GET', `/items/${enc(id)}/source${query({ refresh: refresh ? '1' : undefined })}`),
    requestAnalysis: (id) => call('POST', `/items/${enc(id)}/notes/request`),
    localCards: async (opts = {}) => (await call<{ cards?: LocalCardInfo[] }>('GET', `/local-cards${query({ project: opts.project || undefined, all: opts.all ? '1' : undefined })}`)).cards ?? [],
    createLocalCard: (input) => call('POST', '/local-cards', { body: input }),
    updateLocalCard: async (id, patch) => (await call<{ linkedTo?: string } | null>('PATCH', `/local-cards/${enc(id)}`, { body: patch })) ?? {},
    mergeRequests: () => call('GET', '/merge-requests'),
    mrComments: (id, refresh) => call('GET', `/merge-requests/${enc(id)}/comments${query({ refresh: refresh ? '1' : undefined })}`),
    mrComment: (id, body) => call('POST', `/merge-requests/${enc(id)}/comments`, { body: { body } }),
    mrEdit: (id, patch) => call('PATCH', `/merge-requests/${enc(id)}`, { body: patch }),
    mrMergeCheck: (id) => call('GET', `/merge-requests/${enc(id)}/merge-check`),
    mrMerge: (id, sha) => call('POST', `/merge-requests/${enc(id)}/merge`, { body: { sha, confirm: true } }),
    syncStatus: () => call('GET', '/sync/status'),
    sync: (sources) => call('POST', '/sync', { body: sources?.length ? { sources } : {}, accept: isSyncResult }),
    settings: () => call('GET', '/settings'),
    saveSettings: (update) => call('PUT', '/settings', { body: update }),
    scanRepos: () => call('POST', '/repos/scan'),
    storage: () => call('GET', '/storage'),
    storageCleanup: (body) => call('POST', '/storage/cleanup', { body }),
    storageVacuum: () => call('POST', '/storage/vacuum'),
    plugins: async () => (await call<{ plugins?: BoardPluginInfo[] }>('GET', '/plugins')).plugins ?? [],
    plugin: (id, method, path, body) => call(method.toUpperCase(), `/p/${enc(id)}${path.startsWith('/') ? path : `/${path}`}`, body === undefined ? {} : { body }),
  };
}

/** Endereço do módulo do plugin para o navegador (o `rev` troca quando os arquivos dele mudam). */
export function pluginClientUrl(id: string, rev: string): string {
  return `${BOARD_API}/plugins/${enc(id)}/client.js?v=${enc(rev)}`;
}
