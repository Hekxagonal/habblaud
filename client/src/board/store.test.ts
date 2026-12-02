import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfficeSnapshot } from '../../../shared/types';
import type { BoardSummary } from '../../../shared/board';
import type { BoardApi } from './api';
import { MockApi, mockBoard } from './mock';
import { BoardStore, REFRESH_DEBOUNCE_MS, SYNC_POLL_MS, applyLocalUpdate, type OfficeSource } from './store';

const NOW = Date.UTC(2026, 11, 2, 15, 0, 0);

function summary(over: Partial<BoardSummary> = {}): BoardSummary {
  return { rev: 1, syncing: false, syncingSources: [], lastSyncAt: null, counts: { todo: 0, doing: 0, review: 0, validation: 0, done: 0 }, rooms: {}, lobby: [], pluginsRev: 'a', ...over };
}

/** Um OfficeStore de mentira: guarda o snapshot e deixa o teste empurrar outro. */
function fakeOffice(board?: BoardSummary, mock = false): OfficeSource & { push(board?: BoardSummary): void } {
  const listeners = new Set<(snap: OfficeSnapshot) => void>();
  const snap = (b?: BoardSummary): OfficeSnapshot => ({ ...(b ? { board: b } : {}) }) as OfficeSnapshot;
  const office = {
    mock,
    snapshot: snap(board) as OfficeSnapshot | null,
    on(_event: 'snapshot', cb: (s: OfficeSnapshot) => void) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    push(b?: BoardSummary) {
      office.snapshot = snap(b);
      for (const cb of listeners) cb(office.snapshot);
    },
  };
  return office;
}

/** O servidor de mentira com as chamadas contadas. */
function countingApi(): { api: MockApi; calls: Record<string, number> } {
  const api = new MockApi(() => NOW, () => undefined, 5);
  const calls: Record<string, number> = {};
  for (const name of ['items', 'syncStatus', 'plugins', 'patchItem', 'sync', 'createLocalCard'] as const) {
    const original = (api[name] as (...args: unknown[]) => Promise<unknown>).bind(api);
    (api as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
      calls[name] = (calls[name] ?? 0) + 1;
      return original(...args);
    };
  }
  return { api, calls };
}

