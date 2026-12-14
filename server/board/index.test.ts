// Fork (Board): o serviço do quadro montado numa pasta de dados temporária (banco em arquivo, board.json e plugins de
// verdade, relógio do teste) e os pontos de ligação com o servidor: o snapshot do escritório e /api/board/* no app.ts.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardResponse, BoardSummary, SyncSourceId, SyncStatusResponse } from '../../shared/board';
import type { OfficeSnapshot } from '../../shared/types';
import { AccountsService } from '../accounts/service';
import { createApiHandler } from '../http/app';
import { createRequestGuard } from '../http/guard';
import { Hub } from '../http/sse';
import { setQuiet } from '../log';
import { NameStore } from '../model/names';
import { Office } from '../model/office';
import { tempDir } from '../test/fixtures';
import type { Exec } from './cli';
import { BOARD_DB_FILE, createBoardService, PLUGINS_REFRESH_MS, SCHEDULER_TICK_MS, type BoardService } from './index';
import { pluginsDir } from './plugins';
import { setAutoSync } from './settings';
import { insertItem, insertRepo } from './test-items';

setQuiet(true);

const START = Date.parse('2026-03-20T12:00:00.000Z');

/** Nenhum teste daqui chama CLI de verdade. */
const noCli: Exec = async (file, args) => {
  throw new Error(`CLI chamada no teste: ${file} ${args.join(' ')}`);
};

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

let stamp = 1_800_000_000;
/** Grava um arquivo com uma data nova (é pela data que o quadro nota a mudança). */
function put(file: string, text: string): void {
  writeFileSync(file, text);
  stamp += 10;
  utimesSync(file, stamp, stamp);
}

/** Deixa terminar o que ficou pendente (uma tarefa do agendador que já devolveu, por exemplo). */
const settle = () => new Promise<void>((ok) => setImmediate(ok));

const GITLAB = (host: string) => ({ host, me: { name: 'Ana Souza', userId: 42, username: 'ana', email: 'ana@example.com' } });

interface Env {
  svc: BoardService;
  dataDir: string;
  logs: string[];
  changes: () => number;
  advance(ms: number): void;
  /** Anda o relógio e chama o tick. */
  tick(ms?: number): void;
}

function start(opts: { inDocker?: boolean; config?: unknown; dataDir?: string } = {}): Env {
  let dataDir = opts.dataDir;
  if (!dataDir) {
    const tmp = tempDir('habblaud-board-svc-');
    cleanups.push(tmp.cleanup);
    dataDir = tmp.dir;
  }
  if (opts.config !== undefined) put(join(dataDir, 'board.json'), JSON.stringify(opts.config));
  let clock = START;
  let changes = 0;
  const logs: string[] = [];
  const svc = createBoardService({
    dataDir,
    inDocker: !!opts.inDocker,
    onChange: () => changes++,
    log: { info: (m) => logs.push(`info: ${m}`), warn: (m) => logs.push(`warn: ${m}`), warnOnce: (_k, m) => logs.push(`warn: ${m}`) },
    now: () => new Date(clock),
    exec: noCli,
  });
  if (!svc) throw new Error('o serviço não subiu');
  cleanups.push(() => svc.close());
  const advance = (ms: number) => (clock += ms);
  return {
    svc,
    dataDir,
    logs,
    changes: () => changes,
    advance,
    tick: (ms = 0) => {
      advance(ms);
      svc.tick();
    },
  };
}

/** Uma fonte de sync de mentira, que termina quando o teste manda. */
function gatedSource(svc: BoardService, id: SyncSourceId = 'p:teste:lento') {
  let open!: () => void;
  let gate = new Promise<void>((ok) => (open = ok));
  let calls = 0;
  svc.sync.register({
    id,
    label: 'Lento',
    timeoutMs: 30_000,
    intervalKey: id,
    interval: { default: 3_600, min: 60, max: 86_400 },
    runSources: [id],
    run: async () => {
      calls++;
      await gate;
      return { ok: true, changed: 1 };
    },
  });
  return {
    calls: () => calls,
    open: () => {
      open();
      gate = new Promise<void>((ok) => (open = ok));
    },
  };
}

