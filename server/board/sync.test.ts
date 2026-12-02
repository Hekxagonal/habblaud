// Fork (Board): a gravação dos cards de uma fonte/origem (novo, mudou, sumiu, voltou), as linhas de sync_runs e a
// conta de quando cada fonte sincroniza de novo. Dados inventados: o host gitlab.example.com e Ana Souza.
import { describe, expect, it } from 'vitest';
import type { NormalizedItem, SourceResult } from '../../shared/board';
import { loadStatusMapper, reapplyStatusMap, saveStatusMap, seedDefaults } from './settings';
import { defaultStatusEntries } from './status';
import { dueAt, getRunStatuses, getSyncStatus, openSyncRun, RETRY_AFTER_FAILURE_MS, saveResult, syncCardSource } from './sync';
import { createTestCtx, type TestCliHandler } from './test-ctx';

const HOST = 'gitlab.example.com';
const T1 = '2026-12-01T10:00:00.000Z';
const T2 = '2026-12-01T15:00:00.000Z';
const T3 = '2026-12-01T20:00:00.000Z';

function item(n: number, over: Partial<NormalizedItem> = {}): NormalizedItem {
  return {
    id: `gitlab:${HOST}:${n}`,
    source: 'gitlab',
    origin: HOST,
    ref: `web#${n}`,
    title: `Issue ${n}`,
    url: `https://${HOST}/acme/loja/web/-/issues/${n}`,
    project: 'acme/loja/web',
    projectShort: 'loja/web',
    roles: ['assignee'],
    context: false,
    parentId: null,
    repoFolder: null,
    repoFolderSource: null,
    type: 'Issue',
    sourceState: 'opened',
    sourceStatus: 'todo',
    sourceStatusMapped: true,
    priority: 2,
    tags: ['backend'],
    iteration: 'Sprint 12',
    checklist: { done: 1, total: 3 },
    createdAt: '2026-11-20T09:00:00.000Z',
    updatedAt: '2026-11-30T10:00:00.000Z',
    raw: { id: n, labels: ['backend'] },
    ...over,
  };
}

const result = (items: NormalizedItem[], origin = HOST): SourceResult => ({ source: 'gitlab', origin, items });

interface Row {
  id: string;
  title: string;
  roles: string;
  tags: string;
  raw: string | null;
  context: number;
  source_status_mapped: number;
  checklist_done: number | null;
  checklist_total: number | null;
  first_seen_at: string;
  synced_at: string;
  missing_since: string | null;
  linked_repo_ids: string | null;
  links_checked_for: string | null;
}

