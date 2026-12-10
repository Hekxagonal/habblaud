// Fork (Board): monta o quadro de cards (docs/board.md): o banco, a configuração, as CLIs, o serviço de sync, o
// agendador, os plugins, as rotas /api/board/* e o resumo que vai no snapshot do escritório.
//
// O servidor (server/index.ts) cria um serviço só, chama `tick()` no relógio de 250 ms e põe `summary()` no snapshot.
// O `rev` do resumo sobe quando o banco muda (qualquer escrita desta conexão: rotas, sync, plugins), quando um sync
// começa ou termina, quando o board.json muda e quando um plugin avisa; a página relê GET /api/board/items a cada rev.
//
// No Docker as CLIs e as credenciais não estão no contêiner: o quadro só mostra o que o banco tem (nada de sync
// automático nem de tarefas, e o pedido de sync responde 409).
import { join } from 'node:path';
import type { BoardSummary } from '../../shared/board';
import { errMsg, log as serverLog } from '../log';
import { boardSummaryParts } from './board';
import { createBoardCli, type Exec } from './cli';
import { createBoardConfigStore, githubRepoPaths, type BoardConfig } from './config';
import { getMrWriteRepos } from './mrs/write-list';
import type { BoardCtx } from './ctx';
import { createSecretReader } from './env';
import { loadSqlite, openBoardDb, type BoardDb } from './db';
import { createBoardRoutes, type BoardRoutes } from './http';
import { refreshOpenMergeRequests, syncMergeRequests } from './mrs';
import { createPluginHost, type PluginHost } from './plugins';
import { createBoardScheduler, type BoardScheduler } from './scheduler';
import { CARDS_INTERVAL, OPEN_MRS_INTERVAL, seedDefaults } from './settings';
import { configuredSources } from './sources';
import { createBoardSync, registerCardSources, SYNC_TIMEOUTS_MS, type BoardSync } from './sync-service';

export type { BoardAccess, BoardRoutes } from './http';

/** O arquivo do banco dentro da pasta de dados do Habblaud. */
export const BOARD_DB_FILE = 'board.db';

/** De quanto em quanto tempo o `tick()` chama o agendador e confere a pasta dos plugins. */
export const SCHEDULER_TICK_MS = 5_000;
export const PLUGINS_REFRESH_MS = 10_000;

export interface BoardLog {
  info(msg: string): void;
  warn(msg: string): void;
  /** Só a primeira vez de cada `key` (server/log.ts). */
  warnOnce(key: string, msg: string): void;
}

export interface BoardServiceDeps {
  /** Pasta de dados do Habblaud (~/.habblaud): o board.db, o board.json e board/plugins/ ficam nela. */
  dataDir: string;
  /** Dentro do Docker: sem CLIs nem credenciais, o quadro só mostra o que já está no banco. */
  inDocker: boolean;
  /** O resumo mudou: o escritório monta um snapshot novo (Office.markDirty). */
  onChange(): void;
  /** Padrão: o log do servidor (server/log.ts). */
  log?: BoardLog;
  /** Para os testes: o relógio e quem executa as CLIs (a lista só de leitura continua valendo). */
  now?: () => Date;
  exec?: Exec;
  /** O .env da pasta do Habblaud, de onde saem as chaves `BOARD_*` (server/board/env.ts). */
  envFile?: string;
  /** Para os testes: o ambiente (padrão: process.env) e o fetch do Jira. */
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
}

export interface BoardService {
  /** Para OfficeSnapshot.board. Barato: a parte que sai do banco fica guardada e só é refeita quando o `rev` sobe. */
  summary(): BoardSummary;
  /**
   * Chamado no relógio de 250 ms do servidor: nota as mudanças (banco, sync, board.json) e sobe o `rev`; a cada ~5 s
   * chama o agendador (sync automático e tarefas) e a cada ~10 s confere a pasta dos plugins. Nunca lança.
   */
  tick(): void;
  /** As rotas /api/board/* (server/board/http.ts). */
  routes: BoardRoutes;
  /** Resolve quando os plugins terminam a primeira carga (o servidor não espera por ela para subir). */
  ready: Promise<void>;
  close(): void;
  // O que as rotas usam; à mostra também para os testes.
  readonly ctx: BoardCtx;
  readonly sync: BoardSync;
  readonly scheduler: BoardScheduler;
  readonly plugins: PluginHost;
}

