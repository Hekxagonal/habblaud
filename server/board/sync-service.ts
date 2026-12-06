// Fork (Board): o serviço de sync do quadro, um só para o servidor inteiro: o sync automático, os botões
// "Sincronizar" e POST /api/board/sync (a Iris) passam todos por aqui.
//
//   - Uma lista de fontes que muda com o servidor rodando: "azure", "gitlab" e "jira" (os cards), "mrs" (os MRs/PRs) e as dos
//     plugins ("p:<plugin>:<fonte>"). Cada uma tem rótulo, tempo máximo e intervalo próprios.
//   - Um sync por vez: nunca dois ao mesmo tempo. Quem pede fontes que o sync em andamento já cobre espera por ele e
//     recebe o mesmo resultado, com `joined: true`. As outras fontes esperam numa fila de no máximo uma rodada, à qual
//     os pedidos seguintes se juntam (então a rodada da fila pode cobrir mais do que você pediu).
//   - Tempo máximo por fonte: uma fonte travada (o az sem a VPN) nunca segura as outras. A que passa do tempo é
//     abortada (o runner recebe o sinal e não pode gravar um resultado atrasado) e volta como
//     `{ ok: false, timedOut: true }`.
//   - Sync automático: cada fonte vence "o fim da última rodada boa + o intervalo dela", lido de `sync_runs`. Toda
//     rodada passa por aqui e grava lá, então um sync manual também empurra o próximo automático das fontes que
//     sincronizou (e só delas), sem relógio para reiniciar. Quem chama `due()` é o agendador (scheduler.ts).
import type { SyncResult, SyncSourceId, SyncSourceState, SyncStatusResponse } from '../../shared/board';
import { BoardError, isObj, type BoardCtx } from './ctx';
import type { RepoRefreshSummary } from './repos-sync';
import { CARDS_INTERVAL, getSyncInterval, isAutoSyncEnabled, type IntervalDef, type IntervalLimits } from './settings';
import { configuredSources } from './sources';
import { dueAt, getRunStatuses, refreshReposAfterSync, syncCardSource, type OriginRunStatus, type RunStatus } from './sync';

export interface SyncChange {
  added: number;
  updated: number;
  removed: number;
}

/** O que um runner devolve. `detail` é o resumo próprio do runner (por origem), para quem quiser olhar. */
export interface RunnerOutcome {
  ok: boolean;
  error?: string;
  note?: string;
  changed: SyncChange | number | null;
  detail?: unknown;
}

export type SourceSyncResult = RunnerOutcome & { timedOut?: boolean; durationMs: number };

/** O resultado de um sync: é o que POST /api/board/sync responde, sem adaptação. */
export interface SyncRunResult extends SyncResult {
  /** Todas as fontes pedidas deram certo. */
  ok: boolean;
  /** Esperou por um sync que outro pedido começou. */
  joined: boolean;
  startedAt: string;
  finishedAt: string;
  sources: Partial<Record<SyncSourceId, SourceSyncResult>>;
  /** Ex.: a atualização das pastas depois dos cards (`repos`). */
  extras: Record<string, unknown>;
  nextAutoSyncAt: string | null;
}

export interface SyncSourceDef {
  /** 'azure' | 'gitlab' | 'jira' | 'mrs' | 'p:<plugin>:<fonte>' */
  id: SyncSourceId;
  /** Rótulo em PT, ex.: 'Azure DevOps'. */
  label: string;
  timeoutMs: number;
  /** A chave no `syncIntervals` das configurações ('cards' para azure/gitlab/jira/mrs). */
  intervalKey: string;
  /** Em segundos. */
  interval: IntervalLimits;
  /** Os valores de `sync_runs.source` que esta fonte grava (para a última rodada e o próximo sync automático). */
  runSources: string[];
  /**
   * As origens configuradas agora (a fonte grava uma linha de sync_runs por origem a cada rodada). Sem isto, valem as
   * origens vistas nas últimas rodadas. Lista vazia = fonte não configurada: o automático não a chama.
   */
  origins?(): string[];
  run(signal: AbortSignal): Promise<RunnerOutcome>;
}

