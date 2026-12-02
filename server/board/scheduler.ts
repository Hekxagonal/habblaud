// Fork (Board): o agendador do quadro. Quem o cria chama `tick()` a cada poucos segundos; cada conferida é barata (só
// lê o banco).
//
//   - As fontes de sync (cards, MRs, as dos plugins) passam pelo serviço de sync, como os botões e a Iris: nunca dois
//     syncs ao mesmo tempo, e cada fonte vence "o fim da última rodada boa + o intervalo dela" (autosync.ts).
//   - As tarefas (`registerJob`) são conferidas leves fora do serviço de sync, cada uma no intervalo dela: só os MRs
//     abertos, as tarefas dos plugins. Uma tarefa nunca roda ao lado dela mesma, e não roda enquanto uma das fontes de
//     `skipWhileSyncing` está sincronizando.
//
// A chave "Sincronização automática" desliga tudo isto. Os botões sempre sincronizam.
import type { SyncSourceId } from '../../shared/board';
import { autosyncCheck } from './autosync';
import type { BoardCtx } from './ctx';
import { CORE_INTERVALS, getSyncInterval, isAutoSyncEnabled, mergeIntervalDefs, type IntervalDef, type IntervalLimits } from './settings';
import type { BoardSync } from './sync-service';

export interface JobDef {
  id: string;
  /** Rótulo em PT (aparece nas configurações, ao lado do intervalo). */
  label: string;
  /** Em segundos. */
  interval: IntervalLimits;
  skipWhileSyncing?: SyncSourceId[];
  /**
   * A chave do intervalo no `syncIntervals` das configurações. Padrão: "job:<id>"; a tarefa cujo id é uma chave do
   * núcleo ("openMrs") usa essa chave.
   */
  intervalKey?: string;
  run(signal: AbortSignal): Promise<void>;
}

export interface BoardScheduler {
  registerJob(job: JobDef): void;
  unregisterJob(id: string): void;
  /** Chame a cada poucos segundos. */
  tick(): void;
  stop(): void;
  /** Todos os intervalos que as configurações mostram: os do núcleo, os das fontes de sync e os das tarefas. */
  intervals(): IntervalDef[];
}

export interface BoardSchedulerOptions {
  /** Uma tarefa que passa disto é abortada e pode rodar de novo. Padrão: 10 min. */
  jobTimeoutMs?: number;
}

interface JobEntry {
  def: JobDef;
  /** Quando começou pela última vez (ms); 0 = ainda não rodou. */
  lastAt: number;
  running: AbortController | null;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A chave do intervalo de uma tarefa nas configurações. */
export const jobIntervalKey = (job: Pick<JobDef, 'id' | 'intervalKey'>): string =>
  job.intervalKey ?? (CORE_INTERVALS.some((d) => d.key === job.id) ? job.id : `job:${job.id}`);

export function createBoardScheduler(ctx: BoardCtx, sync: BoardSync, opts: BoardSchedulerOptions = {}): BoardScheduler {
  const jobTimeoutMs = opts.jobTimeoutMs ?? 10 * 60_000;
  const jobs = new Map<string, JobEntry>();
  let stopped = false;

  const abort = (entry: JobEntry, why: string) => {
    entry.running?.abort(new Error(why));
    entry.running = null;
  };

  function startJob(entry: JobEntry, now: number): void {
    const { def } = entry;
    const controller = new AbortController();
    entry.lastAt = now;
    entry.running = controller;
    // Uma tarefa travada não pode impedir as próximas para sempre.
    const timer = setTimeout(() => {
      if (entry.running !== controller) return;
      ctx.log.warn(`Quadro: a tarefa ${def.id} passou do tempo (${Math.round(jobTimeoutMs / 1000)}s)`);
      abort(entry, `${def.id}: tempo esgotado`);
    }, jobTimeoutMs);
    timer.unref?.();
    (async () => def.run(controller.signal))()
      .catch((err: unknown) => {
        if (!controller.signal.aborted) ctx.log.warn(`Quadro: a tarefa ${def.id} falhou: ${message(err)}`);
      })
      .finally(() => {
        clearTimeout(timer);
        if (entry.running === controller) entry.running = null;
      });
  }

  return {
    registerJob: (job) => {
      const old = jobs.get(job.id);
      if (old) abort(old, `${job.id}: tarefa registrada de novo`);
      jobs.set(job.id, { def: job, lastAt: 0, running: null });
    },
    unregisterJob: (id) => {
      const entry = jobs.get(id);
      if (entry) abort(entry, `${id}: tarefa removida`);
      jobs.delete(id);
    },
    tick: () => {
      if (stopped) return;
      try {
        // Lido a cada conferida: o que muda nas configurações vale sem reiniciar.
        if (!isAutoSyncEnabled(ctx)) return;
        autosyncCheck(sync)?.catch((err: unknown) => ctx.log.warn(`Quadro: o sync automático falhou: ${message(err)}`));
      } catch (err) {
        ctx.log.warn(`Quadro: agendador: ${message(err)}`);
      }

      const now = ctx.now().getTime();
      for (const entry of [...jobs.values()]) {
        try {
          if (entry.running) continue;
          const seconds = getSyncInterval(ctx, { key: jobIntervalKey(entry.def), ...entry.def.interval });
          if (now - entry.lastAt < seconds * 1_000) continue;
          // Fica para a próxima conferida, sem contar como rodada.
          const skip = entry.def.skipWhileSyncing;
          if (skip?.length && sync.running().some((id) => skip.includes(id))) continue;
          startJob(entry, now);
        } catch (err) {
          ctx.log.warn(`Quadro: agendador: tarefa ${entry.def.id}: ${message(err)}`);
        }
      }
    },
    stop: () => {
      stopped = true;
      for (const entry of jobs.values()) abort(entry, 'o agendador parou');
    },
    intervals: () => mergeIntervalDefs(sync.intervals(), [...jobs.values()].map((e) => ({ key: jobIntervalKey(e.def), label: e.def.label, ...e.def.interval }))),
  };
}
