// Fork (Board): as rotas /api/board/* num servidor HTTP de verdade (porta sorteada), sobre um banco em memória, com
// fontes de sync e CLI de mentira. Quem diz por onde a requisição "chegou" é o cabeçalho x-test-access.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BoardResponse, BoardSettingsResponse, CardNotes, ItemDetails, MergeRequestsResponse, SyncStatusResponse } from '../../shared/board';
import { setQuiet } from '../log';
import { tempDir } from '../test/fixtures';
import { openBoardDb } from './db';
import { boardAllows, createBoardRoutes, type BoardAccess, type BoardRule } from './http';
import { createPluginHost, pluginsDir } from './plugins';
import { createBoardScheduler } from './scheduler';
import { seedDefaults } from './settings';
import { createBoardSync, type RunnerOutcome, type SyncRunResult } from './sync-service';
import { createTestCtx, type TestCliHandler, type TestCtx } from './test-ctx';
import { insertItem, TEST_CONFIG } from './test-items';

setQuiet(true);

const NOW = new Date('2026-03-20T12:00:00.000Z');

// Por onde a requisição chega (o que o http/app.ts calcula de verdade).
const ACCESS = {
  /** A página neste computador (e a Iris): Host local, pelo loopback. */
  local: { remote: false, localHost: true, loopback: true },
  /** Host local, mas a conexão não vem do loopback (ex.: a porta publicada do Docker). */
  localFar: { remote: false, localHost: true, loopback: false },
  /** A porta do celular, com login. */
  remote: { remote: true, localHost: false, loopback: false },
  /** A porta local com um Host que não é local (IP da rede, DNS rebinding). */
  lan: { remote: false, localHost: false, loopback: false },
  /** O mesmo, com a conexão vindo do loopback (um túnel no próprio computador). */
  lanLoopback: { remote: false, localHost: false, loopback: true },
} satisfies Record<string, BoardAccess>;
type Who = keyof typeof ACCESS;

const SERVER_MJS = `
export default (ctx) => ({
  migrations: ['CREATE TABLE p_horas_l (id INTEGER PRIMARY KEY, minutos INTEGER NOT NULL)'],
  cardExtras: (cards) => Object.fromEntries(cards.map((c) => [c.id, { minutos: 30 }])),
  mrExtras: () => ({}),
  route(req) {
    if (req.path === '/eco') return { json: { method: req.method, path: req.path, q: req.query.get('q'), body: req.body ?? null, remote: req.remote } };
    if (req.path === '/criado') return { status: 201, json: { ok: true } };
    if (req.path === '/quebra') throw new Error('explodiu');
    return undefined;
  },
});
`;
const CLIENT_MJS = 'export default () => ({ cardTags: () => [{ text: "30min" }] });\n';

interface Reply<T = Record<string, unknown>> {
  status: number;
  body: T;
  headers: Headers;
  text: string;
}

