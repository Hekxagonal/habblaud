// Fork (Board): os dados da aba de merge requests na página. Guarda o `MergeRequestsResponse` e relê quando o resumo
// do quadro diz que algo mudou: o `rev` do snapshot subiu (um sync gravou, um plugin avisou) ou o sync dos MRs começou
// ou terminou. Não há laço de espera: quem pergunta é a tela, a cada redesenho (`track()`), e só enquanto está aberta.
//
// Guarda também os comentários do MR aberto nos detalhes (GET /merge-requests/:id/comments), relidos da cópia do
// servidor quando o MR muda e, pelo botão "Atualizar", direto da fonte (?refresh=1).
import type { BoardSummary, MergeRequestsResponse, MergeRequestView, MrCommentsResponse, MrWriteResponse, SyncSourceId } from '../../../shared/board';
import type { BoardApi } from './api';

/** O que o MrsStore usa do BoardStore (os testes passam um de mentira). */
export interface MrsBoard {
  readonly api: Pick<BoardApi, 'mergeRequests' | 'mrComments'>;
  readonly summary: BoardSummary | null;
  readonly syncingSources: readonly SyncSourceId[];
}

/** Espera antes de reler depois que o `rev` sobe (um sync mexe no banco várias vezes seguidas). */
export const MRS_REFRESH_DEBOUNCE_MS = 300;

export interface MrCommentsState {
  /** O MR destes comentários. */
  id: string;
  data: MrCommentsResponse | null;
  /** A primeira leitura ainda não voltou. */
  loading: boolean;
  /** O "Atualizar" (leitura na fonte) está em andamento. */
  refreshing: boolean;
  error: string | null;
  /** O `updatedAt` do MR quando os comentários foram pedidos. */
  forUpdatedAt: string | null;
}

const message = (err: unknown): string => (err instanceof Error && err.message ? err.message : String(err));

export class MrsStore {
  /** A lista; null até a primeira leitura. */
  data: MergeRequestsResponse | null = null;
  /** A primeira leitura ainda não voltou. */
  loading = false;
  /** Erro da última leitura (com `data`, a tela mostra a última cópia e avisa). */
  error: string | null = null;
  /** Os comentários do MR aberto nos detalhes. */
  comments: MrCommentsState | null = null;
  /** Sobe a cada mudança (a tela compara para saber se redesenha). */
  version = 0;

  private started = false;
  private lastSig = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private fetching: Promise<void> | null = null;
  private again = false;
  private index = new Map<string, MergeRequestView>();

  constructor(
    private readonly board: MrsBoard,
    /** Chamado a cada mudança (a tela pede um redesenho). */
    private readonly onChange: () => void = () => undefined,
    private readonly debounceMs = MRS_REFRESH_DEBOUNCE_MS,
  ) {}

  /** O sync dos MRs está rodando (visto pelo resumo do quadro, ou pela própria lista). */
  get syncing(): boolean {
    return this.board.syncingSources.includes('mrs') || !!this.data?.running;
  }

  mr(id: string): MergeRequestView | undefined {
    return this.index.get(id);
  }

  /**
   * Chamado pela tela a cada redesenho: a primeira vez lê a lista; depois, relê quando o resumo do quadro mudou
   * (`rev` novo, ou o sync dos MRs começou/terminou). Barato quando nada mudou.
   */
  track(): void {
    const sig = this.signature();
    if (!this.started) {
      this.started = true;
      this.lastSig = sig;
      this.loading = true;
      void this.refresh();
      return;
    }
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh();
    }, this.debounceMs);
  }

  /** Relê a lista agora. Chamadas simultâneas viram uma (e mais uma depois, se pedirem no meio). */
  refresh(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.started = true;
    if (this.fetching) {
      this.again = true;
      return this.fetching;
    }
    this.fetching = (async () => {
      try {
        do {
          this.again = false;
          try {
            this.setData(await this.board.api.mergeRequests());
            this.error = null;
          } catch (err) {
            this.error = message(err);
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

  /**
   * Os comentários do MR aberto nos detalhes: lê na primeira vez e de novo (da cópia do servidor) quando o MR mudou.
   * `null` fecha (os detalhes saíram da tela).
   */
  watchComments(id: string | null): void {
    if (!id) {
      if (this.comments) {
        this.comments = null;
        this.emit();
      }
      return;
    }
    const updatedAt = this.index.get(id)?.updatedAt ?? null;
    const cur = this.comments;
    if (cur && cur.id === id && (cur.loading || cur.refreshing || cur.forUpdatedAt === updatedAt || updatedAt === null)) return;
    void this.loadComments(id, false);
  }

  /** O botão "Atualizar": lê os comentários na fonte agora. Devolve o que veio (ou lança). */
  async refreshComments(id: string): Promise<MrCommentsResponse> {
    const data = await this.loadComments(id, true);
    if (!data) throw new Error(this.comments?.id === id && this.comments.error ? this.comments.error : 'cancelado');
    return data;
  }

  /**
   * Depois de uma escrita (comentar, editar, mergear): o MR que o servidor releu entra na lista na hora e os
   * comentários dele, se estão abertos, são lidos de novo.
   */
  applyWrite(res: MrWriteResponse): void {
    const { mr } = res;
    if (this.data) this.setData({ ...this.data, mergeRequests: this.data.mergeRequests.map((m) => (m.id === mr.id ? { ...m, ...mr } : m)) });
    this.emit();
    if (this.comments?.id === mr.id) void this.loadComments(mr.id, false);
  }

  private async loadComments(id: string, fromSource: boolean): Promise<MrCommentsResponse | null> {
    const previous = this.comments?.id === id ? this.comments : null;
    const state: MrCommentsState = {
      id,
      data: previous?.data ?? null,
      loading: !previous?.data,
      refreshing: fromSource,
      error: null,
      forUpdatedAt: this.index.get(id)?.updatedAt ?? null,
    };
    this.comments = state;
    this.emit();
    let result: MrCommentsResponse | null = null;
    try {
      result = await this.board.api.mrComments(id, fromSource);
      state.data = result;
    } catch (err) {
      state.error = message(err);
    }
    state.loading = false;
    state.refreshing = false;
    // Trocaram de MR (ou fecharam) no meio: a resposta não é mais de ninguém.
    if (this.comments !== state) return null;
    this.emit();
    return result;
  }

  private setData(data: MergeRequestsResponse): void {
    this.data = data;
    this.index = new Map(data.mergeRequests.map((m) => [m.id, m]));
  }

  private signature(): string {
    const s = this.board.summary;
    return `${s ? s.rev : ''}|${this.board.syncingSources.includes('mrs') ? 1 : 0}`;
  }

  private emit(): void {
    this.version++;
    try {
      this.onChange();
    } catch (err) {
      console.error('[board] listener dos MRs falhou', err);
    }
  }
}