describe('saveResult', () => {
  const rowsOf = (ctx: ReturnType<typeof createTestCtx>) => new Map(ctx.db.all<Row>('SELECT * FROM items ORDER BY id').map((r) => [r.id, r]));

  it('grava os cards novos com as colunas JSON e os booleanos', () => {
    const ctx = createTestCtx();
    expect(saveResult(ctx, result([item(1), item(2, { context: true, checklist: null, sourceStatusMapped: false, raw: undefined })]), T1)).toEqual({ inserted: 2, updated: 0, missing: 0 });

    const rows = rowsOf(ctx);
    expect(rows.get(`gitlab:${HOST}:1`)).toMatchObject({
      title: 'Issue 1',
      roles: '["assignee"]',
      tags: '["backend"]',
      raw: '{"id":1,"labels":["backend"]}',
      context: 0,
      source_status_mapped: 1,
      checklist_done: 1,
      checklist_total: 3,
      first_seen_at: T1,
      synced_at: T1,
      missing_since: null,
    });
    expect(rows.get(`gitlab:${HOST}:2`)).toMatchObject({ context: 1, source_status_mapped: 0, checklist_done: null, checklist_total: null, raw: null });
  });

  it('atualiza o que mudou, marca o que sumiu e desmarca o que voltou', () => {
    const ctx = createTestCtx();
    saveResult(ctx, result([item(1), item(2), item(3)]), T1);
    // O que não é da fonte: os links do Azure e o dado local do card.
    ctx.db.run("UPDATE items SET linked_repo_ids = '[\"repo-a\"]', links_checked_for = 'x' WHERE id = ?", `gitlab:${HOST}:1`);
    ctx.db.run("INSERT INTO item_local (item_id, pinned, note, manual_status) VALUES (?, 1, 'minha nota', 'Foco')", `gitlab:${HOST}:3`);

    // 1 mudou de título, 2 veio igual, 3 não veio.
    expect(saveResult(ctx, result([item(1, { title: 'Título novo', updatedAt: '2026-12-01T11:00:00.000Z' }), item(2)]), T2)).toEqual({ inserted: 0, updated: 1, missing: 1 });
    let rows = rowsOf(ctx);
    expect(rows.get(`gitlab:${HOST}:1`)).toMatchObject({ title: 'Título novo', first_seen_at: T1, synced_at: T2, missing_since: null, linked_repo_ids: '["repo-a"]', links_checked_for: 'x' });
    expect(rows.get(`gitlab:${HOST}:2`)).toMatchObject({ first_seen_at: T1, synced_at: T2, missing_since: null });
    expect(rows.get(`gitlab:${HOST}:3`)).toMatchObject({ synced_at: T1, missing_since: T2 });

    // Continua sumido: não conta de novo, e a data de quando sumiu não anda.
    expect(saveResult(ctx, result([item(1, { title: 'Título novo', updatedAt: '2026-12-01T11:00:00.000Z' }), item(2)]), T3)).toEqual({ inserted: 0, updated: 0, missing: 0 });
    expect(rowsOf(ctx).get(`gitlab:${HOST}:3`)!.missing_since).toBe(T2);

    // Voltou (igual a antes): conta como atualizado e perde a marca.
    expect(saveResult(ctx, result([item(1, { title: 'Título novo', updatedAt: '2026-12-01T11:00:00.000Z' }), item(2), item(3)]), T3)).toEqual({ inserted: 0, updated: 1, missing: 0 });
    rows = rowsOf(ctx);
    expect(rows.get(`gitlab:${HOST}:3`)).toMatchObject({ missing_since: null, synced_at: T3, first_seen_at: T1 });
    // O dado local do card nunca é tocado pelo sync.
    expect(ctx.db.get('SELECT pinned, note, manual_status FROM item_local WHERE item_id = ?', `gitlab:${HOST}:3`)).toMatchObject({ pinned: 1, note: 'minha nota', manual_status: 'Foco' });
  });

  it('mudança de estado ou de coluna também conta como atualizado', () => {
    const ctx = createTestCtx();
    saveResult(ctx, result([item(1), item(2)]), T1);
    expect(saveResult(ctx, result([item(1, { sourceState: 'Workflow::Doing', sourceStatus: 'doing' }), item(2, { sourceStatus: 'review' })]), T2)).toEqual({ inserted: 0, updated: 2, missing: 0 });
  });

  it('só marca como sumido dentro da mesma fonte/origem', () => {
    const ctx = createTestCtx();
    const other = item(9, { id: 'gitlab:gitlab.outro.example:9', origin: 'gitlab.outro.example' });
    const azure = item(8, { id: 'ado:8', source: 'azure', origin: 'acme' });
    saveResult(ctx, result([item(1)]), T1);
    saveResult(ctx, result([other], 'gitlab.outro.example'), T1);
    saveResult(ctx, { source: 'azure', origin: 'acme', items: [azure] }, T1);

    expect(saveResult(ctx, result([]), T2)).toEqual({ inserted: 0, updated: 0, missing: 1 });
    const missing = ctx.db.all<{ id: string }>('SELECT id FROM items WHERE missing_since IS NOT NULL').map((r) => r.id);
    expect(missing).toEqual([`gitlab:${HOST}:1`]);
  });
});

// --- syncCardSource, com o glab de mentira ---------------------------------------------------------------------------

const ME = { name: 'Ana Souza', userId: 7, username: 'ana.souza', email: 'ana.souza@acme.example' };
const CONFIG = { gitlab: [{ host: HOST, me: ME, statusLabelPrefix: 'Workflow::' }] };

function issue(id: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    iid: id,
    title: `Issue ${id}`,
    state: 'opened',
    labels: [],
    web_url: `https://${HOST}/acme/loja/web/-/issues/${id}`,
    created_at: '2026-11-20T09:00:00.000Z',
    updated_at: '2026-11-30T10:00:00.000Z',
    author: { id: 8, username: 'bruno.lima' },
    assignees: [{ id: 7, username: 'ana.souza' }],
    references: { full: `acme/loja/web#${id}` },
    ...over,
  };
}

/** Responde a consulta das issues abertas atribuídas a mim; as outras duas vêm vazias. */
const glab =
  (open: () => unknown[] | Promise<unknown[]>): TestCliHandler =>
  async (_cli, args) =>
    JSON.stringify(args[3]!.includes('assignee_id=7&state=opened') ? await open() : []);

