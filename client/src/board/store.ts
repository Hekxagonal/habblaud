// Fork (Board): o estado do quadro na página. Guarda o `BoardResponse`, o estado do sync e a lista de plugins, e relê
// cada um quando o resumo do snapshot (`OfficeSnapshot.board`) diz que mudou: os cards quando o `rev` sobe, o sync
// quando `syncing`/`syncingSources` mudam, os plugins quando o `pluginsRev` muda. Sem `board` no snapshot
// (HABBLAUD_BOARD=0), `available` fica falso e nada do quadro aparece.
//
// No modo demonstração (?mock=1) os dados vêm de board/mock.ts e as mudanças ficam na memória: nenhuma rota é chamada.
// A tela só começa a buscar depois do primeiro `activate()` (quando o quadro é aberto): quem nunca abre não paga nada.
import type { OfficeSnapshot } from '../../../shared/types';
import type { BoardCard, BoardPluginInfo, BoardResponse, BoardSummary, ItemLocalUpdate, SyncResult, SyncSourceId, SyncStatusResponse } from '../../../shared/board';
import { httpApi, type BoardApi, type LocalCardUpdate, type NewLocalCard } from './api';
import { MockApi } from './mock';

/** O que o BoardStore usa do OfficeStore (client/src/net/store.ts); os testes passam um de mentira. */
export interface OfficeSource {
  readonly mock: boolean;
  readonly snapshot: OfficeSnapshot | null;
  /** O último snapshot ao vivo (no timelapse, `snapshot` é o reconstruído). */
  readonly liveSnapshot?: OfficeSnapshot | null;
  on(event: 'snapshot', cb: (snap: OfficeSnapshot) => void): () => void;
}

/** Espera antes de reler os cards depois que o `rev` sobe (um sync mexe no banco várias vezes seguidas). */
export const REFRESH_DEBOUNCE_MS = 250;
/** Com um sync rodando, o estado dele é relido neste intervalo (o snapshot só avisa o começo e o fim). */
export const SYNC_POLL_MS = 2_000;

/**
 * Aplica no card o que o PATCH vai gravar, para a tela responder na hora. `null` = o card some (ocultado). A pasta do
 * código fica de fora: o caminho no disco e a pasta automática só o servidor sabe (a releitura vem logo depois).
 */
export function applyLocalUpdate(card: BoardCard, patch: ItemLocalUpdate): BoardCard | null {
  if (patch.hidden) return null;
  const next: BoardCard = { ...card, local: { ...card.local } };
  if (patch.manualStatus !== undefined) next.local.manual = patch.manualStatus;
  if (patch.pinned !== undefined) next.pinned = patch.pinned;
  if (patch.note !== undefined) next.note = patch.note;
  return next;
}

export class BoardStore {
  readonly mock: boolean;
  /** As rotas do quadro (ou o servidor de mentira, no ?mock=1). */
  readonly api: BoardApi;
  /** Os cards; null até a primeira leitura. */
  board: BoardResponse | null = null;
  syncStatus: SyncStatusResponse | null = null;
  plugins: BoardPluginInfo[] = [];
  /** A lista de plugins já foi lida ao menos uma vez (antes disso `plugins` vazio não quer dizer "nenhum"). */
  pluginsLoaded = false;
  /** A primeira leitura dos cards ainda não voltou. */
  loading = false;
  /** Erro da última leitura dos cards (a tela mostra e oferece tentar de novo). */
  error: string | null = null;
  /** Sobe a cada mudança de qualquer dado daqui (as telas comparam para saber se redesenham). */
  version = 0;

  private listeners = new Set<() => void>();
  private active = false;
  private lastRev: number | null = null;
  private lastSyncSig = '';
  private lastPluginsRev: string | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private fetching: Promise<void> | null = null;
  private again = false;
  /** Syncs pedidos por esta página que ainda não voltaram. */
  private pendingSyncs = 0;
  private index = new Map<string, BoardCard>();

  constructor(
    private readonly office: OfficeSource,
    api?: BoardApi,
  ) {
    this.mock = office.mock;
    this.api = api ?? (this.mock ? new MockApi(undefined, () => this.onMockChange()) : httpApi());
    office.on('snapshot', () => this.onSnapshot());
  }

  /** O resumo do quadro no snapshot (no ?mock=1, o do servidor de mentira). null = quadro desligado. */
  get summary(): BoardSummary | null {
    if (this.api instanceof MockApi) return this.api.summary();
    return (this.office.liveSnapshot ?? this.office.snapshot)?.board ?? null;
  }

  /** O quadro existe neste servidor (o snapshot tem `board`). Falso = nada do quadro aparece. */
  get available(): boolean {
    return this.mock || this.summary !== null;
  }

  /** Há um sync rodando (pedido aqui, ou em andamento no servidor). */
  get syncing(): boolean {
    return this.pendingSyncs > 0 || !!this.summary?.syncing || !!this.syncStatus?.running;
  }

  /** As fontes sincronizando agora. */
  get syncingSources(): readonly SyncSourceId[] {
    const fromStatus = this.syncStatus?.sources.filter((s) => s.running).map((s) => s.id) ?? [];
    return [...new Set([...(this.summary?.syncingSources ?? []), ...fromStatus])];
  }

  card(id: string): BoardCard | undefined {
    return this.index.get(id);
  }

