// Fork (Board): quem carrega os plugins do quadro (docs/board.md, "Plugins"; a API está em shared/board-plugin.ts).
//
// Cada plugin é uma pasta em <dataDir>/board/plugins/<id>/ e só entra se estiver ligado no board.json. O servidor
// importa o server.mjs dele, roda as migrações (tabelas `p_<id>_*`), registra as fontes de sync e as tarefas e passa a
// perguntar a ele os dados por card e por MR. Um plugin que falha ao carregar (ou num ponto qualquer) fica de fora
// com o erro à vista nas configurações: nunca derruba o quadro.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BoardCard, BoardPluginInfo, MergeRequestView, SyncSourceId } from '../../shared/board';
import {
  BOARD_PLUGIN_API,
  PLUGIN_ID,
  pluginSyncId,
  type BoardPluginManifest,
  type BoardServerPlugin,
  type BoardServerPluginFactory,
  type DbParam,
  type PluginCliRule,
  type PluginDb,
  type PluginIdentity,
  type PluginRequest,
  type PluginResponse,
  type PluginServerContext,
} from '../../shared/board-plugin';
import type { BoardCli } from './cli';
import type { BoardCtx } from './ctx';
import { nowIso } from './db';
import type { BoardScheduler } from './scheduler';
import type { BoardSync } from './sync-service';

export const pluginsDir = (dataDir: string): string => join(dataDir, 'board', 'plugins');

interface Loaded {
  manifest: BoardPluginManifest;
  dir: string;
  enabled: boolean;
  /** Presente só se carregou sem erro. */
  plugin?: BoardServerPlugin;
  error?: string;
  clientFile?: string;
  rev: string;
  syncIds: SyncSourceId[];
  jobIds: string[];
}

export interface PluginHost {
  /** Carrega (ou recarrega) os plugins. Chamado ao subir e quando a pasta ou o board.json mudam. */
  load(): Promise<void>;
  /** Confere se algo mudou no disco e recarrega (barato: só datas de arquivo). */
  refresh(): Promise<void>;
  info(): BoardPluginInfo[];
  /** Muda quando a lista de plugins, ou o client de algum, muda. */
  rev(): string;
  /** Para o `extras` de getBoardCards: plugin -> card -> dados. */
  cardExtras(cards: BoardCard[]): Record<string, Record<string, unknown>>;
  mrExtras(mrs: MergeRequestView[]): Record<string, Record<string, unknown>>;
  /** Uma rota de plugin (/api/board/p/<id>/...). undefined = 404. */
  route(id: string, req: PluginRequest): Promise<PluginResponse | undefined>;
  /** O arquivo do client de um plugin ligado, para GET /api/board/plugins/<id>/client.js. */
  clientFile(id: string): string | undefined;
  dispose(): void;
}

export interface PluginHostDeps {
  ctx: BoardCtx;
  sync: BoardSync;
  scheduler: BoardScheduler;
  /** O quadro mudou por causa de um plugin (sobe o rev). */
  onChange(): void;
}

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// --- Banco: leitura em tudo, escrita só nas tabelas do plugin ---------------------------------------------------------