const runs = (ctx: ReturnType<typeof createTestCtx>) =>
  ctx.db.all<{ source: string; origin: string; started_at: string; finished_at: string | null; ok: number | null; error: string | null; count: number | null; inserted: number | null; updated: number | null; missing: number | null }>(
    'SELECT source, origin, started_at, finished_at, ok, error, count, inserted, updated, missing FROM sync_runs ORDER BY id',
  );

describe('syncCardSource', () => {
  it('grava os cards com a coluna do mapa de status e deixa a rodada em sync_runs', async () => {
    let list: unknown[] = [issue(1, { labels: ['Workflow::Doing'] }), issue(2, { labels: ['Workflow::Aguardando deploy'] }), issue(3)];
    const ctx = createTestCtx({ config: CONFIG, now: new Date(T1), cli: glab(() => list) });
    seedDefaults(ctx);

    const [first] = await syncCardSource(ctx, 'gitlab');
    expect(first).toMatchObject({ source: 'gitlab', origin: HOST, ok: true, error: null, count: 3, inserted: 3, updated: 0, missing: 0 });
    const status = () => Object.fromEntries(ctx.db.all<{ id: string; source_state: string; source_status: string; source_status_mapped: number }>('SELECT id, source_state, source_status, source_status_mapped FROM items').map((r) => [r.id.split(':').pop(), `${r.source_status}${r.source_status_mapped ? '' : '?'}`]));
    // O estado sem mapeamento cai em "todo", marcado como não mapeado.
    expect(status()).toEqual({ 1: 'doing', 2: 'todo?', 3: 'todo' });
    expect(runs(ctx)).toEqual([{ source: 'gitlab', origin: HOST, started_at: T1, finished_at: T1, ok: 1, error: null, count: 3, inserted: 3, updated: 0, missing: 0 }]);

    // Segunda rodada: uma issue mudou de label, outra saiu da lista.
    ctx.setNow(new Date(T2));
    list = [issue(1, { labels: ['Workflow::Em revisão'], updated_at: '2026-12-01T14:00:00.000Z' }), issue(2, { labels: ['Workflow::Aguardando deploy'] })];
    const [second] = await syncCardSource(ctx, 'gitlab');
    expect(second).toMatchObject({ ok: true, count: 2, inserted: 0, updated: 1, missing: 1 });
    expect(status()).toEqual({ 1: 'review', 2: 'todo?', 3: 'todo' });
    expect(ctx.db.get<{ missing_since: string }>('SELECT missing_since FROM items WHERE id = ?', `gitlab:${HOST}:3`)!.missing_since).toBe(T2);
    expect(runs(ctx)[1]).toMatchObject({ started_at: T2, ok: 1, count: 2, inserted: 0, updated: 1, missing: 1 });

    // Mapear o estado nas configurações reaplica nos cards guardados, sem esperar o próximo sync.
    expect(saveStatusMap(ctx, [...defaultStatusEntries(), { source: 'gitlab', sourceState: 'Workflow::Aguardando deploy', sourceStatus: 'validation' }])).toBe(1);
    expect(status()).toEqual({ 1: 'review', 2: 'validation', 3: 'todo' });
  });

  it('a fonte que falha deixa a rodada como falha e não mexe nos cards guardados', async () => {
    let fail = false;
    const ctx = createTestCtx({
      config: CONFIG,
      now: new Date(T1),
      cli: glab(() => {
        if (fail) throw new Error('glab saiu com código 1: 401 Unauthorized');
        return [issue(1)];
      }),
    });
    seedDefaults(ctx);
    await syncCardSource(ctx, 'gitlab');

    fail = true;
    ctx.setNow(new Date(T2));
    const [summary] = await syncCardSource(ctx, 'gitlab');
    expect(summary).toMatchObject({ ok: false, error: 'glab saiu com código 1: 401 Unauthorized', count: 0, inserted: 0, updated: 0, missing: 0 });
    expect(runs(ctx)[1]).toMatchObject({ started_at: T2, finished_at: T2, ok: 0, error: 'glab saiu com código 1: 401 Unauthorized', count: null });
    // Nada sumiu por causa da falha.
    expect(ctx.db.get<{ missing_since: string | null; synced_at: string }>('SELECT missing_since, synced_at FROM items')).toMatchObject({ missing_since: null, synced_at: T1 });
  });

  it('acabou o tempo: a rodada fica como falha na hora e o resultado atrasado é jogado fora', async () => {
    let release!: (list: unknown[]) => void;
    const pending = new Promise<unknown[]>((resolve) => (release = resolve));
    const ctx = createTestCtx({ config: CONFIG, now: new Date(T1), cli: glab(() => pending) });
    seedDefaults(ctx);
    const controller = new AbortController();

    const running = syncCardSource(ctx, 'gitlab', controller.signal);
    await new Promise((resolve) => setImmediate(resolve));
    expect(runs(ctx)).toMatchObject([{ ok: null, finished_at: null }]);

    ctx.setNow(new Date(T2));
    controller.abort(new Error('gitlab: tempo esgotado (90s)'));
    expect(runs(ctx)).toMatchObject([{ ok: 0, finished_at: T2, error: 'gitlab: tempo esgotado (90s)' }]);

    // A fonte responde depois: nada é gravado e a linha não muda.
    ctx.setNow(new Date(T3));
    release([issue(1)]);
    const [summary] = await running;
    expect(summary).toMatchObject({ ok: false, error: 'gitlab: tempo esgotado (90s)', count: 0 });
    expect(ctx.db.all('SELECT id FROM items')).toEqual([]);
    expect(runs(ctx)).toMatchObject([{ ok: 0, finished_at: T2, error: 'gitlab: tempo esgotado (90s)' }]);
  });

  it('fonte sem nada configurado: lista vazia e nenhuma rodada', async () => {
    const ctx = createTestCtx({ config: CONFIG });
    expect(await syncCardSource(ctx, 'azure')).toEqual([]);
    expect(await syncCardSource(createTestCtx(), 'gitlab')).toEqual([]);
    expect(runs(ctx)).toEqual([]);
    expect(ctx.calls).toEqual([]);
  });
});