/** Uma API que não é o MockApi: o resumo vem do snapshot. */
function plainApi(): { api: BoardApi; calls: Record<string, number> } {
  const { api: mock, calls } = countingApi();
  const api = Object.create(null) as Record<string, unknown>;
  for (const name of ['items', 'item', 'patchItem', 'syncStatus', 'sync', 'plugins', 'createLocalCard'] as const) api[name] = (...args: unknown[]) => (mock[name] as (...a: unknown[]) => unknown)(...args);
  return { api: api as unknown as BoardApi, calls };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('applyLocalUpdate', () => {
  const card = mockBoard(NOW).cards[0];

  it('muda só o que veio e não mexe no card original', () => {
    const next = applyLocalUpdate(card, { manualStatus: 'Foco', pinned: true });
    expect(next).toMatchObject({ pinned: true, local: { manual: 'Foco' } });
    expect(next).not.toBe(card);
    expect(card.local.manual).not.toBe('Foco');
    expect(applyLocalUpdate(card, { note: 'oi' })?.note).toBe('oi');
    expect(applyLocalUpdate(card, { manualStatus: null })?.local.manual).toBeNull();
  });

  it('ocultar tira o card; a pasta espera o servidor', () => {
    expect(applyLocalUpdate(card, { hidden: true })).toBeNull();
    expect(applyLocalUpdate(card, { repoFolder: 'outra/pasta' })?.repoFolder).toBe(card.repoFolder);
  });
});

describe('BoardStore', () => {
  it('sem `board` no snapshot o quadro não existe e nada é buscado', async () => {
    const { api, calls } = plainApi();
    const store = new BoardStore(fakeOffice(undefined), api);
    expect(store.available).toBe(false);
    expect(store.summary).toBeNull();
    store.activate();
    await flush();
    expect(calls).toEqual({});
    expect(store.board).toBeNull();
  });

  it('só busca depois do activate; aí lê os cards, o sync e os plugins', async () => {
    const office = fakeOffice(summary());
    const { api, calls } = countingApi();
    const store = new BoardStore(office, api);
    // O resumo do mock substitui o do snapshot quando a API é a de mentira; aqui o que importa são as chamadas.
    expect(store.available).toBe(true);
    await flush();
    expect(calls).toEqual({});
    store.activate();
    expect(store.loading).toBe(true);
    await flush();
    expect(calls).toMatchObject({ items: 1, syncStatus: 1, plugins: 1 });
    expect(store.loading).toBe(false);
    expect(store.board?.cards.length).toBeGreaterThan(0);
    expect(store.pluginsLoaded).toBe(true);
    expect(store.card(store.board!.cards[0].id)).toBe(store.board!.cards[0]);
    store.activate();
    await flush();
    expect(calls.items).toBe(1);
  });

  it('avisa a cada mudança e `version` sobe', async () => {
    const { api } = countingApi();
    const store = new BoardStore(fakeOffice(summary()), api);
    let changes = 0;
    const off = store.onChange(() => changes++);
    const before = store.version;
    store.activate();
    await flush();
    expect(changes).toBeGreaterThan(0);
    expect(store.version).toBeGreaterThan(before);
    off();
    const seen = changes;
    await store.refresh();
    expect(changes).toBe(seen);
  });

  it('updateLocal muda a tela na hora e grava no servidor', async () => {
    const { api, calls } = countingApi();
    const store = new BoardStore(fakeOffice(summary()), api);
    store.activate();
    await flush();
    const id = store.board!.cards.find((c) => !c.pinned)!.id;
    const pending = store.updateLocal(id, { pinned: true });
    expect(store.card(id)?.pinned).toBe(true);
    await pending;
    expect(calls.patchItem).toBe(1);
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS + 10);
    expect(store.card(id)?.pinned).toBe(true);
  });

  it('se o servidor recusar, a tela volta e o erro sobe', async () => {
    const { api } = countingApi();
    const store = new BoardStore(fakeOffice(summary()), api);
    store.activate();
    await flush();
    const id = store.board!.cards.find((c) => !c.pinned)!.id;
    api.patchItem = () => Promise.reject(new Error('não pode'));
    await expect(store.updateLocal(id, { pinned: true })).rejects.toThrow('não pode');
    expect(store.card(id)?.pinned).toBe(false);
  });

  it('ocultar tira o card da lista', async () => {
    const { api } = countingApi();
    const store = new BoardStore(fakeOffice(summary()), api);
    store.activate();
    await flush();
    const id = store.board!.cards[0].id;
    await store.updateLocal(id, { hidden: true });
    expect(store.card(id)).toBeUndefined();
  });

  it('criar um card local relê o quadro', async () => {
    const { api, calls } = countingApi();
    const store = new BoardStore(fakeOffice(summary()), api);
    store.activate();
    await flush();
    const created = await store.createLocalCard({ title: 'Estudar o relatório' });
    expect(created.ref).toMatch(/^L-/);
    expect(calls.items).toBe(2);
    expect(store.card(created.id)?.title).toBe('Estudar o relatório');
  });

  it('sync: fica "sincronizando" até voltar e relê tudo depois', async () => {
    const { api, calls } = countingApi();
    const store = new BoardStore(fakeOffice(summary()), api);
    store.activate();
    await flush();
    const running = store.sync(['azure']);
    expect(store.syncing).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    const result = await running;
    expect(result.results.map((r) => r.id)).toEqual(['azure']);
    await flush();
    expect(store.syncing).toBe(false);
    expect(calls.sync).toBe(1);
    expect(calls.items).toBeGreaterThanOrEqual(2);
    expect(calls.syncStatus).toBeGreaterThanOrEqual(2);
    await vi.advanceTimersByTimeAsync(SYNC_POLL_MS + 10);
  });
});