export type AfterRunHook = (results: Partial<Record<SyncSourceId, SourceSyncResult>>) => Promise<Record<string, unknown>>;

export interface BoardSync {
  register(def: SyncSourceDef): void;
  unregister(id: SyncSourceId): void;
  /** Roda depois que cada fonte termina bem (os plugins entram aqui). Erro vai para o log, nunca é lançado. */
  onAfter(fn: (id: SyncSourceId, signal: AbortSignal) => Promise<void>): void;
  /** Roda uma vez no fim de cada sync, com o resultado de todas as fontes; o que devolve entra em `extras`. */
  onAfterRun(fn: AfterRunHook): void;
  /** Um sync por vez + fila de uma rodada + tempo máximo por fonte. Sem `sources` = todas as registradas. */
  request(sources?: SyncSourceId[]): Promise<SyncRunResult>;
  status(): SyncStatusResponse;
  /** As fontes sincronizando agora. */
  running(): SyncSourceId[];
  /** Rodando ou com uma rodada na fila: o agendador espera um momento calmo. */
  busy(): boolean;
  /**
   * As fontes que o sync automático tem que rodar agora (o fim da última rodada boa + o intervalo; 30 min depois de
   * uma falha; nenhuma com o automático desligado).
   */
  due(): SyncSourceId[];
  /** Os intervalos das fontes registradas, um por chave. */
  intervals(): IntervalDef[];
  /** O último sync que este servidor rodou (null desde que subiu). */
  last(): SyncRunResult | null;
}

export interface BoardSyncOptions {
  /** Tempo máximo do que roda depois de uma fonte (onAfter) e depois do sync (onAfterRun). Padrão: 2 min. */
  afterTimeoutMs?: number;
}

interface Flight {
  sources: Set<SyncSourceId>;
  startedAt: string;
  promise: Promise<SyncRunResult>;
}

interface Queued {
  sources: Set<SyncSourceId>;
  promise: Promise<SyncRunResult>;
}