describe('mapa de status', () => {
  it('estado sem mapeamento cai em "todo"; o prefixo do host é tirado antes de procurar', () => {
    const ctx = createTestCtx({ config: CONFIG });
    // Antes de preencher os valores de fábrica, nada é mapeado.
    expect(loadStatusMapper(ctx)('azure', 'Active')).toEqual({ status: 'todo', mapped: false });
    seedDefaults(ctx);
    const map = loadStatusMapper(ctx);
    expect(map('azure', ' ACTIVE ')).toEqual({ status: 'doing', mapped: true });
    expect(map('azure', 'Em homologação')).toEqual({ status: 'todo', mapped: false });
    expect(map('gitlab', 'closed')).toEqual({ status: 'done', mapped: true });
    expect(map('gitlab', 'Workflow::Em andamento')).toEqual({ status: 'doing', mapped: true });
    expect(map('gitlab', 'workflow:: to do ')).toEqual({ status: 'todo', mapped: true });
    // O prefixo de outro time não vale neste host.
    expect(map('gitlab', 'Development::Em andamento')).toEqual({ status: 'todo', mapped: false });
    // O mapa do Azure não serve ao GitLab.
    expect(map('gitlab', 'Active')).toEqual({ status: 'todo', mapped: false });
  });

  it('o mapeamento da label inteira vence o do valor sem o prefixo', () => {
    const ctx = createTestCtx({ config: CONFIG });
    seedDefaults(ctx);
    saveStatusMap(ctx, [
      { source: 'gitlab', sourceState: 'em andamento', sourceStatus: 'doing' },
      { source: 'gitlab', sourceState: 'Workflow::Em andamento', sourceStatus: 'validation' },
    ]);
    expect(loadStatusMapper(ctx)('gitlab', 'Workflow::Em andamento')).toEqual({ status: 'validation', mapped: true });
  });

  it('reapplyStatusMap só conta os cards que mudaram', () => {
    const ctx = createTestCtx({ config: CONFIG });
    seedDefaults(ctx);
    saveResult(ctx, result([item(1, { sourceState: 'Workflow::QA', sourceStatus: 'todo', sourceStatusMapped: false }), item(2)]), T1);
    expect(reapplyStatusMap(ctx)).toBe(0);
    ctx.db.run("INSERT INTO status_map (source, source_state, source_status) VALUES ('gitlab', 'workflow::qa', 'validation')");
    expect(reapplyStatusMap(ctx)).toBe(1);
    expect(reapplyStatusMap(ctx)).toBe(0);
    expect(ctx.db.get('SELECT source_status, source_status_mapped FROM items WHERE id = ?', `gitlab:${HOST}:1`)).toMatchObject({ source_status: 'validation', source_status_mapped: 1 });
  });
});