const EMPTY_PARTS: Pick<BoardSummary, 'counts' | 'rooms' | 'lobby' | 'lastSyncAt'> = {
  counts: { todo: 0, doing: 0, review: 0, validation: 0, done: 0 },
  rooms: {},
  lobby: [],
  lastSyncAt: null,
};

/**
 * Sobe o quadro. undefined quando o Node não tem o node:sqlite (antes da 22.13) ou o banco não abre: o resto do
 * Habblaud segue sem o quadro (rotas 404, snapshot sem `board`).
 */
export function createBoardService(deps: BoardServiceDeps): BoardService | undefined {
  const log = deps.log ?? serverLog;
  if (!loadSqlite()) {
    log.warn('Quadro: desligado. Ele precisa do node:sqlite, que vem com o Node 22.13 ou mais novo.');
    return undefined;
  }
  const file = join(deps.dataDir, BOARD_DB_FILE);
  let db: BoardDb;
  try {
    db = openBoardDb(file);
  } catch (err) {
    log.warn(`Quadro: desligado. Não foi possível abrir ${file}: ${errMsg(err)}`);
    return undefined;
  }

  const now = deps.now ?? (() => new Date());
  const configStore = createBoardConfigStore(deps.dataDir, () => now().getTime());
  const config = (): BoardConfig => configStore.get();
  const ctx: BoardCtx = {
    db,
    config,
    configError: () => configStore.error(),
    cli: createBoardCli({
      gitlabHosts: () => config().gitlab.map((h) => h.host),
      githubRepos: () => githubRepoPaths(config()),
      // A lista de escrita é lida do banco a cada pedido (mrs/write-list.ts).
      githubWriteRepos: () => getMrWriteRepos(ctx),
      exec: deps.exec,
    }),
    dataDir: deps.dataDir,
    now,
    log: { info: (msg) => log.info(msg), warn: (msg) => log.warn(msg) },
    secret: createSecretReader(deps.envFile, deps.env ?? process.env, () => now().getTime()),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  };

  let sync: BoardSync;
  let scheduler: BoardScheduler;
  try {
    seedDefaults(ctx);
    sync = createBoardSync(ctx);
    registerCardSources(ctx, sync);
    sync.register({
      id: 'mrs',
      label: 'MRs',
      timeoutMs: SYNC_TIMEOUTS_MS.mrs,
      intervalKey: 'cards',
      interval: CARDS_INTERVAL,
      runSources: ['mr'],
      origins: () => configuredSources(config()).map((c) => c.origin),
      run: (signal) => syncMergeRequests(ctx, signal),
    });
    scheduler = createBoardScheduler(ctx, sync);
    scheduler.registerJob({
      id: 'openMrs',
      label: 'MRs abertos',
      interval: OPEN_MRS_INTERVAL,
      skipWhileSyncing: ['mrs'],
      run: (signal) => refreshOpenMergeRequests(ctx, signal),
    });
  } catch (err) {
    log.warn(`Quadro: desligado. O banco ${file} não pôde ser preparado: ${errMsg(err)}`);
    try {
      db.close();
    } catch {
      /* já estava fechado */
    }
    return undefined;
  }

  let closed = false;
  let rev = 1;
  let parts: { rev: number; value: typeof EMPTY_PARTS } | undefined;
  let lastGood = EMPTY_PARTS;

  const bump = () => {
    if (closed) return;
    rev++;
    try {
      deps.onChange();
    } catch (err) {
      log.warnOnce(`board-onchange:${errMsg(err)}`, `Quadro: o aviso de mudança falhou: ${errMsg(err)}`);
    }
  };

  const plugins = createPluginHost({ ctx, sync, scheduler, onChange: bump });

  // O que o `tick()` compara para saber se algo mudou.
  let seenChanges = db.totalChanges();
  let seenRunning = '';
  let seenConfig = config();
  let seenConfigError: string | undefined;

  /** O board.json com erro: o quadro segue com a configuração anterior e o log avisa uma vez (e quando o erro muda). */
  const checkConfig = () => {
    const error = configStore.error();
    if (error !== seenConfigError) {
      if (error) log.warn(`Quadro: ${configStore.file} com erro; segue valendo a configuração anterior. ${error}`);
      else log.info(`Quadro: ${configStore.file} lido de novo.`);
      seenConfigError = error;
    }
    const current = config();
    if (current !== seenConfig) {
      seenConfig = current;
      return true;
    }
    return false;
  };
  checkConfig();

  /** Sobe o `rev` (uma vez) se o banco, o sync ou o board.json mudaram desde a última conferida. */
  const checkChanges = () => {
    let changed = checkConfig();
    const changes = db.totalChanges();
    if (changes !== seenChanges) {
      seenChanges = changes;
      changed = true;
    }
    const running = sync.running().join(',');
    if (running !== seenRunning) {
      seenRunning = running;
      changed = true;
    }
    if (changed) bump();
  };

  let pluginsLoaded = false;
  let refreshing = false;
  // A carga começa depois que o serviço é devolvido: quem o criou já tem o `rev` 1 na mão quando ela avisa a mudança.
  const ready = Promise.resolve()
    .then(() => plugins.load())
    .catch((err: unknown) => log.warn(`Quadro: os plugins não carregaram: ${errMsg(err)}`))
    .then(() => {
      pluginsLoaded = true;
    });

  let schedulerAt = -Infinity;
  let pluginsAt = now().getTime();

  const svc: BoardService = {
    ctx,
    sync,
    scheduler,
    plugins,
    ready,
    routes: createBoardRoutes({ ctx, sync, scheduler, plugins, inDocker: deps.inDocker, log }),
    summary: () => {
      if (!closed && parts?.rev !== rev) {
        try {
          lastGood = boardSummaryParts(ctx);
          parts = { rev, value: lastGood };
        } catch (err) {
          // O snapshot do escritório não pode cair por causa do quadro: vai o último resumo que deu certo.
          log.warnOnce(`board-summary:${errMsg(err)}`, `Quadro: o resumo do snapshot falhou: ${errMsg(err)}`);
          parts = { rev, value: lastGood };
        }
      }
      const running = closed ? [] : sync.running();
      return { rev, syncing: running.length > 0, syncingSources: running, ...(parts?.value ?? lastGood), pluginsRev: plugins.rev() };
    },
    tick: () => {
      if (closed) return;
      try {
        checkChanges();
        const at = now().getTime();
        // A primeira carga dos plugins vem antes: as fontes deles entram na mesma rodada automática das do núcleo.
        if (!deps.inDocker && pluginsLoaded && at - schedulerAt >= SCHEDULER_TICK_MS) {
          schedulerAt = at;
          scheduler.tick();
        }
        if (pluginsLoaded && !refreshing && at - pluginsAt >= PLUGINS_REFRESH_MS) {
          pluginsAt = at;
          refreshing = true;
          plugins
            .refresh()
            .catch((err: unknown) => log.warnOnce(`board-plugins:${errMsg(err)}`, `Quadro: a conferida dos plugins falhou: ${errMsg(err)}`))
            .finally(() => {
              refreshing = false;
            });
        }
      } catch (err) {
        log.warnOnce(`board-tick:${errMsg(err)}`, `Quadro: falha no relógio do quadro: ${errMsg(err)}`);
      }
    },
    close: () => {
      if (closed) return;
      closed = true;
      try {
        scheduler.stop();
        plugins.dispose();
      } catch (err) {
        log.warn(`Quadro: ao encerrar: ${errMsg(err)}`);
      }
      try {
        db.close();
      } catch {
        /* já estava fechado */
      }
    },
  };

  log.info(
    deps.inDocker
      ? `Quadro: ligado, só leitura (${file}). No Docker ele mostra o que já está no banco: as CLIs ficam no computador.`
      : `Quadro: ligado (${file}).`,
  );
  return svc;
}