interface Env {
  ctx: TestCtx;
  base: string;
  dataDir: string;
  /** Quantas vezes cada fonte de mentira rodou. */
  runs: Record<string, number>;
  /** Troca o que a próxima rodada de uma fonte devolve (ou espera). */
  runner: { next?: (id: string) => Promise<RunnerOutcome> | RunnerOutcome };
  routes: ReturnType<typeof createBoardRoutes>;
  call<T = Record<string, unknown>>(method: string, path: string, opts?: { body?: unknown; who?: Who; raw?: string; headers?: Record<string, string> }): Promise<Reply<T>>;
}

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function start(opts: { inDocker?: boolean; plugin?: boolean; cli?: TestCliHandler; config?: unknown } = {}): Promise<Env> {
  const tmp = tempDir('habblaud-board-http-');
  const config = { ...TEST_CONFIG, ...(opts.plugin ? { plugins: { horas: { enabled: true } } } : {}), ...(opts.config as object) };
  const ctx = createTestCtx({ config, now: NOW, cli: opts.cli });
  ctx.dataDir = tmp.dir;
  seedDefaults(ctx);
  const sync = createBoardSync(ctx);
  const runs: Record<string, number> = { azure: 0, gitlab: 0, mrs: 0 };
  const runner: Env['runner'] = {};
  for (const id of ['azure', 'gitlab', 'mrs'] as const) {
    sync.register({
      id,
      label: id,
      timeoutMs: 30_000,
      intervalKey: 'cards',
      interval: { default: 18_000, min: 900, max: 604_800 },
      runSources: [id === 'mrs' ? 'mr' : id],
      run: async () => {
        runs[id]!++;
        return (await runner.next?.(id)) ?? { ok: true, changed: { added: 1, updated: 0, removed: 0 } };
      },
    });
  }
  const scheduler = createBoardScheduler(ctx, sync);
  const plugins = createPluginHost({ ctx, sync, scheduler, onChange: () => {} });
  if (opts.plugin) {
    const dir = join(pluginsDir(tmp.dir), 'horas');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: 'horas', name: 'Horas', version: '1.2.3', server: 'server.mjs', client: 'client.mjs' }));
    writeFileSync(join(dir, 'server.mjs'), SERVER_MJS);
    writeFileSync(join(dir, 'client.mjs'), CLIENT_MJS);
    // Um plugin desligado, com client: não é servido.
    const off = join(pluginsDir(tmp.dir), 'parado');
    mkdirSync(off, { recursive: true });
    writeFileSync(join(off, 'plugin.json'), JSON.stringify({ id: 'parado', name: 'Parado', version: '0.1.0', client: 'client.mjs' }));
    writeFileSync(join(off, 'client.mjs'), CLIENT_MJS);
  }
  await plugins.load();

  const routes = createBoardRoutes({ ctx, sync, scheduler, plugins, inDocker: !!opts.inDocker, log: ctx.log });
  const server = http.createServer((req, res) => {
    const who = String(req.headers['x-test-access'] ?? 'local') as Who;
    routes(req, res, new URL(req.url ?? '/', 'http://x'), ACCESS[who]);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/board`;
  cleanups.push(async () => {
    await new Promise<void>((ok) => {
      server.closeAllConnections();
      server.close(() => ok());
    });
    plugins.dispose();
    scheduler.stop();
    try {
      ctx.db.close();
    } catch {
      /* o teste já fechou */
    }
    tmp.cleanup();
  });

  const call: Env['call'] = async (method, path, o = {}) => {
    const hasBody = o.body !== undefined || o.raw !== undefined;
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'x-test-access': o.who ?? 'local', ...(method === 'GET' || method === 'HEAD' ? {} : { 'Content-Type': 'application/json' }), ...o.headers },
      body: hasBody ? (o.raw ?? JSON.stringify(o.body)) : undefined,
    });
    const text = await res.text();
    let body: unknown = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = {};
    }
    return { status: res.status, body: body as never, headers: res.headers, text };
  };
  return { ctx, base, dataDir: tmp.dir, runs, runner, routes, call };
}

const enc = encodeURIComponent;
const AZ = 'ado:158327';
const GL = 'gitlab:gitlab.example.com:32641';
const LOCAL = 'local:ab12cd';

/** Um card de cada fonte. */
function seedCards(ctx: TestCtx): void {
  insertItem(ctx, { id: AZ, ref: 'BUG#158327', title: 'Erro no login', type: 'Bug' });
  insertItem(ctx, { id: GL, ref: 'app#32641', title: 'Carrinho com frete' });
  insertItem(ctx, { id: LOCAL, ref: 'L-7', title: 'Arrumar o script', project: 'pessoal' });
}

const badge = { status: 'working', title: 'Corrigindo o login', taskId: 't-1', updatedAt: '2026-03-20T11:00:00.000Z' };
const note = { source: 'agent', author: 'agente Bruno (Loja)', text: 'Falta testar no Safari.' };

describe('/api/board: as rotas, uma por uma', () => {
  it('GET /items, /items/:id (id codificado) e PATCH /items/:id', async () => {
    const { ctx, call } = await start();
    seedCards(ctx);

    const board = await call<BoardResponse>('GET', '/items');
    expect(board.status).toBe(200);
    expect(board.headers.get('cache-control')).toBe('no-store');
    expect(board.body.cards.map((c) => c.id).sort()).toEqual([AZ, GL, LOCAL].sort());
    expect(board.body).toMatchObject({ doneWindowDays: 14, hiddenChildStates: ['qa test', 'closed'], roleLabels: { frontend: 'Front-end' }, generatedAt: NOW.toISOString() });
    expect(board.body.localStatusOptions.map((o) => o.label)).toEqual(['Foco', 'Bloqueado', 'Aguardando terceiros']);

    for (const id of [AZ, GL, LOCAL]) {
      const one = await call<ItemDetails>('GET', `/items/${enc(id)}`);
      expect(one.status, id).toBe(200);
      expect(one.body.card.id).toBe(id);
      expect(one.body.inbox).toEqual([]);
    }
    // Sem codificar os dois-pontos também serve.
    expect((await call('GET', `/items/${AZ}`)).status).toBe(200);
    expect(await call('GET', `/items/${enc('ado:999')}`)).toMatchObject({ status: 404, body: { error: 'card não encontrado: ado:999' } });

    const patched = await call('PATCH', `/items/${enc(GL)}`, { body: { pinned: true, manualStatus: 'Foco', note: 'ver com a Ana' } });
    expect(patched).toMatchObject({ status: 200, body: { itemId: GL, pinned: true, manualStatus: 'Foco', note: 'ver com a Ana', manualStatusAt: NOW.toISOString() } });
    expect((await call<ItemDetails>('GET', `/items/${enc(GL)}`)).body.card).toMatchObject({ pinned: true, note: 'ver com a Ana', local: { manual: 'Foco' } });
    expect(await call('PATCH', `/items/${enc(GL)}`, { body: { pinned: 'sim' } })).toMatchObject({ status: 400, body: { error: 'pinned: tem que ser true ou false' } });
    expect((await call('PATCH', `/items/${enc('ado:999')}`, { body: { pinned: true } })).status).toBe(404);

    // ?hidden=1: só os cards ocultos, para as Configurações mostrarem de novo.
    expect((await call<BoardResponse>('GET', '/items?hidden=1')).body.cards).toEqual([]);
    expect((await call('PATCH', `/items/${enc(AZ)}`, { body: { hidden: true } })).status).toBe(200);
    expect((await call<BoardResponse>('GET', '/items?hidden=1')).body.cards.map((c) => c.id)).toEqual([AZ]);
    expect((await call<BoardResponse>('GET', '/items')).body.cards.map((c) => c.id).sort()).toEqual([GL, LOCAL].sort());
    expect((await call<BoardResponse>('GET', '/items?hidden=0')).body.cards.map((c) => c.id).sort()).toEqual([GL, LOCAL].sort());
    expect((await call('PATCH', `/items/${enc(AZ)}`, { body: { hidden: false } })).status).toBe(200);
    expect((await call<BoardResponse>('GET', '/items?hidden=1')).body.cards).toEqual([]);
  });

  it('GET /items/:id/source: card local não tem fonte; fonte fora do ar sem cópia é 502', async () => {
    const { ctx, call } = await start({
      cli: () => {
        throw new Error('sem rede');
      },
    });
    seedCards(ctx);
    expect(await call('GET', `/items/${enc(LOCAL)}/source`)).toMatchObject({ status: 200, body: { available: false } });
    const down = await call('GET', `/items/${enc(AZ)}/source?refresh=1`);
    expect(down.status).toBe(502);
    expect(down.body.error).toMatch(/^não foi possível ler da fonte agora: /);
    expect((await call('GET', `/items/${enc('ado:999')}/source`)).status).toBe(404);
  });

  it('o selo do agente: PUT e DELETE /items/:id/agent', async () => {
    const { ctx, call } = await start();
    seedCards(ctx);
    expect(await call('PUT', `/items/${enc(AZ)}/agent`, { body: badge })).toEqual(expect.objectContaining({ status: 200, body: { ok: true, agent: badge } }));
    expect((await call<ItemDetails>('GET', `/items/${enc(AZ)}`)).body.card.local).toMatchObject({ claude: 'working', claudeTaskId: 't-1', agent: badge });
    expect(await call('PUT', `/items/${enc(AZ)}/agent`, { body: { ...badge, status: 'dormindo' } })).toMatchObject({ status: 400, body: { ok: false } });
    expect(await call('PUT', `/items/${enc('ado:999')}/agent`, { body: badge })).toMatchObject({ status: 404, body: { ok: false, error: 'card não encontrado: ado:999' } });
    expect(await call('DELETE', `/items/${enc(AZ)}/agent`)).toMatchObject({ status: 200, body: { ok: true } });
    expect((await call<ItemDetails>('GET', `/items/${enc(AZ)}`)).body.card.local.agent).toBeNull();
    expect(await call('DELETE', `/items/${enc('ado:999')}/agent`)).toMatchObject({ status: 404, body: { ok: false } });
  });

  it('as anotações: caixa de entrada, estado da análise, resultado, pedido pelo botão e a fila', async () => {
    const { ctx, call } = await start();
    seedCards(ctx);
    const notes = `/items/${enc(AZ)}/notes`;
    expect(await call('GET', notes)).toMatchObject({ status: 200, body: { id: AZ, ref: 'BUG#158327', note: null, inbox: [], analysis: null } });
    // Nada para analisar ainda.
    expect(await call('POST', `${notes}/request`)).toMatchObject({ status: 400, body: { ok: false } });

    const added = await call<CardNotes>('POST', `${notes}/inbox`, { body: note });
    expect(added.status).toBe(200);
    expect(added.body.inbox).toMatchObject([{ ...note, at: NOW.toISOString() }]);
    const entryId = added.body.inbox[0]!.id;
    expect(await call('POST', `${notes}/inbox`, { body: { ...note, source: 'robô' } })).toMatchObject({ status: 400, body: { ok: false } });

    expect(await call('POST', `${notes}/request`)).toMatchObject({ status: 200, body: { analysis: { status: 'requested' } } });
    expect((await call<{ cards: CardNotes[] }>('GET', '/notes/queue')).body.cards.map((c) => c.id)).toEqual([AZ]);

    expect(await call('PUT', `${notes}/analysis`, { body: { status: 'running' } })).toMatchObject({ status: 200, body: { analysis: { status: 'running' } } });
    // A Iris já está analisando: o botão leva 409, e o card sai da fila.
    expect(await call('POST', `${notes}/request`)).toMatchObject({ status: 409, body: { ok: false, error: 'A Iris já está analisando este card.' } });
    expect((await call<{ cards: CardNotes[] }>('GET', '/notes/queue')).body.cards).toEqual([]);
    expect(await call('PUT', `${notes}/analysis`, { body: { status: 'requested' } })).toMatchObject({ status: 400, body: { ok: false } });

    const result = await call<CardNotes>('POST', `${notes}/result`, { body: { note: 'Pendências: testar no Safari.', consumed: [entryId] } });
    expect(result).toMatchObject({ status: 200, body: { note: 'Pendências: testar no Safari.', inbox: [], analysis: { lastAnalyzedAt: NOW.toISOString() } } });
    expect((await call('GET', `/items/${enc('ado:999')}/notes`)).status).toBe(404);
  });

  it('GET /cards/find: por ref, por id, sem ref (400), ambíguo (409) e desconhecido (404)', async () => {
    const { ctx, call } = await start();
    seedCards(ctx);
    const found = await call('GET', '/cards/find?ref=L-7');
    expect(found).toMatchObject({ status: 200, body: { ok: true, card: { id: LOCAL, ref: 'L-7', title: 'Arrumar o script', column: 'Em andamento', repoPath: null }, details: null } });
    expect((await call('GET', `/cards/find?ref=${enc(LOCAL)}`)).body).toMatchObject({ ok: true, card: { id: LOCAL } });
    expect(await call('GET', '/cards/find')).toMatchObject({ status: 400, body: { ok: false } });
    expect(await call('GET', '/cards/find?ref=NADA%23404')).toMatchObject({ status: 404, body: { ok: false } });

    insertItem(ctx, { id: 'gitlab:gitlab.example.com:1', ref: 'app#5' });
    insertItem(ctx, { id: 'gitlab:gitlab.example.com:2', ref: 'app#5', project: 'outro/app' });
    const ambiguous = await call<{ ok: boolean; candidates: { id: string }[] }>('GET', `/cards/find?ref=${enc('app#5')}`);
    expect(ambiguous.status).toBe(409);
    expect(ambiguous.body.ok).toBe(false);
    expect(ambiguous.body.candidates.map((c) => c.id).sort()).toEqual(['gitlab:gitlab.example.com:1', 'gitlab:gitlab.example.com:2']);
  });

  it('os cards locais: GET e POST /local-cards (201), PATCH /local-cards/:id', async () => {
    const { ctx, call } = await start();
    seedCards(ctx);
    const created = await call<{ id: string; ref: string; source: string; raw: unknown }>('POST', '/local-cards', { body: { title: '  Investigar o build  ', project: 'habblaud', createdBy: 'claude' } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ source: 'local', title: 'Investigar o build', project: 'habblaud', sourceStatus: 'todo', raw: { createdBy: 'claude' } });
    expect(created.body.id).toMatch(/^local:[0-9a-f]{6}$/);
    expect(await call('POST', '/local-cards', { body: { title: '' } })).toMatchObject({ status: 400 });

    const list = await call<{ ok: boolean; cards: { id: string; column: string }[] }>('GET', '/local-cards?project=habb');
    expect(list.body).toMatchObject({ ok: true, cards: [{ id: created.body.id, column: 'A fazer' }] });
    expect((await call<{ cards: unknown[] }>('GET', '/local-cards')).body.cards).toHaveLength(2);

    const id = enc(created.body.id);
    expect(await call('PATCH', `/local-cards/${id}`, { body: { title: 'Investigar o build lento', status: 'done' } })).toMatchObject({ status: 200, body: { ok: true } });
    expect((await call<{ cards: unknown[] }>('GET', '/local-cards?project=habb')).body.cards).toEqual([]);
    expect((await call<{ cards: { title: string }[] }>('GET', '/local-cards?project=habb&all=1')).body.cards).toMatchObject([{ title: 'Investigar o build lento' }]);
    // linkTo: o card local é arquivado e aponta para o card de verdade.
    expect(await call('PATCH', `/local-cards/${id}`, { body: { linkTo: AZ } })).toMatchObject({ status: 200, body: { linkedTo: AZ } });
    expect(await call('PATCH', `/local-cards/${id}`, { body: { linkTo: 'ado:999' } })).toMatchObject({ status: 400 });
    expect(await call('PATCH', `/local-cards/${enc(AZ)}`, { body: { title: 'x' } })).toMatchObject({ status: 404, body: { error: `card local não encontrado: ${AZ}` } });
  });

  it('GET /merge-requests e os comentários de um MR', async () => {
    const { call, runner } = await start();
    const list = await call<MergeRequestsResponse>('GET', '/merge-requests');
    expect(list).toMatchObject({ status: 200, body: { mergeRequests: [], days: 30, running: false, syncs: [] } });
    expect(await call('GET', `/merge-requests/${enc('loja-web!2413')}/comments`)).toMatchObject({ status: 404, body: { error: 'MR não encontrado: loja-web!2413 (só os MRs/PRs do sync aparecem aqui)' } });

    // Com o sync dos MRs rodando, a lista diz `running`.
    let open!: () => void;
    const gate = new Promise<void>((ok) => (open = ok));
    runner.next = async () => {
      await gate;
      return { ok: true, changed: 0 };
    };
    const syncing = call('POST', '/sync', { body: { sources: ['mrs'] } });
    await expect.poll(async () => (await call<MergeRequestsResponse>('GET', '/merge-requests')).body.running).toBe(true);
    open();
    expect((await syncing).status).toBe(200);
    expect((await call<MergeRequestsResponse>('GET', '/merge-requests')).body.running).toBe(false);
  });

  it('POST /sync: as fontes pedidas (ou todas), o resultado do serviço; GET /sync/status com `running` no topo', async () => {
    const { call, runs, runner } = await start();
    const idle = await call<SyncStatusResponse>('GET', '/sync/status');
    expect(idle.status).toBe(200);
    expect(idle.body).toMatchObject({ running: false, queued: false, autoSync: true });
    expect(idle.body.sources.map((s) => s.id)).toEqual(['azure', 'gitlab', 'mrs']);

    const one = await call<SyncRunResult>('POST', '/sync', { body: { sources: ['gitlab'] } });
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ ok: true, joined: false, sources: { gitlab: { ok: true, changed: { added: 1, updated: 0, removed: 0 } } }, extras: {} });
    expect(Object.keys(one.body.sources)).toEqual(['gitlab']);
    expect(runs).toEqual({ azure: 0, gitlab: 1, mrs: 0 });

    // Sem corpo, ou sem `sources`: todas.
    expect(Object.keys((await call<SyncRunResult>('POST', '/sync')).body.sources)).toEqual(['azure', 'gitlab', 'mrs']);
    expect(Object.keys((await call<SyncRunResult>('POST', '/sync', { body: {} })).body.sources)).toEqual(['azure', 'gitlab', 'mrs']);
    expect(runs).toEqual({ azure: 2, gitlab: 3, mrs: 2 });

    // Uma fonte que falha não é erro HTTP: vem no resultado.
    runner.next = (id) => (id === 'azure' ? { ok: false, error: 'az sem a VPN', changed: null } : { ok: true, changed: 0 });
    const failed = await call<SyncRunResult>('POST', '/sync', { body: { sources: ['azure', 'mrs'] } });
    expect(failed).toMatchObject({ status: 200, body: { ok: false, sources: { azure: { ok: false, error: 'az sem a VPN' }, mrs: { ok: true } } } });

    const unknown = await call('POST', '/sync', { body: { sources: ['azure', 'horas'] } });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe('fonte de sync desconhecida: horas (fontes válidas: azure, gitlab, mrs)');
    expect(await call('POST', '/sync', { body: { sources: 'azure' } })).toMatchObject({ status: 400 });
    expect(await call('POST', '/sync', { body: ['azure'] })).toMatchObject({ status: 400 });
    expect(await call('POST', '/sync', { raw: '{ sources' })).toMatchObject({ status: 400 });
    expect(await call('POST', '/sync', { body: {}, headers: { 'Content-Type': 'text/plain' } })).toMatchObject({ status: 415 });

    // Enquanto roda, o status mostra; quem pede a mesma fonte espera a mesma rodada (`joined`).
    let open!: () => void;
    const gate = new Promise<void>((ok) => (open = ok));
    runner.next = async () => {
      await gate;
      return { ok: true, changed: 0 };
    };
    const first = call<SyncRunResult>('POST', '/sync', { body: { sources: ['azure'] } });
    await expect.poll(async () => (await call<SyncStatusResponse>('GET', '/sync/status')).body.running).toBe(true);
    const running = (await call<SyncStatusResponse>('GET', '/sync/status')).body;
    expect(running.sources.filter((s) => s.running).map((s) => s.id)).toEqual(['azure']);
    const second = call<SyncRunResult>('POST', '/sync', { body: { sources: ['azure'] } });
    await new Promise((ok) => setTimeout(ok, 80));
    open();
    expect((await first).body.joined).toBe(false);
    expect((await second).body.joined).toBe(true);
  });

  it('quem pediu o sync desiste no meio: o sync termina, nada quebra e a próxima requisição responde', async () => {
    const { call, base, runs, runner } = await start();
    let open!: () => void;
    const gate = new Promise<void>((ok) => (open = ok));
    runner.next = async () => {
      await gate;
      return { ok: true, changed: 0 };
    };
    const ctrl = new AbortController();
    const gone = fetch(`${base}/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-access': 'local' }, body: '{"sources":["azure"]}', signal: ctrl.signal }).catch(
      (err: Error) => err.name,
    );
    await expect.poll(async () => (await call<SyncStatusResponse>('GET', '/sync/status')).body.running).toBe(true);
    ctrl.abort();
    expect(await gone).toBe('AbortError');
    open();
    await expect.poll(async () => (await call<SyncStatusResponse>('GET', '/sync/status')).body.running).toBe(false);
    expect(runs.azure).toBe(1);
    expect((await call('GET', '/items')).status).toBe(200);
  });

  it('GET e PUT /settings: o PUT devolve as configurações já mudadas', async () => {
    const { ctx, call } = await start({ plugin: true });
    seedCards(ctx);
    const before = await call<BoardSettingsResponse>('GET', '/settings');
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ autoSync: true, reposRoot: '', repos: [], repoRules: [] });
    expect(before.body.intervals.map((i) => [i.key, i.seconds])).toEqual([
      ['cards', 18_000],
      ['openMrs', 300],
    ]);
    expect(before.body.sources).toEqual([
      { source: 'azure', origin: 'acme', label: 'Azure DevOps' },
      { source: 'gitlab', origin: 'gitlab.example.com', label: 'GitLab' },
    ]);
    expect(before.body.plugins.map((p) => [p.id, p.enabled, p.client])).toEqual([
      ['horas', true, true],
      ['parado', false, false],
    ]);
    expect(before.body.storage.tables.find((t) => t.name === 'items')).toEqual({ name: 'items', rows: 3 });

    const put = await call<BoardSettingsResponse>('PUT', '/settings', {
      body: { autoSync: false, intervals: { cards: 3_600 }, localStatusOptions: [{ label: 'Depois', color: 'gray' }], repoRules: [{ source: 'any', match: 'frete', folder: 'acme/loja' }] },
    });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ autoSync: false, localStatusOptions: [{ label: 'Depois', color: 'gray' }], repoRules: [{ source: 'any', match: 'frete', folder: 'acme/loja' }] });
    expect(put.body.intervals.find((i) => i.key === 'cards')!.seconds).toBe(3_600);
    expect((await call<BoardSettingsResponse>('GET', '/settings')).body.autoSync).toBe(false);

    expect(await call('PUT', '/settings', { body: { intervals: { cards: 5 } } })).toMatchObject({ status: 400 });
    expect(await call('PUT', '/settings', { body: { intervals: { horas: 600 } } })).toMatchObject({ status: 400 });
    expect(await call('PUT', '/settings', { body: { autoSync: 'não' } })).toMatchObject({ status: 400, body: { error: 'autoSync: tem que ser true ou false' } });
    expect(await call('PUT', '/settings', { body: [] })).toMatchObject({ status: 400 });
  });

  it('POST /repos/scan e o armazenamento: GET /storage, POST /storage/cleanup e /storage/vacuum', async () => {
    const { ctx, call } = await start();
    seedCards(ctx);
    // Sem `reposRoot` no board.json não há o que varrer.
    expect(await call('POST', '/repos/scan')).toMatchObject({ status: 200, body: { root: '', count: 0, withRemote: 0 } });

    // Um card que o sync não devolve mais vira candidato à limpeza.
    insertItem(ctx, { id: 'ado:7', ref: 'TASK#7', missingSince: '2026-03-01T00:00:00.000Z' });
    const storage = await call<{ candidates: { cards: { id: string }[]; mrs: unknown[]; localCards: unknown[] }; limits: unknown; tables: unknown[] }>('GET', '/storage');
    expect(storage.status).toBe(200);
    expect(storage.body.candidates.cards.map((c) => c.id)).toEqual(['ado:7']);
    expect(storage.body.limits).toEqual({ mrDays: 30, localDays: 30 });
    expect(Array.isArray(storage.body.tables)).toBe(true);

    // Só sai o que ainda é candidato: o card do quadro fica.
    expect(await call('POST', '/storage/cleanup', { body: { kind: 'cards', ids: ['ado:7', AZ] } })).toMatchObject({ status: 200, body: { deleted: 1, skipped: 1 } });
    expect(ctx.db.all<{ id: string }>("SELECT id FROM items WHERE id IN ('ado:7', ?)", AZ)).toEqual([{ id: AZ }]);
    expect(await call('POST', '/storage/cleanup', { body: { kind: 'tudo', ids: ['x'] } })).toMatchObject({ status: 400 });
    expect(await call('POST', '/storage/cleanup', { body: { kind: 'cards', ids: [] } })).toMatchObject({ status: 400 });

    expect(await call('POST', '/storage/vacuum')).toMatchObject({ status: 200, body: { before: 0, after: 0 } });
  });

  it('POST /import: copia um banco do My Workflow para um quadro vazio; com cards, só com force', async () => {
    const { ctx, call, dataDir } = await start();
    // O banco do My Workflow tem as mesmas tabelas do quadro: um banco do quadro num arquivo serve de origem.
    const file = join(dataDir, 'workflow.db');
    const source = openBoardDb(file);
    insertItem({ ...ctx, db: source }, { id: 'ado:1', ref: 'US#1', title: 'História importada' });
    insertItem({ ...ctx, db: source }, { id: 'ado:2', ref: 'TASK#2' });
    source.run("INSERT INTO item_local (item_id, note, pinned) VALUES ('ado:1', 'nota antiga', 1)");
    source.close();

    const imported = await call<{ tables: Record<string, number> }>('POST', '/import', { body: { file } });
    expect(imported.status).toBe(200);
    expect(imported.body.tables).toMatchObject({ items: 2, item_local: 1 });
    expect((await call<ItemDetails>('GET', `/items/${enc('ado:1')}`)).body.card).toMatchObject({ title: 'História importada', note: 'nota antiga', pinned: true });

    const again = await call('POST', '/import', { body: { file } });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/o quadro já tem 2 cards/);
    expect((await call('POST', '/import', { body: { file, force: true } })).status).toBe(200);
    expect(await call('POST', '/import', { body: { file: join(dataDir, 'nao-existe.db') } })).toMatchObject({ status: 400 });
    expect(await call('POST', '/import', { body: {} })).toMatchObject({ status: 400, body: { error: 'file: tem que ser um texto' } });
    expect(await call('POST', '/import', { body: { file, force: 'sim' } })).toMatchObject({ status: 400 });
  });
});