describe('sync_runs e o próximo sync', () => {
  const HOUR = 3_600_000;
  const at = (iso: string) => Date.parse(iso);

  it('dueAt: o fim da última rodada boa + o intervalo; 30 min depois de uma falha', () => {
    const ok = { startedAt: T1, finishedAt: '2026-12-01T10:01:00.000Z', ok: true };
    // Nunca rodou: já.
    expect(dueAt(null, 5 * HOUR)).toBe(0);
    expect(dueAt(undefined, 5 * HOUR)).toBe(0);
    expect(dueAt({ last: ok, lastOk: ok }, 5 * HOUR)).toBe(at('2026-12-01T15:01:00.000Z'));
    // Falhou sem nunca ter dado certo: tenta de novo em 30 min.
    const failed = { startedAt: T2, finishedAt: T2, ok: false };
    expect(dueAt({ last: failed, lastOk: null }, 5 * HOUR)).toBe(at(T2) + RETRY_AFTER_FAILURE_MS);
    // Falhou depois de uma boa: o mais tarde dos dois.
    expect(dueAt({ last: failed, lastOk: ok }, 5 * HOUR)).toBe(at(T2) + RETRY_AFTER_FAILURE_MS);
    expect(dueAt({ last: failed, lastOk: ok }, 8 * HOUR)).toBe(at('2026-12-01T18:01:00.000Z'));
    // Uma rodada que ficou aberta (o servidor caiu no meio) conta como falha.
    expect(dueAt({ last: { startedAt: T2, finishedAt: null, ok: null }, lastOk: null }, 5 * HOUR)).toBe(at(T2) + RETRY_AFTER_FAILURE_MS);
  });

  it('openSyncRun grava a tentativa; getRunStatuses devolve a última e a última boa de cada origem', () => {
    const ctx = createTestCtx({ now: new Date(T1) });
    openSyncRun(ctx, 'gitlab', HOST).close({ ok: true, count: 5, inserted: 5, updated: 0, missing: 0 });
    openSyncRun(ctx, 'azure', 'acme').close({ ok: true, count: 2 });
    openSyncRun(ctx, 'mr', `gitlab:${HOST}`).close({ ok: true, count: 1 });
    ctx.setNow(new Date(T2));
    openSyncRun(ctx, 'gitlab', HOST).close({ ok: false, error: 'glab saiu com código 1' });
    openSyncRun(ctx, 'gitlab', 'gitlab.outro.example').close({ ok: false });

    const statuses = getRunStatuses(ctx, ['gitlab']).sort((a, b) => a.origin.localeCompare(b.origin));
    expect(statuses).toHaveLength(2);
    expect(statuses[0]).toMatchObject({
      source: 'gitlab',
      origin: HOST,
      last: { startedAt: T2, finishedAt: T2, ok: false, error: 'glab saiu com código 1', count: null },
      lastOk: { startedAt: T1, finishedAt: T1, ok: true, error: null, count: 5, inserted: 5 },
    });
    expect(statuses[1]).toMatchObject({ origin: 'gitlab.outro.example', last: { ok: false, error: 'falhou' }, lastOk: null });

    // Só os cards: os MRs ficam fora.
    expect(getSyncStatus(ctx).map((s) => `${s.source}:${s.origin}`).sort()).toEqual(['azure:acme', `gitlab:${HOST}`, 'gitlab:gitlab.outro.example']);
    expect(getRunStatuses(ctx, ['mr'])).toMatchObject([{ source: 'mr', origin: `gitlab:${HOST}`, last: { ok: true } }]);
    expect(getRunStatuses(ctx, [])).toEqual([]);
    expect(getRunStatuses(ctx, ['p:horas:horas'])).toEqual([]);
  });

  it('openSyncRun: depois de abortada, a linha não muda mais', () => {
    const ctx = createTestCtx({ now: new Date(T1) });
    const controller = new AbortController();
    const run = openSyncRun(ctx, 'p:horas:horas', 'horas', controller.signal);
    expect(run.aborted()).toBe(false);
    controller.abort(new Error('tempo esgotado'));
    expect(run.aborted()).toBe(true);
    expect(run.abortMessage()).toBe('tempo esgotado');
    run.close({ ok: true, count: 9 });
    expect(runs(ctx)).toMatchObject([{ source: 'p:horas:horas', origin: 'horas', ok: 0, error: 'tempo esgotado', count: null }]);

    // Um sinal já abortado fecha a linha na hora.
    const late = openSyncRun(ctx, 'azure', 'acme', controller.signal);
    expect(late.aborted()).toBe(true);
    expect(runs(ctx)[1]).toMatchObject({ source: 'azure', ok: 0, error: 'tempo esgotado' });
  });
});