  /** Avisa a cada mudança dos dados. Devolve como cancelar. */
  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  }

  /** Liga as leituras (a tela chama ao abrir). Antes disso o store só acompanha o resumo. */
  activate(): void {
    if (this.active) return;
    this.active = true;
    if (!this.available) return;
    this.loading = true;
    this.emit();
    const s = this.summary;
    this.lastRev = s?.rev ?? null;
    this.lastSyncSig = syncSignature(s);
    this.lastPluginsRev = s?.pluginsRev ?? null;
    void this.refresh();
    void this.refreshSync();
    void this.refreshPlugins();
  }

  /** Relê os cards agora. Chamadas simultâneas viram uma (e mais uma depois, se pedirem no meio). */
  refresh(): Promise<void> {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    if (this.fetching) {
      this.again = true;
      return this.fetching;
    }
    this.fetching = (async () => {
      try {
        do {
          this.again = false;
          try {
            this.setBoard(await this.api.items());
            this.error = null;
          } catch (err) {
            this.error = (err as Error).message || String(err);
          }
          this.loading = false;
          this.emit();
        } while (this.again);
      } finally {
        this.fetching = null;
      }
    })();
    return this.fetching;
  }

  async refreshSync(): Promise<void> {
    try {
      this.syncStatus = await this.api.syncStatus();
    } catch {
      // Fica o estado anterior: o botão de sincronizar continua funcionando.
    }
    this.emit();
    this.schedulePoll();
  }

  async refreshPlugins(): Promise<void> {
    try {
      this.plugins = await this.api.plugins();
    } catch {
      this.plugins = [];
    }
    this.pluginsLoaded = true;
    this.emit();
  }

  /** Muda o dado local de um card (PATCH). A tela muda na hora; se o servidor recusar, volta ao que ele tem e lança. */
  async updateLocal(id: string, patch: ItemLocalUpdate): Promise<void> {
    const before = this.board;
    const card = this.index.get(id);
    if (before && card) {
      const next = applyLocalUpdate(card, patch);
      this.setBoard({ ...before, cards: before.cards.flatMap((c) => (c.id === id ? (next ? [next] : []) : [c])) });
      this.emit();
    }
    try {
      await this.api.patchItem(id, patch);
    } catch (err) {
      if (before && this.board) {
        this.setBoard(before);
        this.emit();
      }
      void this.refresh();
      throw err;
    }
    // O `rev` do snapshot traz a releitura; no meio-tempo fica o que foi aplicado aqui. A pasta não tem prévia.
    if (patch.repoFolder !== undefined) await this.refresh();
    else this.scheduleRefresh();
  }

  /** Muda um card local (título, coluna) ou o liga a um card de verdade; relê os cards em seguida. */
  async updateLocalCard(id: string, patch: LocalCardUpdate): Promise<{ linkedTo?: string }> {
    try {
      return await this.api.updateLocalCard(id, patch);
    } finally {
      await this.refresh();
    }
  }

  async createLocalCard(input: NewLocalCard): Promise<{ id: string; ref: string }> {
    const created = await this.api.createLocalCard(input);
    await this.refresh();
    return created;
  }

  /** Sincroniza agora (tudo, ou só as fontes pedidas) e espera terminar. */
  async sync(sources?: SyncSourceId[]): Promise<SyncResult> {
    this.pendingSyncs++;
    this.emit();
    this.schedulePoll();
    try {
      return await this.api.sync(sources);
    } finally {
      this.pendingSyncs--;
      void this.refreshSync();
      void this.refresh();
    }
  }

  // ---------------------------------------------------------------- internos

  private setBoard(board: BoardResponse): void {
    this.board = board;
    this.index = new Map(board.cards.map((c) => [c.id, c]));
  }

  private emit(): void {
    this.version++;
    for (const cb of [...this.listeners]) {
      try {
        cb();
      } catch (err) {
        console.error('[board] listener do quadro falhou', err);
      }
    }
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refresh();
    }, REFRESH_DEBOUNCE_MS);
  }

  private schedulePoll(): void {
    if (this.pollTimer || !this.active || !this.syncing) return;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      if (this.syncing) void this.refreshSync();
    }, SYNC_POLL_MS);
  }

  private onSnapshot(): void {
    const s = this.summary;
    if (!this.active) {
      // Fechado: só avisa quando o quadro aparece, some ou começa/termina um sync (o botão da barra do topo).
      const sig = `${s ? 1 : 0}|${syncSignature(s)}`;
      if (sig !== this.lastSyncSig) {
        this.lastSyncSig = sig;
        this.emit();
      }
      return;
    }
    if (!s) {
      if (this.lastRev !== null) {
        this.lastRev = null;
        this.emit();
      }
      return;
    }
    if (this.lastRev === null) {
      // O quadro apareceu depois (servidor reiniciado com ele ligado): primeira leitura.
      this.lastRev = s.rev;
      this.lastSyncSig = syncSignature(s);
      this.lastPluginsRev = s.pluginsRev;
      this.loading = this.board === null;
      void this.refresh();
      void this.refreshSync();
      void this.refreshPlugins();
      return;
    }
    if (s.rev !== this.lastRev) {
      this.lastRev = s.rev;
      this.scheduleRefresh();
    }
    const sig = syncSignature(s);
    if (sig !== this.lastSyncSig) {
      this.lastSyncSig = sig;
      void this.refreshSync();
    }
    if (s.pluginsRev !== this.lastPluginsRev) {
      this.lastPluginsRev = s.pluginsRev;
      void this.refreshPlugins();
    }
  }

  /** O servidor de mentira mudou: faz o papel do `rev` do snapshot. */
  private onMockChange(): void {
    if (!this.active) return this.emit();
    this.scheduleRefresh();
    void this.refreshSync();
  }
}

function syncSignature(s: BoardSummary | null): string {
  return s ? `${s.syncing ? 1 : 0}|${[...s.syncingSources].sort().join(',')}` : '';
}