describe('/api/board: plugins', () => {
  it('GET /plugins, os dados do plugin nos cards e o client.js', async () => {
    const { ctx, call } = await start({ plugin: true });
    seedCards(ctx);
    const list = await call<{ plugins: { id: string; rev: string }[] }>('GET', '/plugins');
    expect(list.status).toBe(200);
    expect(list.body.plugins).toMatchObject([
      { id: 'horas', name: 'Horas', version: '1.2.3', enabled: true, client: true },
      { id: 'parado', name: 'Parado', enabled: false, client: false },
    ]);
    expect((await call<BoardResponse>('GET', '/items')).body.cards.every((c) => (c.plugins?.horas as { minutos: number }).minutos === 30)).toBe(true);
    expect((await call<ItemDetails>('GET', `/items/${enc(AZ)}`)).body.card.plugins).toEqual({ horas: { minutos: 30 } });

    const js = await call('GET', '/plugins/horas/client.js');
    expect(js.status).toBe(200);
    expect(js.text).toBe(CLIENT_MJS);
    expect(js.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(js.headers.get('cache-control')).toBe('no-cache');
    expect(js.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await call('GET', '/plugins/horas/client.js', { who: 'remote' })).status).toBe(200);
    const head = await call('HEAD', '/plugins/horas/client.js');
    expect([head.status, head.text]).toEqual([200, '']);

    // Desligado, desconhecido ou com um id que não é id: 404. Nunca um arquivo de outra pasta.
    for (const id of ['parado', 'nao-existe', '..', enc('../horas'), 'Horas']) expect((await call('GET', `/plugins/${id}/client.js`)).status, id).toBe(404);
    expect(await call('POST', '/plugins/horas/client.js', { body: {} })).toMatchObject({ status: 405 });
    expect((await call('GET', '/plugins/horas/client.js', { who: 'lan' })).status).toBe(403);
    expect((await call('GET', '/plugins/horas')).status).toBe(404);
  });

  it('as rotas do plugin em /p/:id/*: corpo JSON, query, status próprio, 404 e 500', async () => {
    const { call, ctx } = await start({ plugin: true });
    expect(await call('GET', '/p/horas/eco?q=abc')).toMatchObject({ status: 200, body: { method: 'GET', path: '/eco', q: 'abc', body: null, remote: false } });
    expect(await call('POST', '/p/horas/eco', { body: { minutos: 45 } })).toMatchObject({ status: 200, body: { method: 'POST', body: { minutos: 45 } } });
    // Corpo vazio = {}.
    expect(await call('PUT', '/p/horas/eco')).toMatchObject({ status: 200, body: { method: 'PUT', body: {} } });
    expect(await call('DELETE', '/p/horas/eco')).toMatchObject({ status: 200, body: { method: 'DELETE', body: null } });
    expect(await call('POST', '/p/horas/criado', { body: {} })).toMatchObject({ status: 201, body: { ok: true } });
    expect(await call('POST', '/p/horas/eco', { raw: '{ torto' })).toMatchObject({ status: 400 });

    // O plugin devolveu undefined, não tem rota, está desligado ou não existe: 404.
    for (const path of ['/p/horas/nada', '/p/horas', '/p/parado/eco', '/p/nao-existe/eco', '/p/Horas/eco']) expect((await call('GET', path)).status, path).toBe(404);

    const broken = await call('GET', '/p/horas/quebra');
    expect(broken).toMatchObject({ status: 500, body: { error: 'o plugin horas falhou ao responder (veja o log do servidor)' } });
    expect(ctx.logs.some((l) => /a rota GET \/quebra do plugin horas falhou: explodiu/.test(l))).toBe(true);

    // Leitura pelo celular, com `remote`; o resto só pela página local.
    expect(await call('GET', '/p/horas/eco', { who: 'remote' })).toMatchObject({ status: 200, body: { remote: true } });
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect((await call(method, '/p/horas/eco', { who: 'remote', body: {} })).status, method).toBe(403);
      expect((await call(method, '/p/horas/eco', { who: 'lan', body: {} })).status, method).toBe(403);
      expect((await call(method, '/p/horas/eco', { who: 'localFar', body: {} })).status, method).toBe(200);
    }
    expect((await call('GET', '/p/horas/eco', { who: 'lan' })).status).toBe(403);
  });
});