const WRITE_TARGET = /^\s*(?:insert\s+(?:or\s+\w+\s+)?into|replace\s+into|update(?:\s+or\s+\w+)?|delete\s+from)\s+["`[]?([A-Za-z_][A-Za-z0-9_]*)/i;
const DDL_TARGET =
  /^\s*(?:create\s+(?:unique\s+)?(?:table|index)(?:\s+if\s+not\s+exists)?|drop\s+(?:table|index)(?:\s+if\s+exists)?|alter\s+table)\s+["`[]?([A-Za-z_][A-Za-z0-9_]*)/i;

/** Tira os comentários e separa os comandos de um SQL (o bastante para conferir os alvos; `;` em texto não é usado nas migrações). */
export function splitSql(sql: string): string[] {
  return sql
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Lança se algum comando da migração mexe fora das tabelas/índices `p_<id>_*` (ou não é DDL/escrita nelas). */
export function assertPluginMigration(pluginId: string, sql: string): void {
  const prefix = tablePrefix(pluginId);
  for (const stmt of splitSql(sql)) {
    const m = DDL_TARGET.exec(stmt) ?? WRITE_TARGET.exec(stmt);
    if (!m) throw new Error(`migração do plugin ${pluginId}: comando não permitido: ${stmt.slice(0, 60)}`);
    if (!m[1]!.toLowerCase().startsWith(prefix)) throw new Error(`migração do plugin ${pluginId}: "${m[1]}" tem que começar com ${prefix}`);
    // Um índice é criado SOBRE uma tabela: ela também tem que ser do plugin.
    const on = /\bon\s+["`[]?([A-Za-z_][A-Za-z0-9_]*)/i.exec(/^\s*create\s+(?:unique\s+)?index/i.test(stmt) ? stmt : '');
    if (on && !on[1]!.toLowerCase().startsWith(prefix)) throw new Error(`migração do plugin ${pluginId}: índice sobre "${on[1]}", que não é do plugin`);
  }
}

export const tablePrefix = (pluginId: string): string => `p_${pluginId.replace(/-/g, '_')}_`;

/** Um comando de escrita em qualquer ponto do SQL: um `WITH ... DELETE FROM` começa como leitura e termina escrevendo. */
const WRITE_ANYWHERE = /\b(?:insert|replace)\s+(?:or\s+\w+\s+)?into\b|\bdelete\s+from\b|\bupdate\s+(?:or\s+\w+\s+)?\w/i;

/**
 * O SQL só com os comandos: sem os comentários e os textos entre aspas simples, e com cada nome entre aspas trocado por
 * "x". Numa passada só, da esquerda para a direita, para uma aspa dentro de um comentário (ou o contrário) não esconder
 * um pedaço do comando.
 */
const sqlSkeleton = (sql: string): string =>
  sql.replace(/'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/g, (m) => (m[0] === "'" || m[0] === '-' || m[0] === '/' ? ' ' : 'x'));

function pluginDb(ctx: BoardCtx, pluginId: string): PluginDb {
  const prefix = tablePrefix(pluginId);
  const read = (sql: string) => {
    if (!/^\s*(select|with)\b/i.test(sql) || sql.includes(';') || WRITE_ANYWHERE.test(sqlSkeleton(sql))) throw new Error(`plugin ${pluginId}: all/get só aceitam um SELECT`);
  };
  return {
    all: <T>(sql: string, ...params: DbParam[]) => {
      read(sql);
      return ctx.db.all<T>(sql, ...params);
    },
    get: <T>(sql: string, ...params: DbParam[]) => {
      read(sql);
      return ctx.db.get<T>(sql, ...params);
    },
    run: (sql, ...params) => {
      const m = WRITE_TARGET.exec(sql);
      if (!m || sql.includes(';')) throw new Error(`plugin ${pluginId}: run só aceita um INSERT, UPDATE ou DELETE`);
      if (!m[1]!.toLowerCase().startsWith(prefix)) throw new Error(`plugin ${pluginId}: escrita só nas tabelas ${prefix}* (tentou "${m[1]}")`);
      return { changes: ctx.db.run(sql, ...params).changes };
    },
    tx: (fn) => ctx.db.tx(fn),
  };
}

// --- Manifesto ---------------------------------------------------------------------------------------------------------

/** Lê e confere o plugin.json de uma pasta. Lança com o motivo. */
export function readManifest(dir: string, folder: string): BoardPluginManifest {
  const raw = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8').replace(/^﻿/, '')) as Record<string, unknown>;
  const id = raw.id;
  if (typeof id !== 'string' || !PLUGIN_ID.test(id)) throw new Error('plugin.json: id inválido (minúsculas, dígitos e hífen)');
  if (id !== folder) throw new Error(`plugin.json: o id "${id}" tem que ser o nome da pasta ("${folder}")`);
  const file = (v: unknown, name: string): string | undefined => {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'string' || !/^[\w.-]+\.m?js$/.test(v)) throw new Error(`plugin.json: ${name} tem que ser um arquivo .mjs da pasta do plugin`);
    return v;
  };
  const api = typeof raw.api === 'number' ? raw.api : undefined;
  if (api !== undefined && api > BOARD_PLUGIN_API) throw new Error(`plugin.json: feito para a API ${api}; este Habblaud tem a ${BOARD_PLUGIN_API}`);
  return {
    id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : id,
    version: typeof raw.version === 'string' ? raw.version.slice(0, 40) : '0.0.0',
    api,
    server: file(raw.server, 'server'),
    client: file(raw.client, 'client'),
  };
}

const mtime = (file: string): number => {
  try {
    return Math.round(statSync(file).mtimeMs);
  } catch {
    return 0;
  }
};

function identityOf(ctx: BoardCtx): PluginIdentity {
  const cfg = ctx.config();
  return {
    azure: cfg.azure ? { org: cfg.azure.org, orgName: cfg.azure.orgName, me: { ...cfg.azure.me } } : undefined,
    gitlab: cfg.gitlab.map((g) => ({ host: g.host, me: { ...g.me } })),
  };
}

export function createPluginHost(deps: PluginHostDeps): PluginHost {
  const { ctx, sync, scheduler } = deps;
  const root = pluginsDir(ctx.dataDir);
  let loaded: Loaded[] = [];
  let signature = '';
  let loading: Promise<void> | undefined;
  let afterHooked = false;

  /** O que decide se é preciso recarregar: as pastas, as datas dos arquivos e a seção de cada plugin no board.json. */
  const computeSignature = (): string => {
    const parts: string[] = [];
    let folders: string[] = [];
    try {
      folders = readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort();
    } catch {
      /* sem a pasta: nenhum plugin */
    }
    const cfg = ctx.config().plugins;
    for (const f of folders) {
      const dir = join(root, f);
      const files = ['plugin.json', 'server.mjs', 'client.mjs'].map((n) => mtime(join(dir, n))).join(',');
      parts.push(`${f}:${files}:${JSON.stringify(cfg[f] ?? null)}`);
    }
    return parts.join('|');
  };

  const unloadAll = () => {
    for (const l of loaded) {
      for (const id of l.syncIds) sync.unregister(id);
      for (const id of l.jobIds) scheduler.unregisterJob(id);
      try {
        l.plugin?.dispose?.();
      } catch (err) {
        ctx.log.warn(`Quadro: plugin ${l.manifest.id} falhou ao desligar: ${errText(err)}`);
      }
    }
    loaded = [];
  };

  const runMigrations = (id: string, migrations: string[]) => {
    const row = ctx.db.get<{ applied: number }>('SELECT applied FROM plugin_migrations WHERE plugin = ?', id);
    const applied = Number(row?.applied ?? 0);
    for (let i = applied; i < migrations.length; i++) {
      assertPluginMigration(id, migrations[i]!);
      ctx.db.tx(() => {
        ctx.db.exec(migrations[i]!);
        ctx.db.run('INSERT INTO plugin_migrations (plugin, applied) VALUES (?, ?) ON CONFLICT(plugin) DO UPDATE SET applied = excluded.applied', id, i + 1);
      });
    }
  };

  const loadOne = async (folder: string): Promise<Loaded | undefined> => {
    const dir = join(root, folder);
    if (!existsSync(join(dir, 'plugin.json'))) return undefined;
    let manifest: BoardPluginManifest;
    try {
      manifest = readManifest(dir, folder);
    } catch (err) {
      return { manifest: { id: folder, name: folder, version: '' }, dir, enabled: false, error: errText(err), rev: '0', syncIds: [], jobIds: [] };
    }
    const section = ctx.config().plugins[manifest.id];
    const clientFile = manifest.client && existsSync(join(dir, manifest.client)) ? join(dir, manifest.client) : undefined;
    const rev = `${mtime(join(dir, 'plugin.json'))}.${manifest.server ? mtime(join(dir, manifest.server)) : 0}.${clientFile ? mtime(clientFile) : 0}`;
    const out: Loaded = { manifest, dir, enabled: !!section?.enabled, clientFile, rev, syncIds: [], jobIds: [] };
    if (!out.enabled || !manifest.server) return out;

    const id = manifest.id;
    try {
      // As regras de CLI só são conhecidas depois que a fábrica devolve o plugin: o executor é montado na primeira chamada.
      let rules: PluginCliRule[] = [];
      let cli: BoardCli | undefined;
      const runner = () => (cli ??= ctx.cli.withRules(rules));
      const context: PluginServerContext = {
        id,
        dir,
        config: section?.config ?? {},
        identity: identityOf(ctx),
        db: pluginDb(ctx, id),
        cli: {
          run: (c, args, opts) => runner().run(c, args, opts),
          json: async <T>(c: 'az' | 'glab', args: string[], opts?: { timeoutMs?: number; signal?: AbortSignal }) => (await runner().json(c, args, opts)) as T,
          azPython: (script, args, opts) => {
            const file = resolve(dir, script);
            const rel = relative(dir, file);
            if (rel.startsWith('..') || isAbsolute(rel) || !file.endsWith('.py')) throw new Error(`plugin ${id}: o script tem que ser um .py da pasta do plugin`);
            return runner().azPython(file, args, opts);
          },
        },
        log: { info: (msg) => ctx.log.info(`Quadro [${id}]: ${msg}`), warn: (msg) => ctx.log.warn(`Quadro [${id}]: ${msg}`) },
        changed: () => deps.onChange(),
        state: {
          get: <T>(key: string) => {
            const row = ctx.db.get<{ value: string }>('SELECT value FROM plugin_state WHERE plugin = ? AND key = ?', id, key);
            if (!row) return undefined;
            try {
              return JSON.parse(row.value) as T;
            } catch {
              return undefined;
            }
          },
          set: (key, value) => {
            ctx.db.run('INSERT INTO plugin_state (plugin, key, value) VALUES (?, ?, ?) ON CONFLICT(plugin, key) DO UPDATE SET value = excluded.value', id, key, JSON.stringify(value ?? null));
          },
        },
      };
      // ?v= com a data do arquivo: um server.mjs novo é importado de novo (o Node guarda os módulos por endereço).
      const mod = (await import(`${pathToFileURL(join(dir, manifest.server)).href}?v=${mtime(join(dir, manifest.server))}`)) as { default?: BoardServerPluginFactory };
      if (typeof mod.default !== 'function') throw new Error('server.mjs sem export default (a fábrica do plugin)');
      const plugin = await mod.default(context);
      rules = plugin.cli ?? [];
      cli = undefined;
      runMigrations(id, plugin.migrations ?? []);

      for (const s of plugin.syncSources ?? []) {
        if (!PLUGIN_ID.test(s.id)) throw new Error(`fonte de sync com id inválido: ${s.id}`);
        const syncId = pluginSyncId(id, s.id);
        sync.register({
          id: syncId,
          label: s.label,
          timeoutMs: s.timeoutMs,
          intervalKey: syncId,
          interval: s.interval,
          runSources: [syncId],
          run: async (signal) => {
            const startedAt = nowIso();
            let outcome: { ok: boolean; error?: string; note?: string; count?: number };
            try {
              outcome = await s.run(signal);
            } catch (err) {
              outcome = { ok: false, error: errText(err) };
            }
            // Passou do tempo e foi cancelado: o resultado atrasado não vale.
            if (!signal.aborted) {
              ctx.db.run(
                'INSERT INTO sync_runs (source, origin, started_at, finished_at, ok, error, count) VALUES (?, ?, ?, ?, ?, ?, ?)',
                syncId,
                id,
                startedAt,
                nowIso(),
                outcome.ok ? 1 : 0,
                outcome.error ?? null,
                outcome.count ?? null,
              );
            }
            return { ok: outcome.ok, error: outcome.error, note: outcome.note, changed: outcome.count ?? null };
          },
        });
        out.syncIds.push(syncId);
      }
      for (const j of plugin.jobs ?? []) {
        if (!PLUGIN_ID.test(j.id)) throw new Error(`tarefa com id inválido: ${j.id}`);
        const jobId = `${id}:${j.id}`;
        scheduler.registerJob({ id: jobId, label: j.label, interval: j.interval, skipWhileSyncing: j.skipWhileSyncing, run: (signal) => j.run(signal) });
        out.jobIds.push(jobId);
      }
      out.plugin = plugin;
    } catch (err) {
      // Desfaz o que chegou a registrar.
      for (const sid of out.syncIds) sync.unregister(sid);
      for (const jid of out.jobIds) scheduler.unregisterJob(jid);
      out.syncIds = [];
      out.jobIds = [];
      out.error = errText(err);
      ctx.log.warn(`Quadro: o plugin ${id} não carregou: ${out.error}`);
    }
    return out;
  };

  const load = async (): Promise<void> => {
    if (loading) return loading;
    loading = (async () => {
      const sig = computeSignature();
      unloadAll();
      let folders: string[] = [];
      try {
        folders = readdirSync(root, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
          .sort();
      } catch {
        /* sem a pasta */
      }
      const next: Loaded[] = [];
      for (const f of folders) {
        const l = await loadOne(f);
        if (l) next.push(l);
      }
      loaded = next;
      signature = sig;
      if (!afterHooked) {
        afterHooked = true;
        sync.onAfter(async (source, signal) => {
          for (const l of loaded) {
            if (!l.plugin?.afterSync || signal.aborted) continue;
            try {
              await l.plugin.afterSync(source, signal);
            } catch (err) {
              ctx.log.warn(`Quadro: plugin ${l.manifest.id} falhou depois do sync de ${source}: ${errText(err)}`);
            }
          }
        });
      }
      deps.onChange();
    })().finally(() => {
      loading = undefined;
    });
    return loading;
  };

  const active = () => loaded.filter((l) => l.plugin);

  /** Chama um ponto de dados de cada plugin; o que lança fica sem dados nesta leitura. */
  const extras = <T>(items: T[], pick: (p: BoardServerPlugin) => ((items: T[]) => Record<string, unknown>) | undefined): Record<string, Record<string, unknown>> => {
    const out: Record<string, Record<string, unknown>> = {};
    for (const l of active()) {
      const fn = pick(l.plugin!);
      if (!fn) continue;
      try {
        out[l.manifest.id] = fn.call(l.plugin, items) ?? {};
      } catch (err) {
        ctx.log.warn(`Quadro: plugin ${l.manifest.id} falhou ao montar os dados: ${errText(err)}`);
      }
    }
    return out;
  };

  return {
    load,
    refresh: async () => {
      if (!loading && computeSignature() !== signature) await load();
    },
    info: () =>
      loaded.map((l) => ({
        id: l.manifest.id,
        name: l.manifest.name,
        version: l.manifest.version,
        enabled: l.enabled && !l.error,
        client: l.enabled && !l.error && !!l.clientFile,
        rev: l.rev,
        ...(l.error ? { error: l.error } : {}),
      })),
    rev: () => loaded.map((l) => `${l.manifest.id}@${l.rev}${l.enabled ? '+' : '-'}${l.error ? '!' : ''}`).join(','),
    cardExtras: (cards) => extras<BoardCard>(cards, (p) => p.cardExtras),
    mrExtras: (mrs) => extras<MergeRequestView>(mrs, (p) => p.mrExtras),
    route: async (id, req) => {
      const l = active().find((x) => x.manifest.id === id);
      if (!l?.plugin?.route) return undefined;
      return l.plugin.route(req);
    },
    clientFile: (id) => {
      const l = loaded.find((x) => x.manifest.id === id);
      return l && l.enabled && !l.error ? l.clientFile : undefined;
    },
    dispose: unloadAll,
  };
}
