// Fork (Board): quem carrega os plugins do quadro, com plugins de mentira numa pasta temporária.
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PluginResponse } from '../../shared/board-plugin';
import { tempDir } from '../test/fixtures';
import { getBoardCards } from './board';
import { assertPluginMigration, createPluginHost, pluginsDir, readManifest, splitSql, tablePrefix, type PluginHost } from './plugins';
import { createBoardScheduler } from './scheduler';
import { createBoardSync } from './sync-service';
import { createTestCtx, type TestCtx } from './test-ctx';
import { insertItem } from './test-items';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

interface PluginFiles {
  manifest?: Record<string, unknown> | string;
  server?: string;
  client?: string;
}

let stamp = 1_700_000_000;

/** Grava (ou regrava) a pasta de um plugin. Cada gravação ganha uma data de arquivo nova, para o host notar. */
function writePlugin(dataDir: string, id: string, files: PluginFiles): string {
  const dir = join(pluginsDir(dataDir), id);
  mkdirSync(dir, { recursive: true });
  const put = (name: string, text: string) => {
    writeFileSync(join(dir, name), text);
    stamp += 10;
    utimesSync(join(dir, name), stamp, stamp);
  };
  const manifest = files.manifest ?? { id, name: `Plugin ${id}`, version: '1.0.0', server: 'server.mjs', ...(files.client ? { client: 'client.mjs' } : {}) };
  put('plugin.json', typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  if (files.server !== undefined) put('server.mjs', files.server);
  if (files.client !== undefined) put('client.mjs', files.client);
  return dir;
}

function setup(config: Record<string, unknown> = {}) {
  const tmp = tempDir('habblaud-board-plugins-');
  cleanups.push(tmp.cleanup);
  const ctx: TestCtx = createTestCtx({ config });
  ctx.dataDir = tmp.dir;
  const sync = createBoardSync(ctx);
  const scheduler = createBoardScheduler(ctx, sync);
  let changes = 0;
  const host: PluginHost = createPluginHost({ ctx, sync, scheduler, onChange: () => changes++ });
  cleanups.push(() => {
    host.dispose();
    scheduler.stop();
    ctx.db.close();
  });
  return { ctx, sync, scheduler, host, dataDir: tmp.dir, changes: () => changes };
}

const enabled = (...ids: string[]) => ({ plugins: Object.fromEntries(ids.map((id) => [id, { enabled: true }])) });

// Um plugin que roda no banco o que a rota pede: é por ele que os testes chegam ao `ctx.db` do plugin.
const SQL_PLUGIN = `
export default (ctx) => ({
  migrations: ['CREATE TABLE p_sql_notas (id INTEGER PRIMARY KEY, texto TEXT NOT NULL)'],
  route(req) {
    try {
      return { json: { out: ctx.db[req.body.fn](req.body.sql, ...(req.body.params ?? [])) } };
    } catch (err) {
      return { status: 400, json: { error: err.message } };
    }
  },
});
`;

describe('assertPluginMigration', () => {
  const ok = (sql: string, id = 'horas') => expect(() => assertPluginMigration(id, sql)).not.toThrow();
  const blocked = (sql: string, why: RegExp, id = 'horas') => expect(() => assertPluginMigration(id, sql)).toThrow(why);

  it('o prefixo das tabelas troca o hífen do id por _', () => {
    expect(tablePrefix('horas')).toBe('p_horas_');
    expect(tablePrefix('meu-plugin')).toBe('p_meu_plugin_');
  });

  it('aceita DDL e escrita nas tabelas e índices do plugin', () => {
    ok('CREATE TABLE p_horas_lancamentos (id INTEGER PRIMARY KEY, minutos INTEGER NOT NULL)');
    ok('CREATE TABLE IF NOT EXISTS "p_horas_dias" (dia TEXT PRIMARY KEY)');
    ok('CREATE UNIQUE INDEX IF NOT EXISTS p_horas_dia_idx ON p_horas_lancamentos (id)');
    ok('ALTER TABLE p_horas_lancamentos ADD COLUMN nota TEXT');
    ok("INSERT INTO p_horas_dias (dia) VALUES ('2026-03-01')");
    ok('INSERT OR REPLACE INTO p_horas_dias (dia) SELECT substr(updated_at, 1, 10) FROM items');
    ok('UPDATE p_horas_lancamentos SET minutos = 0');
    ok('DELETE FROM p_horas_dias');
    ok('DROP TABLE IF EXISTS p_horas_dias');
    ok('DROP INDEX p_horas_dia_idx');
    ok('CREATE TABLE p_meu_plugin_a (id INTEGER)', 'meu-plugin');
  });

  it('vários comandos e comentários: cada comando é conferido', () => {
    ok(`
      -- a tabela dos lançamentos; DROP TABLE items
      CREATE TABLE p_horas_a (id INTEGER);
      /* e o índice dela:
         DELETE FROM items */
      CREATE INDEX p_horas_a_idx ON p_horas_a (id);
    `);
    expect(splitSql('SELECT 1; -- fim\n ; SELECT 2;')).toEqual(['SELECT 1', 'SELECT 2']);
    blocked('CREATE TABLE p_horas_a (id INTEGER); DROP TABLE items;', /"items" tem que começar com p_horas_/);
  });

  it('recusa o que mexe fora das tabelas do plugin', () => {
    blocked('CREATE TABLE cards_extra (id INTEGER)', /tem que começar com p_horas_/);
    blocked('DROP TABLE items', /tem que começar com p_horas_/);
    blocked('ALTER TABLE items ADD COLUMN x TEXT', /tem que começar com p_horas_/);
    blocked("UPDATE items SET title = 'x'", /tem que começar com p_horas_/);
    blocked('DELETE FROM item_local', /tem que começar com p_horas_/);
    blocked('INSERT INTO app_settings (key, value) VALUES (1, 2)', /tem que começar com p_horas_/);
    blocked('CREATE TABLE main.p_horas_a (id INTEGER)', /tem que começar com p_horas_/);
    // Outro plugin não é "meu".
    blocked('CREATE TABLE p_outro_a (id INTEGER)', /tem que começar com p_horas_/);
    blocked('CREATE TABLE p_horas_a (id INTEGER)', /tem que começar com p_horasx_/, 'horasx');
  });

  it('recusa índice do plugin sobre tabela do núcleo', () => {
    blocked('CREATE INDEX p_horas_items_idx ON items (title)', /índice sobre "items"/);
  });

  it('recusa o que não é DDL nem escrita em tabela', () => {
    for (const sql of [
      'PRAGMA foreign_keys = OFF',
      "ATTACH DATABASE 'outro.db' AS o",
      'CREATE TRIGGER p_horas_t AFTER INSERT ON p_horas_a BEGIN DELETE FROM items',
      'CREATE VIEW p_horas_v AS SELECT * FROM items',
      'CREATE TEMP TABLE p_horas_t (id INTEGER)',
      'VACUUM',
      'SELECT 1',
      'WITH x AS (SELECT 1) DELETE FROM items',
    ]) {
      blocked(sql, /comando não permitido/);
    }
  });
});

describe('readManifest', () => {
  const dirWith = (manifest: Record<string, unknown> | string, folder = 'horas') => {
    const tmp = tempDir('habblaud-board-manifest-');
    cleanups.push(tmp.cleanup);
    return writePlugin(tmp.dir, folder, { manifest });
  };

  it('lê o plugin.json (com BOM) e preenche o que falta', () => {
    expect(readManifest(dirWith({ id: 'horas', name: '  Horas  ', version: '2.1.0', api: 1, server: 'server.mjs', client: 'client.mjs' }), 'horas')).toEqual({
      id: 'horas',
      name: 'Horas',
      version: '2.1.0',
      api: 1,
      server: 'server.mjs',
      client: 'client.mjs',
    });
    expect(readManifest(dirWith(`﻿${JSON.stringify({ id: 'horas' })}`), 'horas')).toEqual({ id: 'horas', name: 'horas', version: '0.0.0', api: undefined, server: undefined, client: undefined });
  });

  it('recusa id inválido ou diferente do nome da pasta', () => {
    expect(() => readManifest(dirWith({ id: 'Horas' }, 'Horas'), 'Horas')).toThrow(/id inválido/);
    expect(() => readManifest(dirWith({ name: 'sem id' }), 'horas')).toThrow(/id inválido/);
    expect(() => readManifest(dirWith({ id: 'outro' }), 'horas')).toThrow(/tem que ser o nome da pasta/);
  });

  it('recusa arquivo fora da pasta, API mais nova e JSON torto', () => {
    expect(() => readManifest(dirWith({ id: 'horas', server: '../server.mjs' }), 'horas')).toThrow(/server tem que ser um arquivo/);
    expect(() => readManifest(dirWith({ id: 'horas', client: 'sub/client.mjs' }), 'horas')).toThrow(/client tem que ser um arquivo/);
    expect(() => readManifest(dirWith({ id: 'horas', server: 'server.ts' }), 'horas')).toThrow(/server tem que ser um arquivo/);
    expect(() => readManifest(dirWith({ id: 'horas', api: 99 }), 'horas')).toThrow(/feito para a API 99/);
    expect(() => readManifest(dirWith('{ id: horas'), 'horas')).toThrow();
  });
});

describe('createPluginHost', () => {
  it('sem a pasta de plugins: nada carregado, e avisa a mudança', async () => {
    const { host, changes } = setup();
    await host.load();
    expect(host.info()).toEqual([]);
    expect(host.rev()).toBe('');
    expect(host.cardExtras([])).toEqual({});
    expect(await host.route('horas', { method: 'GET', path: '/', query: new URLSearchParams(), body: undefined, remote: false })).toBeUndefined();
    expect(changes()).toBe(1);
  });

  it('só carrega o plugin ligado no board.json; o desligado aparece na lista sem rodar', async () => {
    const { host, dataDir, ctx } = setup(enabled('ligado'));
    writePlugin(dataDir, 'ligado', { server: 'export default () => ({ cardExtras: () => ({}) });', client: 'export default () => ({});' });
    writePlugin(dataDir, 'parado', { server: 'throw new Error("não devia rodar");', client: 'export default () => ({});' });
    await host.load();
    expect(host.info()).toMatchObject([
      { id: 'ligado', name: 'Plugin ligado', version: '1.0.0', enabled: true, client: true },
      { id: 'parado', enabled: false, client: false },
    ]);
    expect(host.info().every((p) => !p.error)).toBe(true);
    expect(host.clientFile('ligado')).toBe(join(pluginsDir(dataDir), 'ligado', 'client.mjs'));
    expect(host.clientFile('parado')).toBeUndefined();
    expect(host.clientFile('nao-existe')).toBeUndefined();
    expect(ctx.logs).toEqual([]);
  });

  it('migrações: rodam uma vez, em ordem, e as novas entram no próximo carregamento', async () => {
    const { host, dataDir, ctx } = setup(enabled('horas'));
    const server = (migrations: string[]) => `export default () => ({ migrations: ${JSON.stringify(migrations)} });`;
    const first = ['CREATE TABLE p_horas_a (id INTEGER PRIMARY KEY, n INTEGER); INSERT INTO p_horas_a (n) VALUES (1);'];
    writePlugin(dataDir, 'horas', { server: server(first) });
    await host.load();
    expect(host.info()[0]).toMatchObject({ id: 'horas', enabled: true });
    expect(ctx.db.all('SELECT n FROM p_horas_a')).toEqual([{ n: 1 }]);
    expect(ctx.db.get('SELECT applied FROM plugin_migrations WHERE plugin = ?', 'horas')).toEqual({ applied: 1 });

    // Recarregar não roda a primeira de novo (o INSERT repetiria a linha); a segunda entra.
    writePlugin(dataDir, 'horas', { server: server([...first, 'ALTER TABLE p_horas_a ADD COLUMN nota TEXT']) });
    await host.refresh();
    expect(ctx.db.all('SELECT n, nota FROM p_horas_a')).toEqual([{ n: 1, nota: null }]);
    expect(ctx.db.get('SELECT applied FROM plugin_migrations WHERE plugin = ?', 'horas')).toEqual({ applied: 2 });
  });

  it('migração que mexe fora das tabelas do plugin: o plugin fica de fora, com o erro à vista, e nada é gravado', async () => {
    const { host, dataDir, ctx } = setup(enabled('ruim'));
    insertItem(ctx, { id: 'ado:1' });
    writePlugin(dataDir, 'ruim', {
      server: `export default () => ({
        migrations: ['CREATE TABLE p_ruim_a (id INTEGER)', 'DELETE FROM items'],
        syncSources: [{ id: 'x', label: 'X', interval: { default: 60, min: 60, max: 60 }, timeoutMs: 1000, run: async () => ({ ok: true }) }],
      });`,
    });
    await host.load();
    const [info] = host.info();
    expect(info).toMatchObject({ id: 'ruim', enabled: false, client: false });
    expect(info!.error).toMatch(/"items" tem que começar com p_ruim_/);
    expect(ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM items')!.n).toBe(1);
    expect(ctx.logs.some((l) => l.startsWith('warn: Quadro: o plugin ruim não carregou'))).toBe(true);
  });

  it('o banco do plugin: lê tudo, só escreve nas tabelas p_<id>_*', async () => {
    const { host, dataDir, ctx } = setup(enabled('sql'));
    insertItem(ctx, { id: 'ado:1', title: 'Card do núcleo' });
    writePlugin(dataDir, 'sql', { server: SQL_PLUGIN });
    await host.load();
    expect(host.info()[0]).toMatchObject({ id: 'sql', enabled: true });
    const call = async (fn: 'all' | 'get' | 'run', sql: string, params: unknown[] = []): Promise<PluginResponse> =>
      (await host.route('sql', { method: 'POST', path: '/', query: new URLSearchParams(), body: { fn, sql, params }, remote: false }))!;

    expect(await call('run', 'INSERT INTO p_sql_notas (texto) VALUES (?)', ['oi'])).toEqual({ json: { out: { changes: 1 } } });
    expect(await call('all', 'SELECT texto FROM p_sql_notas')).toEqual({ json: { out: [{ texto: 'oi' }] } });
    expect(await call('get', 'SELECT title FROM items WHERE id = ?', ['ado:1'])).toEqual({ json: { out: { title: 'Card do núcleo' } } });
    expect(await call('all', 'WITH t AS (SELECT texto FROM p_sql_notas) SELECT texto FROM t')).toEqual({ json: { out: [{ texto: 'oi' }] } });
    // Funções e colunas com nome parecido com comando não atrapalham a leitura.
    expect(await call('get', "SELECT replace(title, 'núcleo', 'update') AS t, updated_at FROM items")).toMatchObject({ json: { out: { t: 'Card do update' } } });

    const refused = async (fn: 'all' | 'get' | 'run', sql: string, why: RegExp) => {
      const r = await call(fn, sql);
      expect(r.status, sql).toBe(400);
      expect((r.json as { error: string }).error).toMatch(why);
    };
    await refused('run', "UPDATE items SET title = 'x'", /escrita só nas tabelas p_sql_\*/);
    await refused('run', 'DELETE FROM item_local', /escrita só nas tabelas p_sql_\*/);
    await refused('run', "INSERT INTO app_settings (key, value) VALUES ('autoSync', 'false')", /escrita só nas tabelas p_sql_\*/);
    await refused('run', "INSERT INTO p_sql_notas (texto) VALUES ('a'); DELETE FROM items", /run só aceita um INSERT, UPDATE ou DELETE/);
    await refused('run', 'DROP TABLE items', /run só aceita/);
    await refused('run', 'SELECT 1', /run só aceita/);
    await refused('all', 'DELETE FROM items', /all\/get só aceitam um SELECT/);
    await refused('get', 'SELECT 1; DELETE FROM items', /all\/get só aceitam um SELECT/);
    // Um WITH pode terminar em escrita: não passa como leitura.
    await refused('all', 'WITH t AS (SELECT 1) DELETE FROM items', /all\/get só aceitam um SELECT/);
    await refused('get', "WITH t AS (SELECT 1) UPDATE items SET title = 'x'", /all\/get só aceitam um SELECT/);
    await refused('all', 'WITH t AS (SELECT id FROM items) INSERT INTO item_local (item_id) SELECT id FROM t', /all\/get só aceitam um SELECT/);
    // Nem com o comando escondido entre uma aspa num comentário e outra mais adiante.
    await refused('all', "WITH t AS (SELECT 1) /* ' */ DELETE FROM items /* ' */", /all\/get só aceitam um SELECT/);
    await refused('all', `WITH t AS (SELECT 1 AS "a'b") DELETE FROM items WHERE id <> "c'd"`, /all\/get só aceitam um SELECT/);
    // Um texto que só fala de escrita continua sendo leitura.
    expect(await call('get', "SELECT 'delete from items, update x' AS t -- insert into items")).toEqual({ json: { out: { t: 'delete from items, update x' } } });
    expect(ctx.db.get('SELECT title FROM items WHERE id = ?', 'ado:1')).toEqual({ title: 'Card do núcleo' });
    expect(ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM item_local')!.n).toBe(0);
  });

  it('um plugin que lança nunca derruba cardExtras, mrExtras nem o quadro', async () => {
    const { host, dataDir, ctx } = setup(enabled('bom', 'quebrado'));
    insertItem(ctx, { id: 'ado:1' });
    writePlugin(dataDir, 'bom', { server: 'export default () => ({ cardExtras: (cards) => Object.fromEntries(cards.map((c) => [c.id, { horas: 2 }])), mrExtras: () => ({ "mr:1": 1 }) });' });
    writePlugin(dataDir, 'quebrado', { server: 'export default () => ({ cardExtras() { throw new Error("explodiu"); }, mrExtras() { throw new Error("explodiu"); } });' });
    await host.load();

    const board = getBoardCards(ctx, host.cardExtras);
    expect(board.cards.map((c) => [c.id, c.plugins])).toEqual([['ado:1', { bom: { horas: 2 } }]]);
    expect(host.cardExtras(board.cards)).toEqual({ bom: { 'ado:1': { horas: 2 } } });
    expect(host.mrExtras([])).toEqual({ bom: { 'mr:1': 1 } });
    expect(ctx.logs.filter((l) => /plugin quebrado falhou ao montar os dados: explodiu/.test(l)).length).toBeGreaterThan(0);
  });

  it('plugin que não carrega (sem export default, fábrica que lança) fica com o erro e não atrapalha os outros', async () => {
    const { host, dataDir } = setup(enabled('bom', 'sem-fabrica', 'lanca'));
    writePlugin(dataDir, 'bom', { server: 'export default () => ({ route: () => ({ json: { ok: true } }) });' });
    writePlugin(dataDir, 'sem-fabrica', { server: 'export const x = 1;' });
    writePlugin(dataDir, 'lanca', { server: 'export default () => { throw new Error("config faltando"); };' });
    writePlugin(dataDir, 'torto', { manifest: '{ nada' });
    await host.load();
    const byId = Object.fromEntries(host.info().map((p) => [p.id, p]));
    expect(byId.bom).toMatchObject({ enabled: true });
    expect(byId['sem-fabrica']!.error).toMatch(/sem export default/);
    expect(byId.lanca!.error).toMatch(/config faltando/);
    expect(byId.torto).toMatchObject({ enabled: false });
    expect(byId.torto!.error).toBeTruthy();
    const req = { method: 'GET', path: '/', query: new URLSearchParams(), body: undefined, remote: false };
    expect(await host.route('bom', req)).toEqual({ json: { ok: true } });
    expect(await host.route('lanca', req)).toBeUndefined();
  });

  it('recarrega quando um arquivo muda; desligado no board.json, sai (fontes de sync e tarefas junto)', async () => {
    const { host, dataDir, ctx, sync, scheduler, changes } = setup(enabled('horas'));
    const server = (version: number) => `
      export default (ctx) => ({
        syncSources: [{ id: 'horas', label: 'Horas v${version}', interval: { default: 3600, min: 60, max: 86400 }, timeoutMs: 5000, run: async () => ({ ok: true, count: ${version} }) }],
        jobs: [{ id: 'conferir', label: 'Conferir', interval: { default: 600, min: 60, max: 3600 }, run: async () => {} }],
        route: () => ({ json: { version: ${version}, opcao: ctx.config.opcao ?? null } }),
      });`;
    const req = { method: 'GET', path: '/', query: new URLSearchParams(), body: undefined, remote: false };
    writePlugin(dataDir, 'horas', { server: server(1) });
    await host.load();
    expect(await host.route('horas', req)).toEqual({ json: { version: 1, opcao: null } });
    expect(sync.status().sources.map((s) => [s.id, s.label])).toEqual([['p:horas:horas', 'Horas v1']]);
    expect(scheduler.intervals().map((i) => i.key)).toEqual(['cards', 'openMrs', 'p:horas:horas', 'job:horas:conferir']);
    const rev1 = host.rev();
    const seen = changes();

    // Nada mudou: refresh não recarrega.
    await host.refresh();
    expect(changes()).toBe(seen);

    writePlugin(dataDir, 'horas', { server: server(2) });
    await host.refresh();
    expect(await host.route('horas', req)).toEqual({ json: { version: 2, opcao: null } });
    expect(sync.status().sources.map((s) => s.label)).toEqual(['Horas v2']);
    expect(host.rev()).not.toBe(rev1);
    expect(changes()).toBe(seen + 1);
    expect((await sync.request(['p:horas:horas'])).sources['p:horas:horas']).toMatchObject({ ok: true, changed: 2 });
    expect(ctx.db.get('SELECT source, origin, ok, count FROM sync_runs')).toEqual({ source: 'p:horas:horas', origin: 'horas', ok: 1, count: 2 });

    // A seção do plugin no board.json mudou: recarrega com a configuração nova.
    ctx.setConfig({ plugins: { horas: { enabled: true, opcao: 7 } } });
    await host.refresh();
    expect(await host.route('horas', req)).toEqual({ json: { version: 2, opcao: 7 } });

    ctx.setConfig({ plugins: { horas: { enabled: false } } });
    await host.refresh();
    expect(host.info()).toMatchObject([{ id: 'horas', enabled: false }]);
    expect(await host.route('horas', req)).toBeUndefined();
    expect(sync.status().sources).toEqual([]);
    expect(scheduler.intervals().map((i) => i.key)).toEqual(['cards', 'openMrs']);

    // A pasta apagada some da lista.
    rmSync(join(pluginsDir(dataDir), 'horas'), { recursive: true, force: true });
    await host.refresh();
    expect(host.info()).toEqual([]);
  });

  it('dispose chama o dispose de cada plugin, e o que lança não impede os outros', async () => {
    const { host, dataDir, ctx } = setup(enabled('a', 'b'));
    writePlugin(dataDir, 'a', { server: 'export default (ctx) => ({ dispose() { throw new Error("no fim"); } });' });
    writePlugin(dataDir, 'b', { server: 'export default (ctx) => ({ dispose() { ctx.state.set("fechou", true); } });' });
    await host.load();
    host.dispose();
    expect(ctx.db.get('SELECT value FROM plugin_state WHERE plugin = ? AND key = ?', 'b', 'fechou')).toEqual({ value: 'true' });
    expect(ctx.logs.some((l) => /plugin a falhou ao desligar: no fim/.test(l))).toBe(true);
    expect(host.info()).toEqual([]);
  });
});