describe('/api/board: quem pode chamar o quê', () => {
  it('a regra de cada tipo de rota', () => {
    const allowed = (rule: BoardRule) => (Object.keys(ACCESS) as Who[]).filter((who) => boardAllows(rule, ACCESS[who]));
    expect(allowed('read')).toEqual(['local', 'localFar', 'remote']);
    expect(allowed('page')).toEqual(['local', 'localFar']);
    expect(allowed('sync')).toEqual(['local', 'localFar', 'remote']);
    expect(allowed('iris')).toEqual(['local']);
    // Uma requisição marcada como remota nunca passa por local, nem que os outros fatos digam que sim.
    expect(boardAllows('iris', { remote: true, localHost: true, loopback: true })).toBe(false);
  });

  it('a tabela de rotas: a regra de cada uma (docs/board.md)', async () => {
    const { routes } = await start();
    expect(routes.list().map((r) => `${r.rule.padEnd(4)} ${r.method} ${r.path}`)).toEqual([
      'read GET /items',
      'read GET /items/:id',
      'page PATCH /items/:id',
      'read GET /items/:id/source',
      'iris PUT /items/:id/agent',
      'iris DELETE /items/:id/agent',
      'iris GET /items/:id/notes',
      'iris POST /items/:id/notes/inbox',
      'iris PUT /items/:id/notes/analysis',
      'iris POST /items/:id/notes/result',
      'page POST /items/:id/notes/request',
      'iris GET /notes/queue',
      'read GET /cards/find',
      'read GET /local-cards',
      'page POST /local-cards',
      'page PATCH /local-cards/:id',
      'read GET /merge-requests',
      'read GET /merge-requests/:id/comments',
      'page POST /merge-requests/:id/comments',
      'page PATCH /merge-requests/:id',
      'page POST /merge-requests/:id/review',
      'read GET /merge-requests/:id/merge-check',
      'page POST /merge-requests/:id/merge',
      'read GET /mr-writes',
      'read GET /sync/status',
      'sync POST /sync',
      'read GET /settings',
      'page PUT /settings',
      'page POST /repos/scan',
      'page GET /storage',
      'page POST /storage/cleanup',
      'page POST /storage/vacuum',
      'read GET /plugins',
      'iris GET /jira/search',
      'iris GET /jira/users',
      'iris POST /import',
    ]);
  });

  it('cada rota, por cada caminho de chegada: 403 só para quem a regra não deixa', async () => {
    const env = await start();
    seedCards(env.ctx);
    const { routes } = env;
    for (const route of routes.list()) {
      for (const who of Object.keys(ACCESS) as Who[]) {
        // Um card que não existe e um corpo vazio: quem passa pela trava para em 400/404 (ou responde), nunca em 403.
        const path = route.path.replace(':id', enc('ado:999'));
        const res = await env.call(route.method, path, { who, body: route.method === 'GET' || route.method === 'DELETE' ? undefined : {} });
        const label = `${route.method} ${route.path} por ${who}`;
        if (boardAllows(route.rule, ACCESS[who])) expect(res.status, label).not.toBe(403);
        else {
          expect(res.status, label).toBe(403);
          expect(typeof res.body.error, label).toBe('string');
        }
      }
    }
    // Nada foi escrito por quem não podia.
    expect(env.ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM item_local')!.n).toBe(0);
    expect(env.runs).toEqual({ azure: 1 * 3, gitlab: 1 * 3, mrs: 1 * 3 });
  });

  it('pelo celular: lê e sincroniza, não muda nada; as rotas da Iris pedem o loopback', async () => {
    const { ctx, call, runs } = await start();
    seedCards(ctx);
    expect((await call('GET', '/items', { who: 'remote' })).status).toBe(200);
    expect((await call('GET', `/items/${enc(AZ)}`, { who: 'remote' })).status).toBe(200);
    expect((await call('GET', '/settings', { who: 'remote' })).status).toBe(200);
    expect((await call('POST', '/sync', { who: 'remote', body: { sources: ['gitlab'] } })).status).toBe(200);
    expect(runs.gitlab).toBe(1);

    const refused = await call('PATCH', `/items/${enc(AZ)}`, { who: 'remote', body: { pinned: true } });
    expect(refused).toMatchObject({ status: 403, body: { error: 'pela porta do celular o quadro é só para ver e sincronizar: mude os cards pelo computador' } });
    expect((await call('POST', '/local-cards', { who: 'remote', body: { title: 'pelo celular' } })).status).toBe(403);
    expect((await call('PUT', '/settings', { who: 'remote', body: { autoSync: false } })).status).toBe(403);
    expect((await call('GET', '/storage', { who: 'remote' })).status).toBe(403);
    expect((await call('POST', '/storage/vacuum', { who: 'remote' })).status).toBe(403);
    expect((await call('POST', '/import', { who: 'remote', body: { file: 'x.db' } })).status).toBe(403);

    // A Iris: só Host local E conexão pelo loopback.
    for (const who of ['remote', 'lan', 'lanLoopback', 'localFar'] as const) {
      expect((await call('PUT', `/items/${enc(AZ)}/agent`, { who, body: badge })).status, who).toBe(403);
      expect((await call('GET', `/items/${enc(AZ)}/notes`, { who })).status, who).toBe(403);
      expect((await call('GET', '/notes/queue', { who })).status, who).toBe(403);
      expect((await call('POST', '/import', { who, body: { file: 'x.db' } })).status, who).toBe(403);
    }
    expect((await call('PUT', `/items/${enc(AZ)}/agent`, { who: 'local', body: badge })).status).toBe(200);
    // Um Host que não é local na porta local (rede, DNS rebinding) não lê nada.
    expect(await call('GET', '/items', { who: 'lan' })).toMatchObject({ status: 403 });
    expect(await call('GET', '/items', { who: 'lanLoopback' })).toMatchObject({ status: 403 });
    expect(ctx.db.get<{ n: number }>("SELECT count(*) AS n FROM items WHERE source = 'local'")!.n).toBe(1);
  });
});

describe('/api/board: erros', () => {
  it('404 para caminho desconhecido, 405 com Allow para método errado', async () => {
    const { call } = await start();
    for (const path of ['', '/', '/nada', '/items/a/b/c/d', '/sync/agora', '/items//notes', '/local-cards/a/b']) {
      const res = await call('GET', path);
      // "/items//notes" casa com a rota, com o id vazio.
      expect([res.status, typeof res.body.error], path).toEqual([path === '/items//notes' ? 400 : 404, 'string']);
    }
    const wrong = await call('DELETE', '/items');
    expect(wrong).toMatchObject({ status: 405, body: { error: 'método não permitido' } });
    expect(wrong.headers.get('allow')).toBe('GET');
    expect((await call('POST', `/items/${enc(AZ)}`, { body: {} })).headers.get('allow')).toBe('GET, PATCH');
    expect((await call('GET', `/items/${enc(AZ)}/agent`)).headers.get('allow')).toBe('PUT, DELETE');
    expect((await call('GET', '/sync')).status).toBe(405);
    expect((await call('PUT', '/import', { body: {} })).status).toBe(405);
    // HEAD vale como GET.
    expect((await call('HEAD', '/items')).status).toBe(200);
    // Uma barra no fim não muda a rota.
    expect((await call('GET', '/items/')).status).toBe(200);
  });

  it('id no endereço: decodificado uma vez só; torto é 400', async () => {
    const { ctx, call } = await start();
    seedCards(ctx);
    insertItem(ctx, { id: 'gitlab:gitlab.example.com:50%25', ref: 'app#50' });
    insertItem(ctx, { id: 'local:a/b', ref: 'L-9' });
    expect((await call<ItemDetails>('GET', `/items/${enc('gitlab:gitlab.example.com:50%25')}`)).body.card?.ref).toBe('app#50');
    expect((await call<ItemDetails>('GET', `/items/${enc('local:a/b')}`)).body.card?.ref).toBe('L-9');
    // "%2541" é "%41", não "A".
    expect(await call('GET', '/items/ado%253A158327')).toMatchObject({ status: 404, body: { error: 'card não encontrado: ado%3A158327' } });
    for (const bad of ['%', '%zz', '%E0%A4%A', 'ado%3A1%00']) {
      expect(await call('GET', `/items/${bad}`), bad).toMatchObject({ status: 400, body: { error: 'id inválido no endereço' } });
      expect((await call('PATCH', `/items/${bad}`, { body: { pinned: true } })).status, bad).toBe(400);
      expect((await call('GET', `/merge-requests/${bad}/comments`)).status, bad).toBe(400);
    }
  });

  it('o que não é BoardError vira 500 com {error} e uma linha no log', async () => {
    const { ctx, call } = await start();
    ctx.db.close();
    const res = await call('GET', '/items');
    expect(res).toMatchObject({ status: 500, body: { error: 'erro interno no quadro (veja o log do servidor)' } });
    expect(ctx.logs.some((l) => l.startsWith('warn: Quadro: erro em GET /api/board/items: '))).toBe(true);
    expect((await call('PATCH', `/items/${enc(AZ)}`, { body: { pinned: true } })).status).toBe(500);
  });

  it('no Docker: o sync e a varredura das pastas respondem 409; o resto do quadro segue', async () => {
    const { ctx, call, runs } = await start({ inDocker: true });
    seedCards(ctx);
    const sync = await call('POST', '/sync', { body: { sources: ['azure'] } });
    expect(sync.status).toBe(409);
    expect(sync.body.error).toMatch(/^O sync não roda no Docker: as CLIs e as credenciais ficam no computador\./);
    expect((await call('POST', '/sync', { who: 'remote' })).status).toBe(409);
    expect(runs).toEqual({ azure: 0, gitlab: 0, mrs: 0 });
    expect((await call('POST', '/repos/scan')).status).toBe(409);
    expect((await call('GET', '/items')).status).toBe(200);
    expect((await call('GET', '/sync/status')).status).toBe(200);
    expect((await call('PATCH', `/items/${enc(AZ)}`, { who: 'localFar', body: { pinned: true } })).status).toBe(200);
  });
});
