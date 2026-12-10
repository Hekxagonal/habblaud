import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardSummary, MergeRequestsResponse, MrCommentsResponse, SyncSourceId } from '../../../shared/board';
import { mockMergeRequests } from './mock';
import { mockMrComments } from './mrs-mock';
import { MRS_REFRESH_DEBOUNCE_MS, MrsStore, type MrsBoard } from './mrs-store';

const NOW = Date.UTC(2026, 11, 2, 15, 0, 0);

function summary(rev: number): BoardSummary {
  return { rev, syncing: false, syncingSources: [], lastSyncAt: null, counts: { todo: 0, doing: 0, review: 0, validation: 0, done: 0 }, rooms: {}, lobby: [], pluginsRev: 'a' };
}

/** Um BoardStore de mentira: o teste muda o `rev`, o que está sincronizando e o que o servidor responde. */
function fakeBoard() {
  const calls = { list: 0, comments: [] as { id: string; refresh: boolean }[] };
  const state = {
    data: mockMergeRequests(NOW) as MergeRequestsResponse,
    listError: null as string | null,
    commentsError: null as string | null,
    /** Segura a próxima resposta dos comentários até o teste soltar. */
    hold: null as Promise<void> | null,
  };
  const board: MrsBoard & { summary: BoardSummary | null; syncingSources: SyncSourceId[] } = {
    summary: summary(1),
    syncingSources: [],
    api: {
      async mergeRequests() {
        calls.list++;
        if (state.listError) throw new Error(state.listError);
        return state.data;
      },
      async mrComments(id: string, refresh?: boolean): Promise<MrCommentsResponse> {
        calls.comments.push({ id, refresh: !!refresh });
        if (state.hold) await state.hold;
        if (state.commentsError) throw new Error(state.commentsError);
        const mr = state.data.mergeRequests.find((m) => m.id === id);
        if (!mr) throw new Error('MR não encontrado');
        return mockMrComments(mr, NOW, !!refresh);
      },
    },
  };
  return { board, calls, state };
}

