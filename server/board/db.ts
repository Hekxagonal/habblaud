// Fork (Board): o banco do quadro, <dataDir>/board.db, em node:sqlite (embutido no Node: nada de dependência de
// runtime). O módulo é pego com process.getBuiltinModule para o servidor continuar subindo num Node sem ele (o quadro
// fica desligado, ver server/board/index.ts).
//
// As tabelas do núcleo têm os mesmos nomes e colunas do My Workflow, de onde o quadro veio: a importação
// (server/board/import-mw.ts) é uma cópia direta. JSON fica em colunas TEXT; booleanos em INTEGER 0/1.
import { mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DbParam, DbRow } from '../../shared/board-plugin';

interface SqliteStatement {
  all(...params: DbParam[]): unknown[];
  get(...params: DbParam[]): unknown;
  run(...params: DbParam[]): { changes: number | bigint; lastInsertRowid: number | bigint };
}
interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  exec(sql: string): void;
  close(): void;
}
interface SqliteModule {
  DatabaseSync: new (file: string, options?: { readOnly?: boolean }) => SqliteDatabase;
}

/** O node:sqlite desta versão do Node, ou undefined (Node antigo, ou sem a flag antes da 22.13). */
export function loadSqlite(): SqliteModule | undefined {
  try {
    const get = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
    const mod = get?.('node:sqlite') as SqliteModule | undefined;
    return mod?.DatabaseSync ? mod : undefined;
  } catch {
    return undefined;
  }
}

export interface BoardDb {
  all<T = DbRow>(sql: string, ...params: DbParam[]): T[];
  get<T = DbRow>(sql: string, ...params: DbParam[]): T | undefined;
  run(sql: string, ...params: DbParam[]): { changes: number; lastInsertRowid: number };
  exec(sql: string): void;
  /** Tudo ou nada (BEGIN IMMEDIATE). Transações aninhadas entram na de fora. */
  tx<T>(fn: () => T): T;
  /** Total de linhas mudadas por esta conexão desde que abriu: o `rev` do quadro sai daqui. */
  totalChanges(): number;
  /** Tamanho do arquivo (com o WAL) e páginas livres, para as configurações. */
  size(): { dbBytes: number; freeBytes: number };
  vacuum(): void;
  close(): void;
  readonly file: string;
}

