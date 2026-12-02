// Fork (Board): a importação do banco do My Workflow. O banco de origem é montado aqui com o DDL do My Workflow e
// dados fictícios.
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { getBoardCards } from './board';
import { getItem } from './cards';
import { BoardError } from './ctx';
import { loadSqlite } from './db';
import { importFromMyWorkflow } from './import-mw';
import { getCardNotes } from './notes';
import { createTestCtx, type TestCtx } from './test-ctx';
import { insertItem } from './test-items';

const dir = mkdtempSync(join(tmpdir(), 'board-import-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// As tabelas como o My Workflow as criou (migrações do Drizzle), inclusive as que não são importadas.
const MW_DDL = `
CREATE TABLE "app_settings" ("key" text PRIMARY KEY NOT NULL, "value" text NOT NULL);
CREATE TABLE "azure_repos" ("id" text PRIMARY KEY NOT NULL, "org" text NOT NULL, "project" text NOT NULL, "name" text NOT NULL, "remote_key" text NOT NULL, "fetched_at" text NOT NULL);
CREATE TABLE "items" (
  "id" text PRIMARY KEY NOT NULL, "source" text NOT NULL, "origin" text NOT NULL, "ref" text NOT NULL, "title" text NOT NULL, "url" text NOT NULL,
  "project" text NOT NULL, "project_short" text NOT NULL, "roles" text NOT NULL, "type" text NOT NULL, "source_state" text NOT NULL,
  "source_status" text NOT NULL, "source_status_mapped" integer NOT NULL, "priority" integer, "tags" text NOT NULL, "iteration" text,
  "checklist_done" integer, "checklist_total" integer, "created_at" text NOT NULL, "updated_at" text NOT NULL, "raw" text,
  "first_seen_at" text NOT NULL, "synced_at" text NOT NULL, "missing_since" text
, "linked_repo_ids" text, "links_checked_for" text, "context" integer DEFAULT false NOT NULL, "parent_id" text);
CREATE TABLE "item_local" (
  "item_id" text PRIMARY KEY NOT NULL, "pinned" integer DEFAULT false NOT NULL, "hidden" integer DEFAULT false NOT NULL, "note" text,
  "manual_status" text, "manual_status_at" text, "repo_folder" text, "agent" text, "agent_cleared_at" text, "agent_repo_folder" text,
  "notes_inbox" text, "analysis" text,
  FOREIGN KEY ("item_id") REFERENCES "items"("id") ON UPDATE no action ON DELETE cascade
);
CREATE TABLE "item_source_cache" (
  "item_id" text PRIMARY KEY NOT NULL, "fetched_for" text NOT NULL, "fetched_at" text NOT NULL, "details" text NOT NULL,
  FOREIGN KEY ("item_id") REFERENCES "items"("id") ON UPDATE no action ON DELETE cascade
);
CREATE TABLE "local_status_options" ("label" text PRIMARY KEY NOT NULL, "color" text NOT NULL, "position" integer NOT NULL);
CREATE TABLE "merge_requests" (
  "id" text PRIMARY KEY NOT NULL, "source" text NOT NULL, "origin" text NOT NULL, "ref" text NOT NULL, "title" text NOT NULL, "description" text,
  "url" text NOT NULL, "project" text NOT NULL, "repo" text NOT NULL, "status" text NOT NULL, "source_state" text NOT NULL, "draft" integer NOT NULL,
  "author" text NOT NULL, "roles" text NOT NULL, "reviewers" text NOT NULL, "source_branch" text NOT NULL, "target_branch" text NOT NULL,
  "merge_status" text, "links" text NOT NULL, "created_at" text NOT NULL, "updated_at" text NOT NULL, "closed_at" text, "synced_at" text NOT NULL
, "merge_commit" text);
CREATE TABLE "mr_comments_cache" ("mr_id" text PRIMARY KEY NOT NULL, "fetched_for" text NOT NULL, "fetched_at" text NOT NULL, "comments" text NOT NULL);
CREATE TABLE "mr_deliveries" (
  "mr_id" text PRIMARY KEY NOT NULL, "rule" text NOT NULL, "expected_branch" text NOT NULL, "state" text NOT NULL, "run_id" integer, "run_url" text,
  "run_result" text, "stage" text, "gitlab_url" text, "gitlab_project" text, "gitlab_iid" integer, "gitlab_target_branch" text,
  "gitlab_merged_at" text, "error" text, "updated_at" text NOT NULL
);
CREATE TABLE "repo_rules" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "source" text NOT NULL, "match" text NOT NULL, "folder" text NOT NULL, "position" integer NOT NULL);
CREATE TABLE "repos" ("folder" text PRIMARY KEY NOT NULL, "abs_path" text NOT NULL, "remote_url" text, "remote_key" text, "scanned_at" text NOT NULL);
CREATE TABLE "status_map" ("source" text NOT NULL, "source_state" text NOT NULL, "source_status" text NOT NULL, PRIMARY KEY("source", "source_state"));
CREATE TABLE "sync_runs" (
  "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "source" text NOT NULL, "origin" text NOT NULL, "started_at" text NOT NULL, "finished_at" text,
  "ok" integer, "error" text, "count" integer, "inserted" integer, "updated" integer, "missing" integer
);
CREATE TABLE "time_entries" (
  "id" text PRIMARY KEY NOT NULL, "item_id" text, "work_item_id" integer, "date" text NOT NULL, "start_time" text, "minutes" integer NOT NULL,
  "type" text, "notes" text, "synced_at" text NOT NULL
);
`;

const AT = '2026-03-01T12:00:00.000Z';
const BADGE = { status: 'working', title: 'Arrumar o script', taskId: 't1', updatedAt: '2026-03-02T10:00:00.000Z' };
const INBOX = [{ id: 'n1', at: '2026-03-02T11:00:00.000Z', source: 'agent', author: 'agente Bruno (scripts)', text: 'falta testar' }];

type Sql = string | number | null;

/** Um banco do My Workflow de mentira. `mutate` mexe nele antes de fechar (para os casos de banco velho ou quebrado). */
function fakeMyWorkflowDb(name: string, mutate?: (exec: (sql: string) => void) => void): string {
  const file = join(dir, name);
  const db = new (loadSqlite()!.DatabaseSync)(file);
  const run = (sql: string, ...params: Sql[]) => db.prepare(sql).run(...params);
  db.exec(MW_DDL);
  const item = (id: string, source: string, origin: string, ref: string, extra: { raw?: unknown; context?: number; parent?: string | null; roles?: string[] } = {}) =>
    run(
      `INSERT INTO items (id, source, origin, ref, title, url, project, project_short, roles, type, source_state, source_status, source_status_mapped,
         tags, created_at, updated_at, raw, first_seen_at, synced_at, linked_repo_ids, context, parent_id)
       VALUES (?, ?, ?, ?, ?, '', 'Loja', 'Loja', ?, 'Task', 'Active', 'doing', 1, '["urgente"]', ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, source, origin, ref, `Card ${ref}`, JSON.stringify(extra.roles ?? ['assignee']), AT, AT, extra.raw ? JSON.stringify(extra.raw) : null, AT, AT,
      source === 'azure' ? '["repo-1"]' : null, extra.context ?? 0, extra.parent ?? null,
    );
  item('ado:1', 'azure', 'acme', 'US#1', { roles: ['child', 'frontend'], raw: { fields: { 'System.Description': '<p>História</p>' } } });
  item('ado:2', 'azure', 'acme', 'TASK#2', { context: 1, parent: 'ado:1' });
  item('gitlab:gitlab.example.com:3', 'gitlab', 'gitlab.example.com', 'app#3');
  item('local:abc123', 'local', 'local', 'L-7', { raw: { createdBy: 'claude' } });

  run(
    `INSERT INTO item_local (item_id, pinned, hidden, note, manual_status, manual_status_at, repo_folder, agent, agent_cleared_at, agent_repo_folder, notes_inbox, analysis)
     VALUES ('local:abc123', 1, 0, 'Notas:\n- começou', NULL, NULL, NULL, ?, NULL, 'scripts', ?, ?)`,
    JSON.stringify(BADGE), JSON.stringify(INBOX), JSON.stringify({ status: 'pending', since: AT, reason: 'sem saldo' }),
  );
  run("INSERT INTO item_local (item_id, manual_status, manual_status_at, repo_folder) VALUES ('ado:1', 'Foco', ?, 'loja-web')", AT);
  run("INSERT INTO item_source_cache (item_id, fetched_for, fetched_at, details) VALUES ('ado:1', ?, ?, ?)", AT, AT, JSON.stringify({ title: 'Card US#1', comments: [], links: [], sections: [] }));
  // Linhas órfãs (o card delas já foi apagado): não podem entrar.
  db.exec('PRAGMA foreign_keys = OFF');
  run("INSERT INTO item_local (item_id, note) VALUES ('ado:999', 'órfã')");
  run("INSERT INTO item_source_cache (item_id, fetched_for, fetched_at, details) VALUES ('ado:999', ?, ?, '{}')", AT, AT);

  run("INSERT INTO mr_comments_cache (mr_id, fetched_for, fetched_at, comments) VALUES ('azure:acme:77', ?, ?, '[]')", AT, AT);
  run("INSERT INTO repos (folder, abs_path, remote_url, remote_key, scanned_at) VALUES ('loja-web', '/code/loja-web', NULL, 'azure/acme/loja/loja-web', ?)", AT);
  run("INSERT INTO repo_rules (id, source, match, folder, position) VALUES (9, 'any', '/painel/', 'loja-painel', 1), (4, 'azure', 'Busca', 'loja-web', 0)");
  run("INSERT INTO azure_repos (id, org, project, name, remote_key, fetched_at) VALUES ('repo-1', 'https://dev.azure.com/acme', 'Loja', 'loja-web', 'azure/acme/loja/loja-web', ?)", AT);
  run("INSERT INTO status_map (source, source_state, source_status) VALUES ('azure', 'active', 'doing'), ('gitlab', 'development::em revisão', 'review')");
  run(`INSERT INTO app_settings (key, value) VALUES ('autoSync', 'false'), ('syncIntervals', '{"cards":7200,"hours":3600,"pendingMr":120,"pipelines":20,"sobra":5}'), ('outraChave', '"x"')`);
  run(`INSERT INTO local_status_options (label, color, position) VALUES ('Foco', 'purple', 0), ('Bloqueado', 'red', 1), ('Aguardando terceiros', 'gold', 2),
       ('Quente', 'Volcano', 3), ('Sem cor', '#ff00ff', 4), ('Padrão', 'default', 5), ('Azulado', 'geekblue', 6)`);
  run(
    `INSERT INTO merge_requests (id, source, origin, ref, title, description, url, project, repo, status, source_state, draft, author, roles, reviewers,
       source_branch, target_branch, merge_status, links, created_at, updated_at, closed_at, synced_at, merge_commit)
     VALUES ('azure:acme:77', 'azure', 'acme', 'loja-web!77', 'Corrige o login', NULL, '', 'Loja', 'loja-web', 'merged', 'completed', 0, 'Ana Souza',
       '["author"]', '[]', 'fix/login', 'main', NULL, '[]', ?, ?, ?, ?, 'abc123')`,
    AT, AT, AT, AT,
  );
  // 205 rodadas de uma fonte (só as 200 últimas entram), 3 do TimeLog e 2 de MRs.
  const syncRun = (source: string, origin: string, minute: number) =>
    run('INSERT INTO sync_runs (source, origin, started_at, finished_at, ok, count) VALUES (?, ?, ?, ?, 1, ?)', source, origin, new Date(Date.parse(AT) + minute * 60_000).toISOString(), AT, minute);
  db.exec('BEGIN');
  for (let i = 0; i < 205; i++) syncRun('azure', 'acme', i);
  for (let i = 0; i < 3; i++) syncRun('timelog', 'acme', 1000 + i);
  for (let i = 0; i < 2; i++) syncRun('mr', 'azure:acme', 2000 + i);
  db.exec('COMMIT');
  // O que os plugins importam por conta própria.
  run("INSERT INTO time_entries (id, item_id, work_item_id, date, minutes, synced_at) VALUES ('h1', 'ado:1', 1, '2026-03-01', 60, ?)", AT);
  run("INSERT INTO mr_deliveries (mr_id, rule, expected_branch, state, updated_at) VALUES ('azure:acme:77', 'regra', 'main', 'delivered', ?)", AT);

  mutate?.((sql) => db.exec(sql));
  db.close();
  return file;
}

const thrown = (fn: () => unknown): BoardError => {
  try {
    fn();
  } catch (err) {
    if (err instanceof BoardError) return err;
    throw err;
  }
  throw new Error('não lançou');
};
const count = (ctx: TestCtx, table: string) => ctx.db.get<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)!.n;
const attached = (ctx: TestCtx) => ctx.db.all<{ name: string }>('SELECT name FROM pragma_database_list').map((r) => r.name);

const EXPECTED_TABLES = {
  items: 4,
  item_local: 2,
  item_source_cache: 1,
  mr_comments_cache: 1,
  repos: 1,
  azure_repos: 1,
  status_map: 2,
  merge_requests: 1,
  repo_rules: 2,
  local_status_options: 7,
  app_settings: 2,
  sync_runs: 205,
};

describe('importFromMyWorkflow', () => {
  const source = fakeMyWorkflowDb('workflow.db');

  it('copia os cards, os dados locais e as configurações para um quadro vazio', () => {
    const ctx = createTestCtx({ config: { reposRoot: '/code' }, now: new Date('2026-03-05T00:00:00.000Z') });
    // O que nasce com o quadro (mapa de status e opções padrão) dá lugar ao que vem; as outras preferências ficam.
    ctx.db.run("INSERT INTO status_map (source, source_state, source_status) VALUES ('azure', 'active', 'todo'), ('azure', 'new', 'todo')");
    ctx.db.run("INSERT INTO local_status_options (label, color, position) VALUES ('Foco', 'blue', 0)");
    ctx.db.run(`INSERT INTO app_settings (key, value) VALUES ('autoSync', 'true'), ('doQuadro', '1')`);

    const before = statSync(source).mtimeMs;
    expect(importFromMyWorkflow(ctx, source)).toEqual({ tables: EXPECTED_TABLES });
    // O banco de origem é solto no fim e não foi tocado.
    expect(attached(ctx)).toEqual(['main']);
    expect(statSync(source).mtimeMs).toBe(before);
    for (const [table, rows] of Object.entries(EXPECTED_TABLES)) {
      if (table !== 'app_settings') expect(count(ctx, table), table).toBe(rows);
    }

    // Os cards com tudo: papéis como estavam, o raw, o pai, o contexto.
    expect(getItem(ctx, 'ado:1')).toMatchObject({ ref: 'US#1', roles: ['child', 'frontend'], tags: ['urgente'], linkedRepoIds: ['repo-1'], sourceStatusMapped: true, raw: { fields: { 'System.Description': '<p>História</p>' } } });
    expect(getItem(ctx, 'ado:2')).toMatchObject({ context: true, parentId: 'ado:1' });
    // O card local mantém o id e a ref (as tarefas da Iris apontam para eles).
    expect(getItem(ctx, 'local:abc123')).toMatchObject({ ref: 'L-7', source: 'local', raw: { createdBy: 'claude' } });

    // Os dados locais: nota, selo, caixa, análise, fixado, status manual e pastas.
    expect(getCardNotes(ctx, 'local:abc123')).toEqual({
      id: 'local:abc123',
      ref: 'L-7',
      title: 'Card L-7',
      project: 'Loja',
      note: 'Notas:\n- começou',
      inbox: INBOX,
      analysis: { status: 'pending', since: AT, reason: 'sem saldo' },
    });
    const cards = new Map(getBoardCards(ctx).cards.map((c) => [c.id, c]));
    expect([...cards.keys()].sort()).toEqual(['ado:1', 'gitlab:gitlab.example.com:3', 'local:abc123']);
    expect(cards.get('local:abc123')).toMatchObject({ pinned: true, createdByClaude: true, inboxCount: 1, repoFolder: 'scripts', repoFolderSource: 'agent', local: { claude: 'working', agent: BADGE } });
    expect(cards.get('ado:1')).toMatchObject({ repoFolder: 'loja-web', repoFolderSource: 'manual', repoPath: '/code/loja-web', local: { manual: 'Foco' }, children: [{ id: 'ado:2' }] });
    expect(ctx.db.get('SELECT item_id FROM item_local WHERE item_id = ?', 'ado:999')).toBeUndefined();
    expect(ctx.db.get<{ details: string }>('SELECT details FROM item_source_cache WHERE item_id = ?', 'ado:1')?.details).toContain('Card US#1');

    // As regras de pasta na ordem delas, com ids novos.
    expect(ctx.db.all('SELECT source, match, folder, position FROM repo_rules ORDER BY id')).toEqual([
      { source: 'azure', match: 'Busca', folder: 'loja-web', position: 0 },
      { source: 'any', match: '/painel/', folder: 'loja-painel', position: 1 },
    ]);
    expect(ctx.db.all('SELECT source, source_state, source_status FROM status_map ORDER BY source')).toEqual([
      { source: 'azure', source_state: 'active', source_status: 'doing' },
      { source: 'gitlab', source_state: 'development::em revisão', source_status: 'review' },
    ]);
    expect(ctx.db.get('SELECT ref, status, merge_commit, roles FROM merge_requests')).toEqual({ ref: 'loja-web!77', status: 'merged', merge_commit: 'abc123', roles: '["author"]' });

    // As cores do antd viram as do quadro; o que não tem par vira "gray".
    expect(ctx.db.all('SELECT label, color FROM local_status_options ORDER BY position')).toEqual([
      { label: 'Foco', color: 'purple' },
      { label: 'Bloqueado', color: 'red' },
      { label: 'Aguardando terceiros', color: 'gold' },
      { label: 'Quente', color: 'orange' },
      { label: 'Sem cor', color: 'gray' },
      { label: 'Padrão', color: 'gray' },
      { label: 'Azulado', color: 'blue' },
    ]);

    // Só autoSync e syncIntervals, com as chaves dos intervalos trocadas pelas do quadro.
    const settings = new Map(ctx.db.all<{ key: string; value: string }>('SELECT key, value FROM app_settings').map((r) => [r.key, JSON.parse(r.value) as unknown]));
    expect([...settings.keys()].sort()).toEqual(['autoSync', 'doQuadro', 'syncIntervals']);
    expect(settings.get('autoSync')).toBe(false);
    expect(settings.get('syncIntervals')).toEqual({ cards: 7200, openMrs: 120, 'p:horas:horas': 3600, 'job:entrega:pipelines': 20 });

    // Só as últimas 200 rodadas de cada fonte/origem; "timelog" vira a fonte do plugin de horas.
    expect(ctx.db.all('SELECT source, origin, count(*) AS n, min(count) AS oldest FROM sync_runs GROUP BY source, origin ORDER BY source')).toEqual([
      { source: 'azure', origin: 'acme', n: 200, oldest: 5 },
      { source: 'mr', origin: 'azure:acme', n: 2, oldest: 2000 },
      { source: 'p:horas:horas', origin: 'acme', n: 3, oldest: 1000 },
    ]);
    // Na ordem em que aconteceram.
    const order = ctx.db.all<{ count: number }>('SELECT count FROM sync_runs ORDER BY id').map((r) => r.count);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // Horas e entregas não entram: os plugins importam as deles.
    expect(ctx.db.all("SELECT name FROM sqlite_master WHERE name IN ('time_entries', 'mr_deliveries')")).toEqual([]);
  });

  it('recusa (409) um quadro que já tem cards, sem mudar nada', () => {
    const ctx = createTestCtx();
    insertItem(ctx, { id: 'ado:50' });
    const err = thrown(() => importFromMyWorkflow(ctx, source));
    expect(err.status).toBe(409);
    expect(err.message).toContain('force');
    expect(count(ctx, 'items')).toBe(1);
    expect(count(ctx, 'merge_requests')).toBe(0);
    expect(attached(ctx)).toEqual(['main']);
  });

  it('com force, troca tudo; e dá para importar de novo', () => {
    const ctx = createTestCtx();
    insertItem(ctx, { id: 'ado:50' });
    insertItem(ctx, { id: 'ado:1', title: 'Versão velha' });
    ctx.db.run("INSERT INTO item_local (item_id, note) VALUES ('ado:50', 'some'), ('ado:1', 'velha')");
    ctx.db.run("INSERT INTO sync_runs (source, origin, started_at) VALUES ('azure', 'acme', ?)", AT);
    ctx.db.run("INSERT INTO repo_rules (source, match, folder, position) VALUES ('any', 'velha', 'x', 0)");

    expect(importFromMyWorkflow(ctx, source, { force: true })).toEqual({ tables: EXPECTED_TABLES });
    expect(getItem(ctx, 'ado:50')).toBeNull();
    expect(getItem(ctx, 'ado:1')?.title).toBe('Card US#1');
    expect(ctx.db.get<{ note: string | null }>('SELECT note FROM item_local WHERE item_id = ?', 'ado:1')?.note).toBeNull();
    expect(count(ctx, 'item_local')).toBe(2);
    expect(count(ctx, 'repo_rules')).toBe(2);
    expect(count(ctx, 'sync_runs')).toBe(205);

    // Outra vez por cima (o banco de origem foi solto da primeira).
    expect(importFromMyWorkflow(ctx, source, { force: true })).toEqual({ tables: EXPECTED_TABLES });
    expect(count(ctx, 'items')).toBe(4);
    expect(thrown(() => importFromMyWorkflow(ctx, source)).status).toBe(409);
  });

  it('recusa (400) arquivo que não existe, que não é um banco ou que não é do My Workflow', () => {
    const ctx = createTestCtx();
    expect(thrown(() => importFromMyWorkflow(ctx, join(dir, 'nao-existe.db')))).toMatchObject({ status: 400 });

    const text = join(dir, 'texto.db');
    writeFileSync(text, 'isto não é um banco SQLite, é só um texto comprido o bastante para não parecer um banco vazio.'.repeat(20));
    expect(thrown(() => importFromMyWorkflow(ctx, text)).status).toBe(400);

    const other = join(dir, 'outro.db');
    const db = new (loadSqlite()!.DatabaseSync)(other);
    db.exec('CREATE TABLE coisas (id integer)');
    db.close();
    const err = thrown(() => importFromMyWorkflow(ctx, other));
    expect(err.status).toBe(400);
    expect(err.message).toContain('My Workflow');

    // Depois das recusas o quadro continua inteiro e pronto para uma importação boa.
    expect(attached(ctx)).toEqual(['main']);
    expect(importFromMyWorkflow(ctx, source).tables.items).toBe(4);
  });

  it('se a cópia falha no meio (banco de versão antiga), nada muda', () => {
    const old = fakeMyWorkflowDb('antigo.db', (exec) => exec('ALTER TABLE merge_requests DROP COLUMN merge_commit'));
    const ctx = createTestCtx();
    insertItem(ctx, { id: 'ado:50' });
    ctx.db.run("INSERT INTO status_map (source, source_state, source_status) VALUES ('azure', 'new', 'todo')");

    const err = thrown(() => importFromMyWorkflow(ctx, old, { force: true }));
    expect(err.status).toBe(400);
    expect(err.message).toContain('nada foi mudado');
    // A transação voltou atrás: o que havia continua, e nada do que já tinha sido copiado ficou.
    expect(ctx.db.all<{ id: string }>('SELECT id FROM items').map((r) => r.id)).toEqual(['ado:50']);
    expect(ctx.db.all('SELECT source_state FROM status_map')).toEqual([{ source_state: 'new' }]);
    expect(attached(ctx)).toEqual(['main']);
  });
});