/** A última rodada de uma fonte neste processo (o `sync_runs` guarda o resto). */
interface MemoryRun {
  startedAt: string;
  finishedAt: string | null;
  ok: boolean | null;
  error: string | null;
  note: string | null;
  lastOkAt: string | null;
  /** As origens configuradas quando a rodada começou (null se a fonte não diz). */
  origins: string[] | null;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Folga, além do tempo máximo da fonte, para dizer que duas linhas de sync_runs são da mesma rodada. */
const SAME_RUN_SLACK_MS = 60_000;

export function createBoardSync(ctx: BoardCtx, opts: BoardSyncOptions = {}): BoardSync {
  const afterTimeoutMs = opts.afterTimeoutMs ?? 120_000;
  const iso = () => ctx.now().toISOString();

  const defs = new Map<SyncSourceId, SyncSourceDef>();
  const afterHooks: ((id: SyncSourceId, signal: AbortSignal) => Promise<void>)[] = [];
  const afterRunHooks: AfterRunHook[] = [];
  const memory = new Map<SyncSourceId, MemoryRun>();
  let current: Flight | null = null;
  let queued: Queued | null = null;
  let last: SyncRunResult | null = null;

  /** Na ordem em que as fontes foram registradas. */
  const ordered = (ids: Set<SyncSourceId>): SyncSourceId[] => [...[...defs.keys()].filter((id) => ids.has(id)), ...[...ids].filter((id) => !defs.has(id))];

  /** Espera `work`, mas no máximo `ms`: depois disso aborta o sinal e segue. */
  async function capped(what: string, ms: number, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), ms);
    });
    try {
      const done = await Promise.race([work(controller.signal).then(() => 'done' as const), timeout]);
      if (done === 'timeout') {
        controller.abort(new Error(`${what}: tempo esgotado (${Math.round(ms / 1000)}s)`));
        ctx.log.warn(`Quadro: sync: ${what} passou do tempo (${Math.round(ms / 1000)}s)`);
      }
    } catch (err) {
      ctx.log.warn(`Quadro: sync: ${what} falhou: ${message(err)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async function runSource(id: SyncSourceId): Promise<SourceSyncResult> {
    const def = defs.get(id);
    // Saiu da lista enquanto esperava na fila (um plugin desligado).
    if (!def) return { ok: false, error: `${id}: fonte não registrada`, changed: null, durationMs: 0 };

    const started = Date.now();
    const previous = memory.get(id);
    let origins: string[] | null = null;
    try {
      origins = def.origins?.() ?? null;
    } catch {
      /* fica sem as origens */
    }
    const mem: MemoryRun = { startedAt: iso(), finishedAt: null, ok: null, error: null, note: null, lastOkAt: previous?.lastOkAt ?? null, origins };
    memory.set(id, mem);

    const controller = new AbortController();
    const ms = def.timeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), ms);
    });
    let result: SourceSyncResult;
    try {
      const outcome = await Promise.race([
        // O runner também pode lançar antes de devolver a promessa.
        (async () => def.run(controller.signal))().catch((err: unknown): RunnerOutcome => ({ ok: false, error: message(err), changed: null })),
        timedOut,
      ]);
      if (outcome === 'timeout') {
        const error = new Error(`${id}: tempo esgotado (${Math.round(ms / 1000)}s)`);
        controller.abort(error);
        result = { ok: false, timedOut: true, error: error.message, changed: null, durationMs: Date.now() - started };
      } else {
        const o: RunnerOutcome = isObj(outcome) ? outcome : { ok: false, error: `${id}: o runner não devolveu resultado`, changed: null };
        result = { ...o, ok: o.ok === true, durationMs: Date.now() - started };
      }
    } finally {
      clearTimeout(timer);
    }

    mem.finishedAt = iso();
    mem.ok = result.ok;
    mem.error = result.ok ? null : (result.error ?? 'falhou');
    mem.note = result.note ?? null;
    if (result.ok) mem.lastOkAt = mem.finishedAt;

    if (result.ok && afterHooks.length) {
      await capped(`o que roda depois de ${id}`, afterTimeoutMs, async (signal) => {
        for (const fn of [...afterHooks]) {
          if (signal.aborted) return;
          try {
            await fn(id, signal);
          } catch (err) {
            ctx.log.warn(`Quadro: sync: o que roda depois de ${id} falhou: ${message(err)}`);
          }
        }
      });
    }
    return result;
  }

  // --- Última rodada e próximo sync automático de cada fonte ---------------------------------------------------------

  interface SourceTimes {
    last: SyncSourceState['last'];
    lastOkAt: string | null;
    /** Quando o automático roda a fonte (ms); null = nunca (fonte não configurada). */
    due: number | null;
  }

  function times(def: SyncSourceDef): SourceTimes {
    const intervalMs = getSyncInterval(ctx, { key: def.intervalKey, ...def.interval }) * 1_000;
    const mem = memory.get(def.id);
    const memStatus: RunStatus = mem ? { last: mem, lastOk: mem.lastOkAt ? { startedAt: mem.lastOkAt, finishedAt: mem.lastOkAt, ok: true } : null } : null;
    const memLast: SyncSourceState['last'] = mem ? { startedAt: mem.startedAt, finishedAt: mem.finishedAt, ok: mem.ok, error: mem.error, note: mem.note } : null;

    const statuses = getRunStatuses(ctx, def.runSources);
    let configured: string[] | undefined;
    try {
      configured = def.origins?.();
    } catch {
      /* vale o que rodou por último */
    }
    // Uma entrada por origem; undefined = origem configurada que nunca rodou.
    let entries: { origin: string; status: OriginRunStatus | undefined }[];
    if (configured) {
      entries = configured.map((origin) => ({
        origin,
        status: statuses.filter((s) => s.origin === origin).sort((a, b) => b.last.startedAt.localeCompare(a.last.startedAt))[0],
      }));
    } else {
      // Sem a lista de origens: as que rodaram na última rodada. Uma origem que saiu da configuração para de rodar e
      // fica para trás; sem este corte ela ficaria vencida para sempre.
      const newest = Math.max(0, ...statuses.map((s) => Date.parse(s.last.startedAt)));
      entries = statuses.filter((s) => Date.parse(s.last.startedAt) >= newest - def.timeoutMs - SAME_RUN_SLACK_MS).map((s) => ({ origin: s.origin, status: s }));
    }
    const known = entries.flatMap((e) => (e.status ? [e.status] : []));

    let due: number | null;
    if (configured && !configured.length) due = null;
    else if (!entries.length) due = dueAt(memStatus, intervalMs);
    else {
      // A rodada deste processo também conta: uma fonte que falhou sem gravar em sync_runs (ou que não grava) não
      // pode ficar vencida a cada conferida do agendador. Só não vale para uma origem que entrou na configuração
      // depois dela.
      const memDue = mem ? dueAt(memStatus, intervalMs) : 0;
      due = Math.min(...entries.map((e) => Math.max(dueAt(e.status, intervalMs), mem && (!mem.origins || mem.origins.includes(e.origin)) ? memDue : 0)));
    }

    let lastOkAt: string | null = mem?.lastOkAt ?? null;
    if (known.length) {
      const oks = entries.map((e) => e.status?.lastOk?.finishedAt ?? null);
      // Tudo sincronizado desde a mais antiga das últimas rodadas boas.
      lastOkAt = oks.every((v): v is string => v !== null) ? oks.reduce((a, b) => (a < b ? a : b)) : null;
    }

    let lastRun = memLast;
    if (!lastRun && known.length) {
      const failed = known.filter((s) => s.last.ok === false);
      const unfinished = known.some((s) => s.last.ok === null);
      lastRun = {
        startedAt: known.map((s) => s.last.startedAt).reduce((a, b) => (a > b ? a : b)),
        finishedAt: known.some((s) => !s.last.finishedAt) ? null : known.map((s) => s.last.finishedAt!).reduce((a, b) => (a > b ? a : b)),
        ok: failed.length ? false : unfinished ? null : true,
        error: failed.length ? failed.map((s) => (known.length > 1 ? `${s.origin}: ${s.last.error ?? 'falhou'}` : (s.last.error ?? 'falhou'))).join('; ') : null,
      };
    }
    return { last: lastRun, lastOkAt, due };
  }

  /** O próximo sync automático, entre todas as fontes; null com o automático desligado ou sem fonte configurada. */
  function nextAutoSyncAt(): string | null {
    if (!isAutoSyncEnabled(ctx)) return null;
    const dues = [...defs.values()].flatMap((def) => times(def).due ?? []);
    return dues.length ? new Date(Math.max(Math.min(...dues), ctx.now().getTime())).toISOString() : null;
  }

  // --- Um sync por vez -----------------------------------------------------------------------------------------------

  async function execute(sources: Set<SyncSourceId>, startedAt: string): Promise<SyncRunResult> {
    const list = ordered(sources);
    ctx.log.info(`Quadro: sync de ${list.join(', ')}`);
    const entries = await Promise.all(list.map(async (id) => [id, await runSource(id)] as const));
    const results: Partial<Record<SyncSourceId, SourceSyncResult>> = Object.fromEntries(entries);

    const extras: Record<string, unknown> = {};
    for (const fn of [...afterRunHooks]) {
      await capped('a etapa final', afterTimeoutMs, async () => {
        Object.assign(extras, await fn(results));
      });
    }

    let next: string | null = null;
    try {
      next = nextAutoSyncAt();
    } catch (err) {
      ctx.log.warn(`Quadro: sync: próximo sync automático não calculado: ${message(err)}`);
    }

    const result: SyncRunResult = { ok: entries.every(([, r]) => r.ok), joined: false, startedAt, finishedAt: iso(), sources: results, extras, nextAutoSyncAt: next };
    for (const [id, r] of entries) {
      if (r.ok) ctx.log.info(`Quadro: sync de ${id} ok (${r.durationMs}ms)${r.note ? `: ${r.note}` : ''}`);
      else ctx.log.warn(`Quadro: sync de ${id} ${r.timedOut ? 'passou do tempo' : `falhou: ${r.error ?? 'sem mensagem'}`} (${r.durationMs}ms)`);
    }
    last = result;
    return result;
  }

  function start(sources: Set<SyncSourceId>): Promise<SyncRunResult> {
    const startedAt = iso();
    const flight: Flight = {
      sources,
      startedAt,
      promise: execute(sources, startedAt).finally(() => {
        if (current === flight) current = null;
      }),
    };
    current = flight;
    return flight.promise;
  }

  const joinedCopy = (p: Promise<SyncRunResult>): Promise<SyncRunResult> => p.then((r) => ({ ...r, joined: true }));
  const covers = (have: Set<SyncSourceId>, want: SyncSourceId[]): boolean => want.every((s) => have.has(s));

  // `sources` ausente ou vazio = todas.
  function request(sources?: SyncSourceId[]): Promise<SyncRunResult> {
    const all = [...defs.keys()];
    const want = sources?.length ? [...new Set(sources)] : all;
    const unknown = want.filter((id) => !defs.has(id));
    if (unknown.length) {
      return Promise.reject(new BoardError(400, `fonte de sync desconhecida: ${unknown.join(', ')} (fontes válidas: ${all.join(', ') || 'nenhuma'})`));
    }

    if (current && covers(current.sources, want)) return joinedCopy(current.promise);

    // Também quando o `current` acabou agora e a rodada da fila ainda não começou (ela começa na próxima microtarefa):
    // nunca começa uma segunda rodada ao lado.
    if (queued) {
      for (const id of want) queued.sources.add(id);
      return joinedCopy(queued.promise);
    }

    if (!current) return start(new Set(want));

    const waitFor = current.promise;
    const next: Queued = {
      sources: new Set(want),
      promise: waitFor
        .catch(() => undefined)
        .then(() => {
          queued = null;
          return start(next.sources);
        }),
    };
    queued = next;
    return next.promise;
  }

  return {
    register: (def) => {
      defs.set(def.id, def);
    },
    // A última rodada fica na memória: um plugin recarregado (sai e entra de novo) não perde a espera depois de uma falha.
    unregister: (id) => {
      defs.delete(id);
    },
    onAfter: (fn) => {
      afterHooks.push(fn);
    },
    onAfterRun: (fn) => {
      afterRunHooks.push(fn);
    },
    request,
    running: () => (current ? ordered(current.sources) : []),
    busy: () => !!current || !!queued,
    due: () => {
      if (!isAutoSyncEnabled(ctx)) return [];
      const now = ctx.now().getTime();
      return [...defs.values()]
        .filter((def) => {
          const due = times(def).due;
          return due !== null && due <= now;
        })
        .map((def) => def.id);
    },
    status: () => {
      const autoSync = isAutoSyncEnabled(ctx);
      const now = ctx.now().getTime();
      const sources: SyncSourceState[] = [...defs.values()].map((def) => {
        const t = times(def);
        return {
          id: def.id,
          label: def.label,
          running: !!current?.sources.has(def.id),
          queued: !!queued?.sources.has(def.id),
          last: t.last,
          lastOkAt: t.lastOkAt,
          nextAutoAt: autoSync && t.due !== null ? new Date(Math.max(t.due, now)).toISOString() : null,
        };
      });
      return { running: !!current, queued: !!queued, autoSync, sources };
    },
    intervals: () => {
      const byKey = new Map<string, IntervalDef>();
      for (const def of defs.values()) if (!byKey.has(def.intervalKey)) byKey.set(def.intervalKey, { key: def.intervalKey, label: def.label, ...def.interval });
      return [...byKey.values()];
    },
    last: () => last,
  };
}

// --- As fontes de cards do núcleo ------------------------------------------------------------------------------------

// Medido no My Workflow (sync_runs): os cards do Azure levam ~66 s em média (220 s no pior caso), os MRs do Azure
// ~70 s (206 s), o GitLab ~4 s (40 s). O mais longo fica abaixo dos 240 s que a Iris espera.
export const SYNC_TIMEOUTS_MS: Record<'azure' | 'gitlab' | 'jira' | 'mrs', number> = { azure: 180_000, gitlab: 90_000, jira: 90_000, mrs: 180_000 };

/** A atualização das pastas / links do Azure depois dos cards também tem teto. */
const REPOS_TIMEOUT_MS = 45_000;

type CardSyncSource = 'azure' | 'gitlab' | 'jira';
const CARD_SOURCE_LABEL: Record<CardSyncSource, string> = { azure: 'Azure DevOps', gitlab: 'GitLab', jira: 'Jira' };

function cardRunner(ctx: BoardCtx, source: CardSyncSource) {
  return async (signal: AbortSignal): Promise<RunnerOutcome> => {
    const detail = await syncCardSource(ctx, source, signal);
    if (!detail.length) return { ok: true, changed: null, note: 'não configurado', detail };
    const done = detail.filter((d) => d.ok);
    const errors = detail.filter((d) => !d.ok).map((d) => `${d.origin}: ${d.error}`);
    const notes = detail.flatMap((d) => (d.note ? [detail.length > 1 ? `${d.origin}: ${d.note}` : d.note] : []));
    return {
      ok: !errors.length,
      ...(errors.length ? { error: errors.join('; ') } : {}),
      ...(notes.length ? { note: notes.join('; ') } : {}),
      changed: done.reduce((acc, d) => ({ added: acc.added + d.inserted, updated: acc.updated + d.updated, removed: acc.removed + d.missing }), { added: 0, updated: 0, removed: 0 }),
      detail,
    };
  };
}

/**
 * Registra as fontes de cards do núcleo, "azure", "gitlab" e "jira", e a atualização das pastas depois delas (em
 * `extras.repos`). As três entram sempre: o board.json pode mudar com o servidor rodando, e a fonte sem nada
 * configurado responde `{ ok: true, changed: null, note: 'não configurado' }`.
 */
export function registerCardSources(ctx: BoardCtx, sync: BoardSync): void {
  for (const source of ['azure', 'gitlab', 'jira'] as const) {
    sync.register({
      id: source,
      label: CARD_SOURCE_LABEL[source],
      timeoutMs: SYNC_TIMEOUTS_MS[source],
      intervalKey: 'cards',
      interval: CARDS_INTERVAL,
      runSources: [source],
      origins: () =>
        configuredSources(ctx.config())
          .filter((c) => c.source === source)
          .map((c) => c.origin),
      run: cardRunner(ctx, source),
    });
  }

  sync.onAfterRun(async (results) => {
    if (!results.azure && !results.gitlab && !results.jira) return {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const repos = await Promise.race([
      refreshReposAfterSync(ctx, !!results.azure?.ok),
      new Promise<RepoRefreshSummary>((resolve) => {
        timer = setTimeout(() => resolve({ scanned: null, azureRepos: null, azureLinksChecked: null, errors: ['pastas: tempo esgotado'] }), REPOS_TIMEOUT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    return { repos };
  });
}