describe('BoardStore com o resumo do snapshot (API de verdade trocada por uma de mentira)', () => {
  it('relê os cards quando o `rev` sobe (com espera) e os plugins quando o `pluginsRev` muda', async () => {
    const office = fakeOffice(summary({ rev: 1 }));
    const { api, calls } = plainApi();
    const store = new BoardStore(office, api);
    expect(store.summary?.rev).toBe(1);
    store.activate();
    await flush();
    expect(calls).toMatchObject({ items: 1, plugins: 1 });

    office.push(summary({ rev: 1 }));
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS + 10);
    expect(calls.items).toBe(1);

    office.push(summary({ rev: 2 }));
    office.push(summary({ rev: 3 }));
    expect(calls.items).toBe(1);
    await vi.advanceTimersByTimeAsync(REFRESH_DEBOUNCE_MS + 10);
    expect(calls.items).toBe(2);

    office.push(summary({ rev: 3, pluginsRev: 'b' }));
    await flush();
    expect(calls.plugins).toBe(2);
  });

  it('relê o estado do sync quando ele começa ou termina', async () => {
    const office = fakeOffice(summary());
    const { api, calls } = plainApi();
    const store = new BoardStore(office, api);
    store.activate();
    await flush();
    expect(calls.syncStatus).toBe(1);
    office.push(summary({ syncing: true, syncingSources: ['gitlab'] }));
    await flush();
    expect(calls.syncStatus).toBe(2);
    expect(store.syncing).toBe(true);
    expect(store.syncingSources).toEqual(['gitlab']);
    office.push(summary());
    await flush();
    expect(store.syncing).toBe(false);
  });

  it('fechado, só avisa quando o quadro aparece ou um sync começa (o botão da barra do topo)', async () => {
    const office = fakeOffice(undefined);
    const { api, calls } = plainApi();
    const store = new BoardStore(office, api);
    let changes = 0;
    store.onChange(() => changes++);
    office.push(summary());
    expect(store.available).toBe(true);
    expect(changes).toBe(1);
    office.push(summary({ rev: 9 }));
    expect(changes).toBe(1);
    office.push(summary({ rev: 9, syncing: true, syncingSources: ['azure'] }));
    expect(changes).toBe(2);
    await flush();
    expect(calls).toEqual({});
  });

  it('o quadro que aparece depois do activate é lido na hora', async () => {
    const office = fakeOffice(undefined);
    const { api, calls } = plainApi();
    const store = new BoardStore(office, api);
    store.activate();
    await flush();
    expect(calls).toEqual({});
    office.push(summary());
    await flush();
    expect(calls).toMatchObject({ items: 1, syncStatus: 1, plugins: 1 });
    expect(store.board).not.toBeNull();
  });

  it('erro ao ler os cards fica em `error` e some na leitura seguinte', async () => {
    const office = fakeOffice(summary());
    const { api } = plainApi();
    const items = api.items;
    api.items = () => Promise.reject(new Error('fora do ar'));
    const store = new BoardStore(office, api);
    store.activate();
    await flush();
    expect(store.error).toBe('fora do ar');
    expect(store.loading).toBe(false);
    api.items = items;
    await store.refresh();
    expect(store.error).toBeNull();
    expect(store.board).not.toBeNull();
  });
});

describe('modo demonstração', () => {
  it('o quadro existe mesmo sem `board` no snapshot e o resumo vem do servidor de mentira', async () => {
    const store = new BoardStore(fakeOffice(undefined, true));
    expect(store.mock).toBe(true);
    expect(store.available).toBe(true);
    expect(store.summary).not.toBeNull();
    store.activate();
    await flush();
    expect(store.board?.cards.length).toBeGreaterThan(10);
    expect(store.plugins.map((p) => p.id)).toEqual(['demo']);
  });
});