/** Deixa as promessas pendentes terminarem (sem mexer no relógio). */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe('MrsStore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('não lê nada até a tela perguntar; a primeira pergunta lê a lista', async () => {
    const { board, calls } = fakeBoard();
    const changed = vi.fn();
    const store = new MrsStore(board, changed);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls.list).toBe(0);
    expect(store.data).toBeNull();

    store.track();
    expect(store.loading).toBe(true);
    await settle();
    expect(calls.list).toBe(1);
    expect(store.loading).toBe(false);
    expect(store.data?.mergeRequests.length).toBeGreaterThan(4);
    expect(store.mr('azure:acme:117')?.ref).toBe('PR#117');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('sem mudança no resumo não relê, por mais que a tela pergunte (nada de laço)', async () => {
    const { board, calls } = fakeBoard();
    const store = new MrsStore(board);
    store.track();
    await settle();
    for (let i = 0; i < 50; i++) store.track();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls.list).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rev novo: relê uma vez, depois da espera, mesmo com vários revs seguidos', async () => {
    const { board, calls } = fakeBoard();
    const store = new MrsStore(board);
    store.track();
    await settle();

    board.summary = summary(2);
    store.track();
    await vi.advanceTimersByTimeAsync(MRS_REFRESH_DEBOUNCE_MS - 50);
    board.summary = summary(3);
    store.track();
    await vi.advanceTimersByTimeAsync(MRS_REFRESH_DEBOUNCE_MS - 50);
    expect(calls.list).toBe(1);
    await vi.advanceTimersByTimeAsync(60);
    expect(calls.list).toBe(2);
    store.track();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls.list).toBe(2);
  });

  it('o sync dos MRs começar e terminar também relê', async () => {
    const { board, calls } = fakeBoard();
    const store = new MrsStore(board);
    store.track();
    await settle();
    expect(store.syncing).toBe(false);

    board.syncingSources = ['mrs'];
    expect(store.syncing).toBe(true);
    store.track();
    await vi.advanceTimersByTimeAsync(MRS_REFRESH_DEBOUNCE_MS);
    expect(calls.list).toBe(2);

    // Outra fonte sincronizando não é assunto da aba.
    board.syncingSources = ['mrs', 'azure'];
    store.track();
    await vi.advanceTimersByTimeAsync(MRS_REFRESH_DEBOUNCE_MS);
    expect(calls.list).toBe(2);

    board.syncingSources = [];
    store.track();
    await vi.advanceTimersByTimeAsync(MRS_REFRESH_DEBOUNCE_MS);
    expect(calls.list).toBe(3);
  });

  it('erro na releitura guarda a última cópia; a próxima que dá certo limpa o erro', async () => {
    const { board, calls, state } = fakeBoard();
    const store = new MrsStore(board);
    store.track();
    await settle();
    const before = store.data;

    state.listError = 'HTTP 500';
    await store.refresh();
    expect(store.error).toBe('HTTP 500');
    expect(store.data).toBe(before);

    state.listError = null;
    await store.refresh();
    expect(store.error).toBeNull();
    expect(calls.list).toBe(3);
  });

  it('erro na primeira leitura: sem dados, com o erro, e sem ficar em "carregando"', async () => {
    const { board, state } = fakeBoard();
    state.listError = 'sem rede';
    const store = new MrsStore(board);
    store.track();
    await settle();
    expect(store.data).toBeNull();
    expect(store.loading).toBe(false);
    expect(store.error).toBe('sem rede');
  });

  it('leituras simultâneas viram uma, e mais uma depois', async () => {
    const { board, calls } = fakeBoard();
    const store = new MrsStore(board);
    const a = store.refresh();
    const b = store.refresh();
    const c = store.refresh();
    await Promise.all([a, b, c]);
    expect(calls.list).toBe(2);
  });

  it('comentários: lê ao abrir, não repete, relê quando o MR muda e limpa ao fechar', async () => {
    const { board, calls, state } = fakeBoard();
    const store = new MrsStore(board);
    store.track();
    await settle();
    const id = 'azure:acme:117';

    store.watchComments(id);
    expect(store.comments).toMatchObject({ id, loading: true, data: null });
    await settle();
    expect(store.comments).toMatchObject({ id, loading: false, refreshing: false, error: null });
    expect(store.comments?.data?.cached).toBe(true);
    expect(calls.comments).toEqual([{ id, refresh: false }]);

    store.watchComments(id);
    store.watchComments(id);
    await settle();
    expect(calls.comments).toHaveLength(1);

    // O MR mudou na fonte (updatedAt novo na lista): relê da cópia do servidor, sem apagar o que está na tela.
    state.data = { ...state.data, mergeRequests: state.data.mergeRequests.map((m) => (m.id === id ? { ...m, updatedAt: new Date(NOW).toISOString() } : m)) };
    await store.refresh();
    store.watchComments(id);
    expect(store.comments).toMatchObject({ loading: false });
    expect(store.comments?.data).not.toBeNull();
    await settle();
    expect(calls.comments).toEqual([
      { id, refresh: false },
      { id, refresh: false },
    ]);

    store.watchComments(null);
    expect(store.comments).toBeNull();
  });

  it('"Atualizar" lê na fonte; se falhar, fica a última cópia com o erro', async () => {
    const { board, calls, state } = fakeBoard();
    const store = new MrsStore(board);
    store.track();
    await settle();
    const id = 'azure:acme:117';
    store.watchComments(id);
    await settle();
    const first = store.comments?.data;

    const fresh = await store.refreshComments(id);
    expect(calls.comments.at(-1)).toEqual({ id, refresh: true });
    expect(fresh.cached).toBe(false);
    expect(store.comments?.data).toBe(fresh);
    expect(fresh.comments.length).toBe((first?.comments.length ?? 0) + 1);

    state.commentsError = 'az: tempo esgotado';
    await expect(store.refreshComments(id)).rejects.toThrow('az: tempo esgotado');
    expect(store.comments).toMatchObject({ refreshing: false, error: 'az: tempo esgotado' });
    expect(store.comments?.data).toBe(fresh);
  });

  it('a resposta de um MR que já saiu da tela é descartada', async () => {
    const { board, state } = fakeBoard();
    const store = new MrsStore(board);
    store.track();
    await settle();
    let release = (): void => undefined;
    state.hold = new Promise<void>((resolve) => (release = resolve));

    store.watchComments('azure:acme:117');
    store.watchComments(null);
    state.hold = null;
    store.watchComments('azure:acme:119');
    release();
    await settle();
    expect(store.comments?.id).toBe('azure:acme:119');
    expect(store.comments?.data?.mr.ref).toBe('PR#119');
  });

  it('um listener que quebra não derruba a leitura', async () => {
    const { board } = fakeBoard();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = new MrsStore(board, () => {
      throw new Error('tela quebrou');
    });
    store.track();
    await settle();
    expect(store.data).not.toBeNull();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
  it('applyWrite: o MR relido entra na lista na hora e os comentários abertos são lidos de novo', async () => {
    const { board, calls } = fakeBoard();
    const changed = vi.fn();
    const store = new MrsStore(board, changed);
    store.track();
    await settle();
    store.watchComments('github:acme:9001');
    await settle();
    expect(calls.comments).toEqual([{ id: 'github:acme:9001', refresh: false }]);
    changed.mockClear();

    const mr = { ...store.mr('github:acme:9001')!, title: 'Frete certo', updatedAt: '2026-12-02T15:00:00.000Z', writable: true };
    store.applyWrite({ mr, url: null });
    expect(store.mr('github:acme:9001')).toMatchObject({ title: 'Frete certo', writable: true });
    expect(changed).toHaveBeenCalled();
    await settle();
    expect(calls.comments).toHaveLength(2);
    // Sem lista nova do servidor: nenhuma releitura a mais.
    expect(calls.list).toBe(1);
  });
});