/** Migrações do núcleo, em ordem. Nunca edite uma que já saiu: acrescente outra. */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE items (
    id text PRIMARY KEY NOT NULL,
    source text NOT NULL,
    origin text NOT NULL,
    ref text NOT NULL,
    title text NOT NULL,
    url text NOT NULL,
    project text NOT NULL,
    project_short text NOT NULL,
    roles text NOT NULL,
    type text NOT NULL,
    source_state text NOT NULL,
    source_status text NOT NULL,
    source_status_mapped integer NOT NULL,
    priority integer,
    tags text NOT NULL,
    iteration text,
    checklist_done integer,
    checklist_total integer,
    created_at text NOT NULL,
    updated_at text NOT NULL,
    raw text,
    first_seen_at text NOT NULL,
    synced_at text NOT NULL,
    missing_since text,
    linked_repo_ids text,
    links_checked_for text,
    context integer DEFAULT 0 NOT NULL,
    parent_id text
  );
  CREATE INDEX items_source_origin_idx ON items (source, origin);
  CREATE INDEX items_source_status_idx ON items (source_status);
  CREATE INDEX items_parent_idx ON items (parent_id);

  CREATE TABLE item_local (
    item_id text PRIMARY KEY NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    pinned integer DEFAULT 0 NOT NULL,
    hidden integer DEFAULT 0 NOT NULL,
    note text,
    manual_status text,
    manual_status_at text,
    repo_folder text,
    agent text,
    agent_cleared_at text,
    agent_repo_folder text,
    notes_inbox text,
    analysis text
  );

  CREATE TABLE item_source_cache (
    item_id text PRIMARY KEY NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    fetched_for text NOT NULL,
    fetched_at text NOT NULL,
    details text NOT NULL
  );

  CREATE TABLE mr_comments_cache (
    mr_id text PRIMARY KEY NOT NULL,
    fetched_for text NOT NULL,
    fetched_at text NOT NULL,
    comments text NOT NULL
  );

  CREATE TABLE repos (
    folder text PRIMARY KEY NOT NULL,
    abs_path text NOT NULL,
    remote_url text,
    remote_key text,
    scanned_at text NOT NULL
  );
  CREATE INDEX repos_remote_key_idx ON repos (remote_key);

  CREATE TABLE repo_rules (
    id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
    source text NOT NULL,
    match text NOT NULL,
    folder text NOT NULL,
    position integer NOT NULL
  );

  CREATE TABLE azure_repos (
    id text PRIMARY KEY NOT NULL,
    org text NOT NULL,
    project text NOT NULL,
    name text NOT NULL,
    remote_key text NOT NULL,
    fetched_at text NOT NULL
  );

  CREATE TABLE status_map (
    source text NOT NULL,
    source_state text NOT NULL,
    source_status text NOT NULL,
    PRIMARY KEY (source, source_state)
  );

  CREATE TABLE app_settings (
    key text PRIMARY KEY NOT NULL,
    value text NOT NULL
  );

  CREATE TABLE local_status_options (
    label text PRIMARY KEY NOT NULL,
    color text NOT NULL,
    position integer NOT NULL
  );

  CREATE TABLE merge_requests (
    id text PRIMARY KEY NOT NULL,
    source text NOT NULL,
    origin text NOT NULL,
    ref text NOT NULL,
    title text NOT NULL,
    description text,
    url text NOT NULL,
    project text NOT NULL,
    repo text NOT NULL,
    status text NOT NULL,
    source_state text NOT NULL,
    draft integer NOT NULL,
    author text NOT NULL,
    roles text NOT NULL,
    reviewers text NOT NULL,
    source_branch text NOT NULL,
    target_branch text NOT NULL,
    merge_status text,
    links text NOT NULL,
    created_at text NOT NULL,
    updated_at text NOT NULL,
    closed_at text,
    synced_at text NOT NULL,
    merge_commit text
  );
  CREATE INDEX merge_requests_origin_idx ON merge_requests (source, origin);

  -- Uma linha por fonte/origem por tentativa de sync. source: azure | gitlab | mr | p:<plugin>:<fonte>.
  CREATE TABLE sync_runs (
    id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
    source text NOT NULL,
    origin text NOT NULL,
    started_at text NOT NULL,
    finished_at text,
    ok integer,
    error text,
    count integer,
    inserted integer,
    updated integer,
    missing integer
  );
  CREATE INDEX sync_runs_source_origin_idx ON sync_runs (source, origin, started_at);

  -- Plugins: quantas migrações de cada um já rodaram, e os valores pequenos que eles guardam (ctx.state).
  CREATE TABLE plugin_migrations (
    plugin text PRIMARY KEY NOT NULL,
    applied integer NOT NULL
  );
  CREATE TABLE plugin_state (
    plugin text NOT NULL,
    key text NOT NULL,
    value text NOT NULL,
    PRIMARY KEY (plugin, key)
  );
  `,
  // Escrita em PRs do GitHub (server/board/mrs/write.ts): o commit da ponta do PR, que trava o merge na versão que a
  // tela mostrou, e o registro de cada escrita pedida.
  `
  ALTER TABLE merge_requests ADD COLUMN head_sha text;

  CREATE TABLE mr_writes (
    id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
    at text NOT NULL,
    mr_id text NOT NULL,
    ref text NOT NULL,
    project text NOT NULL,
    op text NOT NULL,
    via text NOT NULL,
    ok integer NOT NULL,
    error text,
    detail text
  );
  CREATE INDEX mr_writes_at_idx ON mr_writes (at);
  `,
];

function migrate(db: SqliteDatabase): void {
  const version = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version) || 0;
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(MIGRATIONS[i]!);
      db.exec(`PRAGMA user_version = ${i + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

/** Abre (e cria/migra) o banco. `file` pode ser ':memory:' nos testes. Lança se o node:sqlite não existe. */
export function openBoardDb(file: string): BoardDb {
  const sqlite = loadSqlite();
  if (!sqlite) throw new Error('node:sqlite indisponível nesta versão do Node (o quadro precisa do Node 22.13 ou mais novo)');
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new sqlite.DatabaseSync(file);
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);

  // Os mesmos SQLs se repetem muito: guarda os statements preparados.
  const cache = new Map<string, SqliteStatement>();
  const stmt = (sql: string): SqliteStatement => {
    let s = cache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      if (cache.size > 500) cache.clear();
      cache.set(sql, s);
    }
    return s;
  };
  let depth = 0;

  return {
    file,
    all: <T>(sql: string, ...params: DbParam[]) => stmt(sql).all(...params) as T[],
    get: <T>(sql: string, ...params: DbParam[]) => stmt(sql).get(...params) as T | undefined,
    run: (sql, ...params) => {
      const r = stmt(sql).run(...params);
      return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
    },
    exec: (sql) => db.exec(sql),
    tx: <T>(fn: () => T): T => {
      if (depth > 0) return fn();
      db.exec('BEGIN IMMEDIATE');
      depth++;
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      } finally {
        depth--;
      }
    },
    totalChanges: () => Number((stmt('SELECT total_changes() AS n').get() as { n: number }).n),
    size: () => {
      const page = Number((db.prepare('PRAGMA page_size').get() as { page_size: number }).page_size);
      const free = Number((db.prepare('PRAGMA freelist_count').get() as { freelist_count: number }).freelist_count);
      let dbBytes = 0;
      if (file !== ':memory:') {
        for (const f of [file, `${file}-wal`]) {
          try {
            dbBytes += statSync(f).size;
          } catch {
            /* sem WAL */
          }
        }
      }
      return { dbBytes, freeBytes: free * page };
    },
    vacuum: () => {
      cache.clear();
      db.exec('VACUUM');
    },
    close: () => {
      cache.clear();
      db.close();
    },
  };
}

/** JSON de uma coluna TEXT; `fallback` se vazia ou inválida. */
export function json<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export const bool = (v: unknown): boolean => v === 1 || v === true || v === 1n;
export const nowIso = (): string => new Date().toISOString();