/** As rotas do serviço num servidor HTTP de verdade, como a página local as chama. */
async function serve(svc: BoardService, access = { remote: false, localHost: true, loopback: true }) {
  const server = http.createServer((req, res) => svc.routes(req, res, new URL(req.url ?? '/', 'http://x'), access));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  cleanups.push(
    () =>
      new Promise<void>((ok) => {
        server.closeAllConnections();
        server.close(() => ok());
      }),
  );
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/board`;
  return async <T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const res = await fetch(`${base}${path}`, { method, headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as T };
  };
}

describe('createBoardService', () => {
  it('sobe com a pasta vazia: banco criado, fontes do núcleo registradas e o resumo zerado', async () => {
    const { svc, dataDir, logs, changes } = start();
    await svc.ready;
    expect(existsSync(join(dataDir, BOARD_DB_FILE))).toBe(true);
    expect(svc.summary()).toEqual<BoardSummary>({
      rev: expect.any(Number) as unknown as number,
      syncing: false,
      syncingSources: [],
      lastSyncAt: null,
      counts: { todo: 0, doing: 0, review: 0, validation: 0, done: 0 },
      rooms: {},
      lobby: [],
      pluginsRev: '',
    });
    expect(svc.sync.status().sources.map((s) => [s.id, s.label])).toEqual([
      ['azure', 'Azure DevOps'],
      ['gitlab', 'GitLab'],
      ['jira', 'Jira'],
      ['mrs', 'MRs'],
    ]);
    expect(svc.scheduler.intervals().map((i) => i.key)).toEqual(['cards', 'openMrs']);
    // As tabelas de configuração nascem preenchidas.
    expect(svc.ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM local_status_options')!.n).toBe(3);
    expect(logs.filter((l) => l.startsWith('warn:'))).toEqual([]);
    expect(logs.some((l) => l.startsWith('info: Quadro: ligado'))).toBe(true);
    // A primeira carga dos plugins avisa a mudança (a página busca a lista).
    expect(changes()).toBe(1);

    // Sem nada no board.json, o sync de tudo termina sem chamar CLI nenhuma.
    const result = await svc.sync.request();
    expect(result.ok).toBe(true);
    expect(Object.fromEntries(Object.entries(result.sources).map(([id, r]) => [id, r!.note]))).toEqual({ azure: 'não configurado', gitlab: 'não configurado', jira: 'não configurado', mrs: 'não configurado' });
  });

  it('o rev começa em 1 e sobe quando o banco muda, visto no tick; o resumo fica guardado até lá', () => {
    const tmp = tempDir('habblaud-board-svc-');
    cleanups.push(tmp.cleanup);
    // Só com a pasta dos repositórios configurada o card ganha sala (o caminho da pasta dele).
    writeFileSync(join(tmp.dir, 'board.json'), JSON.stringify({ reposRoot: 'C:/code' }));
    let changes = 0;
    const svc = createBoardService({ dataDir: tmp.dir, inDocker: false, onChange: () => changes++, exec: noCli, now: () => new Date(START) })!;
    cleanups.push(() => svc.close());
    // Antes de qualquer coisa (os plugins ainda nem terminaram de carregar).
    expect(svc.summary().rev).toBe(1);
    svc.tick();
    expect([svc.summary().rev, changes]).toEqual([1, 0]);

    insertRepo(svc.ctx, 'acme/loja', 'C:/code/acme/loja');
    insertItem(svc.ctx, { id: 'ado:1', ref: 'BUG#1', title: 'Erro no login', sourceStatus: 'doing' });
    insertItem(svc.ctx, { id: 'ado:2', sourceStatus: 'todo' });
    svc.ctx.db.run("INSERT INTO item_local (item_id, repo_folder) VALUES ('ado:1', 'acme/loja')");
    // O banco mudou, mas o tick ainda não viu: o resumo guardado continua valendo.
    expect(svc.summary()).toMatchObject({ rev: 1, counts: { todo: 0, doing: 0 } });

    svc.tick();
    expect(changes).toBe(1);
    const summary = svc.summary();
    expect(summary).toMatchObject({ rev: 2, counts: { todo: 1, doing: 1, review: 0, validation: 0, done: 0 } });
    expect(summary.lobby).toEqual([{ id: 'ado:1', ref: 'BUG#1', title: 'Erro no login', source: 'azure', sourceStatus: 'doing', claude: null }]);
    expect(summary.rooms).toEqual({ 'C:/code/acme/loja': summary.lobby });
    // A parte que sai do banco é a mesma (guardada) enquanto o rev não sobe.
    expect(svc.summary().counts).toBe(summary.counts);

    // Sem mudança, o tick não sobe o rev nem avisa.
    svc.tick();
    svc.tick();
    expect([svc.summary().rev, changes]).toEqual([2, 1]);

    // Várias escritas entre dois ticks: um rev só.
    svc.ctx.db.run("UPDATE items SET source_status = 'done' WHERE id = 'ado:2'");
    svc.ctx.db.run("UPDATE items SET title = 'Erro no login (Safari)' WHERE id = 'ado:1'");
    svc.tick();
    expect([svc.summary().rev, changes]).toEqual([3, 2]);
    expect(svc.summary()).toMatchObject({ counts: { todo: 0, doing: 1, done: 1 }, lobby: [{ title: 'Erro no login (Safari)' }] });
  });

  it('o rev sobe quando um sync começa e quando termina; o resumo diz quais fontes estão sincronizando', async () => {
    const { svc, tick, changes } = start();
    await svc.ready;
    tick();
    const slow = gatedSource(svc);
    const rev = svc.summary().rev;
    const seen = changes();

    const done = svc.sync.request(['p:teste:lento']);
    // O resumo já mostra o sync; o rev sobe no tick.
    expect(svc.summary()).toMatchObject({ rev, syncing: true, syncingSources: ['p:teste:lento'] });
    tick();
    expect(svc.summary()).toMatchObject({ rev: rev + 1, syncing: true, syncingSources: ['p:teste:lento'] });
    expect(changes()).toBe(seen + 1);
    tick();
    expect(svc.summary().rev).toBe(rev + 1);

    slow.open();
    expect((await done).ok).toBe(true);
    tick();
    expect(svc.summary()).toMatchObject({ rev: rev + 2, syncing: false, syncingSources: [] });
    expect(changes()).toBe(seen + 2);
  });

  it('o tick chama o agendador a cada ~5 s, depois da primeira carga dos plugins: sync automático e tarefas', async () => {
    const { svc, tick } = start();
    const slow = gatedSource(svc);
    let jobRuns = 0;
    svc.scheduler.registerJob({ id: 'teste', label: 'Teste', interval: { default: 1, min: 1, max: 1 }, run: async () => void jobRuns++ });

    // Antes de os plugins carregarem, o agendador espera.
    tick();
    expect([slow.calls(), jobRuns]).toEqual([0, 0]);
    await svc.ready;
    tick();
    // Uma fonte que nunca rodou está vencida: o automático a pede na primeira conferida.
    expect([slow.calls(), jobRuns]).toEqual([1, 1]);
    await settle();
    tick(SCHEDULER_TICK_MS - 250);
    expect(jobRuns).toBe(1);
    tick(250);
    expect(jobRuns).toBe(2);
    await settle();
    for (let i = 0; i < 19; i++) tick(250);
    expect(jobRuns).toBe(2);
    tick(250);
    expect(jobRuns).toBe(3);
    // A fonte ainda está rodando: não é pedida de novo.
    expect(slow.calls()).toBe(1);
    slow.open();
    await vi.waitFor(() => expect(svc.sync.busy()).toBe(false));
  });

  it('no Docker: nada de sync automático nem de tarefas, e o pedido de sync responde 409', async () => {
    const { svc, tick, logs } = start({ inDocker: true });
    const slow = gatedSource(svc);
    let jobRuns = 0;
    svc.scheduler.registerJob({ id: 'teste', label: 'Teste', interval: { default: 1, min: 1, max: 1 }, run: async () => void jobRuns++ });
    await svc.ready;
    for (let i = 0; i < 5; i++) tick(SCHEDULER_TICK_MS);
    expect([slow.calls(), jobRuns]).toEqual([0, 0]);
    expect(logs.some((l) => /^info: Quadro: ligado, só leitura .*No Docker/.test(l))).toBe(true);

    const call = await serve(svc);
    const refused = await call('POST', '/sync', { sources: ['p:teste:lento'] });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/^O sync não roda no Docker/);
    expect(slow.calls()).toBe(0);
    // O que está no banco continua à vista, e o dado local ainda muda.
    insertItem(svc.ctx, { id: 'ado:1' });
    expect((await call<BoardResponse>('GET', '/items')).body.cards.map((c) => c.id)).toEqual(['ado:1']);
    expect((await call('PATCH', `/items/${encodeURIComponent('ado:1')}`, { pinned: true })).status).toBe(200);
    tick();
    expect(svc.summary().counts.doing).toBe(1);
  });

  it('board.json com erro: segue a configuração anterior e avisa uma vez; consertado, vale o novo e o rev sobe', async () => {
    const { svc, dataDir, logs, tick, changes } = start({ config: { gitlab: [GITLAB('gitlab.example.com')], doneWindowDays: 7 } });
    await svc.ready;
    // Sem o automático: este teste não quer o sync do GitLab (ele gravaria no banco e subiria o rev).
    setAutoSync(svc.ctx, false);
    tick();
    const file = join(dataDir, 'board.json');
    expect(svc.ctx.config()).toMatchObject({ doneWindowDays: 7, gitlab: [{ host: 'gitlab.example.com' }] });
    const warns = () => logs.filter((l) => l.startsWith('warn:'));
    expect(warns()).toEqual([]);
    const rev = svc.summary().rev;
    const seen = changes();

    // JSON torto.
    put(file, '{ "gitlab": [');
    tick(2_500);
    expect(svc.ctx.config()).toMatchObject({ doneWindowDays: 7, gitlab: [{ host: 'gitlab.example.com' }] });
    expect(warns()).toHaveLength(1);
    expect(warns()[0]).toMatch(/board\.json com erro; segue valendo a configuração anterior\./);
    for (let i = 0; i < 5; i++) tick(2_500);
    expect(warns()).toHaveLength(1);
    expect([svc.summary().rev, changes()]).toEqual([rev, seen]);

    // JSON certo com um campo errado: outro erro, outro aviso, e ainda a configuração anterior.
    put(file, JSON.stringify({ gitlab: [GITLAB('gitlab.example.com')], doneWindowDays: 0 }));
    tick(2_500);
    expect(svc.ctx.config().doneWindowDays).toBe(7);
    expect(warns()).toHaveLength(2);
    expect(warns()[1]).toMatch(/doneWindowDays tem que ser um inteiro/);
    // As rotas continuam respondendo com a configuração anterior.
    const call = await serve(svc);
    expect((await call<BoardResponse>('GET', '/items')).body.doneWindowDays).toBe(7);
    // E as configurações dizem o erro, para a tela mostrar.
    expect((await call<{ configError?: string }>('GET', '/settings')).body.configError).toMatch(/doneWindowDays tem que ser um inteiro/);

    put(file, JSON.stringify({ gitlab: [GITLAB('gitlab.example.com'), GITLAB('git.acme.example')], doneWindowDays: 21 }));
    tick(2_500);
    expect(svc.ctx.config()).toMatchObject({ doneWindowDays: 21, gitlab: [{ host: 'gitlab.example.com' }, { host: 'git.acme.example' }] });
    expect(warns()).toHaveLength(2);
    expect(logs.some((l) => /^info: Quadro: .*board\.json lido de novo\./.test(l))).toBe(true);
    expect([svc.summary().rev, changes()]).toEqual([rev + 1, seen + 1]);
    expect((await call<BoardResponse>('GET', '/items')).body.doneWindowDays).toBe(21);
  });

  it('board.json com erro já ao subir: abre só com os cards locais e avisa', async () => {
    const tmp = tempDir('habblaud-board-svc-');
    cleanups.push(tmp.cleanup);
    put(join(tmp.dir, 'board.json'), '{ nada');
    const { svc, logs } = start({ dataDir: tmp.dir });
    await svc.ready;
    expect(svc.ctx.config()).toMatchObject({ gitlab: [], plugins: {} });
    expect(svc.ctx.config().azure).toBeUndefined();
    expect(logs.filter((l) => /board\.json com erro/.test(l))).toHaveLength(1);
  });

  it('um plugin de ponta a ponta: migração, fonte de sync, dados no card e rota; desligado no board.json, sai no refresh', async () => {
    const tmp = tempDir('habblaud-board-svc-');
    cleanups.push(tmp.cleanup);
    const dir = join(pluginsDir(tmp.dir), 'horas');
    mkdirSync(dir, { recursive: true });
    put(join(dir, 'plugin.json'), JSON.stringify({ id: 'horas', name: 'Horas', version: '1.0.0', server: 'server.mjs' }));
    put(
      join(dir, 'server.mjs'),
      `export default (ctx) => ({
        migrations: ['CREATE TABLE p_horas_lanc (item_id TEXT NOT NULL, minutos INTEGER NOT NULL)'],
        syncSources: [{
          id: 'horas',
          label: 'Horas',
          interval: { default: 3600, min: 60, max: 86400 },
          timeoutMs: 5000,
          run: async () => {
            ctx.db.run('INSERT INTO p_horas_lanc (item_id, minutos) VALUES (?, ?)', 'ado:1', ctx.config.minutos);
            return { ok: true, count: 1 };
          },
        }],
        cardExtras: (cards) => {
          const total = new Map(ctx.db.all('SELECT item_id, sum(minutos) AS m FROM p_horas_lanc GROUP BY item_id').map((r) => [r.item_id, r.m]));
          return Object.fromEntries(cards.filter((c) => total.has(c.id)).map((c) => [c.id, { minutos: total.get(c.id) }]));
        },
        route: (req) => (req.path === '/total' ? { json: ctx.db.get('SELECT coalesce(sum(minutos), 0) AS minutos FROM p_horas_lanc') } : undefined),
      });`,
    );
    const { svc, dataDir, tick, changes } = start({ dataDir: tmp.dir, config: { plugins: { horas: { enabled: true, minutos: 45 } } } });
    await svc.ready;
    tick();
    insertItem(svc.ctx, { id: 'ado:1' });
    insertItem(svc.ctx, { id: 'ado:2' });
    const call = await serve(svc);

    expect(svc.plugins.info()).toMatchObject([{ id: 'horas', name: 'Horas', enabled: true, client: false }]);
    expect(svc.plugins.info()[0]!.error).toBeUndefined();
    const pluginsRev = svc.summary().pluginsRev;
    expect(pluginsRev).toMatch(/^horas@.*\+$/);
    expect((await call<{ plugins: { id: string }[] }>('GET', '/plugins')).body.plugins.map((p) => p.id)).toEqual(['horas']);
    // A fonte do plugin entra no serviço de sync, com o intervalo dela nas configurações.
    expect((await call<SyncStatusResponse>('GET', '/sync/status')).body.sources.map((s) => [s.id, s.label])).toContainEqual(['p:horas:horas', 'Horas']);
    expect((await call<{ intervals: { key: string; seconds: number }[] }>('GET', '/settings')).body.intervals).toContainEqual(expect.objectContaining({ key: 'p:horas:horas', seconds: 3_600 }));

    // O automático já rodou a fonte na primeira conferida (nunca tinha rodado): espera terminar e pede mais uma.
    await vi.waitFor(() => expect(svc.sync.busy()).toBe(false));
    const synced = await call<{ ok: boolean; sources: Record<string, { ok: boolean; changed: number }> }>('POST', '/sync', { sources: ['p:horas:horas'] });
    expect(synced).toMatchObject({ status: 200, body: { ok: true, sources: { 'p:horas:horas': { ok: true, changed: 1 } } } });
    expect(await call('GET', '/p/horas/total')).toEqual({ status: 200, body: { minutos: 90 } });
    const cards = (await call<BoardResponse>('GET', '/items')).body.cards;
    expect(Object.fromEntries(cards.map((c) => [c.id, c.plugins]))).toEqual({ 'ado:1': { horas: { minutos: 90 } }, 'ado:2': undefined });
    // O que o plugin gravou sobe o rev como qualquer escrita.
    const rev = svc.summary().rev;
    tick();
    expect(svc.summary().rev).toBeGreaterThan(rev);

    // Desligado no board.json: na próxima conferida da pasta (a cada ~10 s) o plugin sai.
    const before = { rev: svc.summary().rev, changes: changes() };
    put(join(dataDir, 'board.json'), JSON.stringify({ plugins: { horas: { enabled: false } } }));
    tick(PLUGINS_REFRESH_MS);
    await vi.waitFor(() => expect(svc.plugins.info()).toMatchObject([{ id: 'horas', enabled: false }]));
    expect(svc.sync.status().sources.map((s) => s.id)).toEqual(['azure', 'gitlab', 'jira', 'mrs']);
    expect((await call('GET', '/p/horas/total')).status).toBe(404);
    expect((await call('POST', '/sync', { sources: ['p:horas:horas'] })).status).toBe(400);
    expect((await call<BoardResponse>('GET', '/items')).body.cards.every((c) => c.plugins === undefined)).toBe(true);
    expect(svc.summary().pluginsRev).not.toBe(pluginsRev);
    expect(svc.summary().rev).toBeGreaterThan(before.rev);
    expect(changes()).toBeGreaterThan(before.changes);
    // Os dados do plugin ficam no banco para quando ele voltar.
    expect(svc.ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM p_horas_lanc')!.n).toBe(2);
  });

  it('o resumo e o tick nunca lançam, nem com o banco fechado por baixo; close pode ser chamado duas vezes', async () => {
    const { svc, tick, logs } = start();
    await svc.ready;
    insertItem(svc.ctx, { id: 'ado:1' });
    tick();
    const good = svc.summary();
    expect(good.counts.doing).toBe(1);

    // O banco some por baixo (disco, arquivo travado): o tick só avisa.
    svc.ctx.db.close();
    expect(() => tick(SCHEDULER_TICK_MS)).not.toThrow();
    expect(() => svc.summary()).not.toThrow();
    expect(svc.summary().counts).toEqual(good.counts);
    expect(logs.some((l) => /^warn: Quadro: falha no relógio do quadro/.test(l))).toBe(true);

    svc.close();
    svc.close();
    expect(() => svc.tick()).not.toThrow();
    expect(svc.summary()).toMatchObject({ syncing: false, syncingSources: [], counts: good.counts });
  });

  it('sem node:sqlite (Node antigo) ou sem conseguir abrir o banco: undefined, com um aviso', () => {
    const tmp = tempDir('habblaud-board-svc-');
    cleanups.push(tmp.cleanup);
    const logs: string[] = [];
    const log = { info: (m: string) => logs.push(`info: ${m}`), warn: (m: string) => logs.push(`warn: ${m}`), warnOnce: (_k: string, m: string) => logs.push(`warn: ${m}`) };

    // A pasta de dados é um arquivo: o banco não abre.
    const notDir = join(tmp.dir, 'arquivo');
    writeFileSync(notDir, 'x');
    expect(createBoardService({ dataDir: notDir, inDocker: false, onChange: () => {}, log })).toBeUndefined();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^warn: Quadro: desligado\. Não foi possível abrir /);

    logs.length = 0;
    vi.spyOn(process as unknown as { getBuiltinModule(id: string): unknown }, 'getBuiltinModule').mockReturnValue(undefined);
    expect(createBoardService({ dataDir: tmp.dir, inDocker: false, onChange: () => {}, log })).toBeUndefined();
    expect(logs).toEqual(['warn: Quadro: desligado. Ele precisa do node:sqlite, que vem com o Node 22.13 ou mais novo.']);
    expect(existsSync(join(tmp.dir, BOARD_DB_FILE))).toBe(false);
  });
});

// --- Os pontos de ligação nos arquivos do original (Fork (Board)) -----------------------------------------------------

const officeDeps = { names: new NameStore(null), version: 't', startedAt: 0, accounts: () => [], sources: () => [], accountName: () => undefined };

describe('o quadro no snapshot do escritório', () => {
  it('`board` só existe com o quadro ligado', () => {
    expect('board' in new Office(officeDeps).commit().snapshot).toBe(false);
    // Ligado, mas sem resumo para dar: também fica de fora.
    expect('board' in new Office({ ...officeDeps, board: () => undefined }).commit().snapshot).toBe(false);

    const { svc } = start();
    const snap = new Office({ ...officeDeps, board: () => svc.summary() }).commit().snapshot;
    expect(snap.board).toEqual(svc.summary());
    expect(snap.board).toMatchObject({ rev: 1, syncing: false, counts: { todo: 0, doing: 0, review: 0, validation: 0, done: 0 } });
  });

  it('uma mudança no quadro vira um snapshot novo (onChange = markDirty), com o rev novo', async () => {
    const tmp = tempDir('habblaud-board-svc-');
    cleanups.push(tmp.cleanup);
    const late: { office?: Office } = {};
    const svc = createBoardService({ dataDir: tmp.dir, inDocker: false, onChange: () => late.office?.markDirty(), exec: noCli })!;
    cleanups.push(() => svc.close());
    const office = new Office({ ...officeDeps, board: () => svc.summary() });
    late.office = office;
    await svc.ready;
    svc.tick();
    const first = office.commit().snapshot;
    // Nada mudou: o escritório não monta outro snapshot.
    svc.tick();
    expect(office.commit().snapshot.rev).toBe(first.rev);

    insertItem(svc.ctx, { id: 'ado:1', sourceStatus: 'review' });
    svc.tick();
    const next = office.commit().snapshot;
    expect(next.rev).toBeGreaterThan(first.rev);
    expect(next.board!.rev).toBe(first.board!.rev + 1);
    expect(next.board!.counts.review).toBe(1);
    // Nada do quadro entra nos agentes.
    expect(next.agents).toEqual([]);
  });
});

describe('/api/board no http/app.ts', () => {
  /** O app do servidor com o guard, como no server/index.ts. `x-test-remote: 1` faz as vezes da porta do celular. */
  async function app(svc: BoardService | undefined) {
    const tmp = tempDir('habblaud-board-app-');
    const late: { office?: Office } = {};
    const accounts = new AccountsService({ dirs: [], home: tmp.dir, env: {}, onChange: () => late.office?.markDirty() });
    const office = new Office({ ...officeDeps, accounts: (s) => accounts.list(s), board: svc ? () => svc.summary() : undefined });
    late.office = office;
    const hub = new Hub(office, { throttleMs: 10 });
    hub.start();
    const api = createApiHandler({
      office,
      hub,
      accounts,
      sources: () => [],
      version: 't',
      inDocker: false,
      remote: { is: (req) => req.headers['x-test-remote'] === '1', allows: () => false },
      board: svc?.routes,
    });
    const guard = createRequestGuard({ allowedHosts: new Set(['habblaud.lan']) });
    const server = http.createServer((req, res) => {
      if (guard(req, res)) return;
      if (!api(req, res, new URL(req.url ?? '/', 'http://x'))) res.writeHead(404).end();
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const port = (server.address() as AddressInfo).port;
    cleanups.push(async () => {
      hub.stop();
      await new Promise<void>((ok) => {
        server.closeAllConnections();
        server.close(() => ok());
      });
      tmp.cleanup();
    });
    /** Requisição crua (o fetch não deixa trocar o cabeçalho Host). */
    return (method: string, path: string, opts: { host?: string; remote?: boolean; body?: unknown; headers?: Record<string, string> } = {}): Promise<{ status: number; body: Record<string, unknown>; text: string }> =>
      new Promise((ok, fail) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port,
            path,
            method,
            headers: {
              Host: opts.host ?? `localhost:${port}`,
              ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
              ...(opts.remote ? { 'x-test-remote': '1' } : {}),
              ...opts.headers,
            },
          },
          (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (c: string) => (text += c));
            res.on('end', () => {
              let body: Record<string, unknown> = {};
              try {
                body = JSON.parse(text) as Record<string, unknown>;
              } catch {
                /* texto puro (o guard) */
              }
              ok({ status: res.statusCode ?? 0, body, text });
            });
          },
        );
        req.on('error', fail);
        req.end(opts.body === undefined ? undefined : JSON.stringify(opts.body));
      });
  }

  it('sem o quadro (HABBLAUD_BOARD=0): as rotas respondem 404 e o snapshot fica sem `board`', async () => {
    const call = await app(undefined);
    for (const [method, path] of [
      ['GET', '/api/board'],
      ['GET', '/api/board/items'],
      ['POST', '/api/board/sync'],
      ['PUT', '/api/board/items/ado%3A1/agent'],
      ['GET', '/api/board/plugins/horas/client.js'],
    ] as const) {
      expect(await call(method, path, { body: method === 'GET' ? undefined : {} }), `${method} ${path}`).toMatchObject({ status: 404, body: { error: 'rota desconhecida' } });
    }
    const snap = (await call('GET', '/api/snapshot')).body as unknown as OfficeSnapshot;
    expect(snap.rev).toBeGreaterThan(0);
    expect('board' in snap).toBe(false);
    // Um caminho só parecido não é do quadro.
    expect((await call('GET', '/api/boardx')).status).toBe(404);
  });

  it('com o quadro: a página local lê e escreve; a Iris passa pelo loopback; o snapshot leva o resumo', async () => {
    const { svc } = start();
    await svc.ready;
    insertItem(svc.ctx, { id: 'ado:1' });
    svc.tick();
    const call = await app(svc);
    const id = encodeURIComponent('ado:1');

    for (const host of [undefined, '127.0.0.1:4747', '[::1]:4747', 'habblaud.localhost']) {
      expect((await call('GET', '/api/board/items', { host })).status, String(host)).toBe(200);
    }
    expect((await call('PATCH', `/api/board/items/${id}`, { body: { pinned: true } })).status).toBe(200);
    expect((await call('PUT', `/api/board/items/${id}/agent`, { body: { status: 'working', title: 'Corrigindo', taskId: 't-1', updatedAt: '2026-03-20T11:00:00Z' } })).status).toBe(200);
    expect((await call('GET', `/api/board/items/${id}/notes`)).status).toBe(200);
    expect((await call('POST', '/api/board/sync', { body: {} })).status).toBe(200);
    expect((await call('GET', '/api/board/nada')).status).toBe(404);

    svc.tick();
    const snap = (await call('GET', '/api/snapshot')).body as unknown as OfficeSnapshot;
    expect(snap.board).toMatchObject({ rev: svc.summary().rev, counts: { doing: 1 }, lobby: [{ id: 'ado:1', claude: 'working' }] });
  });

  it('na porta local, um Host que não é local não lê nem escreve (rede, nome liberado, DNS rebinding)', async () => {
    const { svc } = start();
    await svc.ready;
    insertItem(svc.ctx, { id: 'ado:1' });
    const call = await app(svc);
    const id = encodeURIComponent('ado:1');
    for (const host of ['192.168.0.10:4747', 'habblaud.lan', '10.0.0.5']) {
      expect(await call('GET', '/api/board/items', { host }), host).toMatchObject({ status: 403, body: { error: expect.stringContaining('o quadro só abre pelo próprio computador') as unknown as string } });
      expect((await call('GET', '/api/board/plugins/horas/client.js', { host })).status, host).toBe(403);
      expect((await call('PATCH', `/api/board/items/${id}`, { host, body: { pinned: true } })).status, host).toBe(403);
      expect((await call('POST', '/api/board/sync', { host, body: {} })).status, host).toBe(403);
      expect((await call('PUT', `/api/board/items/${id}/agent`, { host, body: {} })).status, host).toBe(403);
      // O resto do escritório continua à vista por esse Host, como no original.
      expect((await call('GET', '/api/snapshot', { host })).status, host).toBe(200);
    }
    // Um nome que nem o guard aceita para antes, com o texto dele.
    const rebinding = await call('GET', '/api/board/items', { host: 'atacante.example' });
    expect(rebinding.status).toBe(403);
    expect(rebinding.text).toMatch(/Host não permitido/);
    expect(svc.ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM item_local')!.n).toBe(0);
  });

  it('pela porta do celular (com login): lê e sincroniza; não muda nada e não chega às rotas da Iris, nem com Host local', async () => {
    const { svc } = start();
    await svc.ready;
    insertItem(svc.ctx, { id: 'ado:1' });
    const call = await app(svc);
    const id = encodeURIComponent('ado:1');
    for (const host of ['192.168.0.10:4748', 'localhost:4748']) {
      const remote = { remote: true, host };
      expect((await call('GET', '/api/board/items', remote)).status, host).toBe(200);
      expect((await call('GET', `/api/board/items/${id}`, remote)).status, host).toBe(200);
      expect((await call('GET', '/api/board/sync/status', remote)).status, host).toBe(200);
      expect((await call('POST', '/api/board/sync', { ...remote, body: {} })).status, host).toBe(200);
      expect((await call('PATCH', `/api/board/items/${id}`, { ...remote, body: { pinned: true } })).status, host).toBe(403);
      expect((await call('POST', '/api/board/local-cards', { ...remote, body: { title: 'x' } })).status, host).toBe(403);
      expect((await call('PUT', '/api/board/settings', { ...remote, body: { autoSync: false } })).status, host).toBe(403);
      expect((await call('PUT', `/api/board/items/${id}/agent`, { ...remote, body: {} })).status, host).toBe(403);
      expect((await call('GET', '/api/board/notes/queue', remote)).status, host).toBe(403);
      expect((await call('POST', '/api/board/import', { ...remote, body: { file: 'x.db' } })).status, host).toBe(403);
    }
    expect(svc.ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM item_local')!.n).toBe(0);
  });

  it('a barreira de sempre continua na frente: escrita sem JSON é 415 e de outra origem é 403', async () => {
    const { svc } = start();
    await svc.ready;
    insertItem(svc.ctx, { id: 'ado:1' });
    const call = await app(svc);
    const id = encodeURIComponent('ado:1');
    expect((await call('PATCH', `/api/board/items/${id}`, { body: { pinned: true }, headers: { 'Content-Type': 'text/plain' } })).status).toBe(415);
    expect((await call('DELETE', `/api/board/items/${id}/agent`, { headers: { 'Content-Type': 'text/plain' } })).status).toBe(415);
    expect((await call('POST', '/api/board/sync', { body: {}, headers: { Origin: 'https://atacante.example' } })).status).toBe(403);
    expect((await call('PATCH', `/api/board/items/${id}`, { body: { pinned: true }, headers: { Origin: 'null' } })).status).toBe(403);
    expect(svc.ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM item_local')!.n).toBe(0);
    // A origem aceita é a do próprio Host (porta inclusive): outra porta do loopback só passa no modo dev.
    expect((await call('PATCH', `/api/board/items/${id}`, { host: 'localhost:4747', body: { pinned: true }, headers: { Origin: 'http://localhost:4747' } })).status).toBe(200);
  });
});
