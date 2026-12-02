// Fork (Board): o agendador: as fontes vencidas passam pelo serviço de sync e as tarefas rodam cada uma no intervalo
// dela, sem nunca rodar ao lado de si mesmas.
import { describe, expect, it } from 'vitest';
import type { SyncSourceId } from '../../shared/board';
import { createBoardScheduler, jobIntervalKey, type JobDef } from './scheduler';
import { CARDS_INTERVAL, OPEN_MRS_INTERVAL, setAutoSync, setSyncIntervals } from './settings';
import { openSyncRun } from './sync';
import { createBoardSync, type SyncSourceDef } from './sync-service';
import { createTestCtx } from './test-ctx';

const START = Date.parse('2026-11-30T12:00:00.000Z');
const CARDS_MS = CARDS_INTERVAL.default * 1_000;
const flush = () => new Promise((resolve) => setImmediate(resolve));

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

function setup(wait: Promise<void> = Promise.resolve(), opts: { jobTimeoutMs?: number } = {}) {
  const ctx = createTestCtx({ now: new Date(START) });
  const sync = createBoardSync(ctx);
  const calls: Record<string, number> = { azure: 0, gitlab: 0, mrs: 0 };
  const source = (id: SyncSourceId): SyncSourceDef => ({
    id,
    label: id,
    timeoutMs: 60_000,
    intervalKey: 'cards',
    interval: CARDS_INTERVAL,
    runSources: [id === 'mrs' ? 'mr' : id],
    run: async (signal) => {
      calls[id]!++;
      const run = openSyncRun(ctx, id === 'mrs' ? 'mr' : id, 'acme', signal);
      await wait;
      run.close({ ok: true, count: 1 });
      return { ok: true, changed: 1 };
    },
  });
  for (const id of ['azure', 'gitlab', 'mrs'] as const) sync.register(source(id));
  const scheduler = createBoardScheduler(ctx, sync, opts);
  return { ctx, sync, scheduler, calls };
}

const job = (id: string, run: JobDef['run'], over: Partial<JobDef> = {}): JobDef => ({ id, label: id, interval: { default: 300, min: 60, max: 86_400 }, run, ...over });

describe('agendador: fontes de sync', () => {
  it('roda as fontes vencidas num sync só, e de novo só no fim + intervalo', async () => {
    const g = gate();
    const { ctx, sync, scheduler, calls } = setup(g.opened);

    scheduler.tick();
    expect(sync.running()).toEqual(['azure', 'gitlab', 'mrs']);
    // Conferidas durante o sync não começam outro.
    ctx.advance(5_000);
    scheduler.tick();
    scheduler.tick();
    await flush();
    expect(calls).toEqual({ azure: 1, gitlab: 1, mrs: 1 });

    g.open();
    await flush();
    await flush();
    expect(sync.busy()).toBe(false);
    const end = ctx.now().getTime();
    ctx.advance(5_000);
    scheduler.tick();
    ctx.setNow(end + CARDS_MS - 1);
    scheduler.tick();
    await flush();
    expect(calls).toEqual({ azure: 1, gitlab: 1, mrs: 1 });

    ctx.setNow(end + CARDS_MS);
    scheduler.tick();
    await flush();
    expect(calls).toEqual({ azure: 2, gitlab: 2, mrs: 2 });
  });

  it('um sync manual no meio empurra só as fontes que ele cobriu', async () => {
    const { ctx, sync, scheduler, calls } = setup();
    scheduler.tick();
    await flush();
    await flush();
    ctx.advance(2 * 3_600_000);
    await sync.request(['gitlab']);
    expect(calls).toEqual({ azure: 1, gitlab: 2, mrs: 1 });

    ctx.setNow(START + CARDS_MS);
    scheduler.tick();
    expect(sync.running()).toEqual(['azure', 'mrs']);
    await flush();
    await flush();
    expect(calls).toEqual({ azure: 2, gitlab: 2, mrs: 2 });
  });

  it('com o sync automático desligado, nada roda (nem as tarefas)', async () => {
    const { ctx, scheduler, calls } = setup();
    let ran = 0;
    scheduler.registerJob(job('abertos', async () => void ran++));
    setAutoSync(ctx, false);
    scheduler.tick();
    await flush();
    expect(calls).toEqual({ azure: 0, gitlab: 0, mrs: 0 });
    expect(ran).toBe(0);

    // Ligou de novo: vale na conferida seguinte.
    setAutoSync(ctx, true);
    scheduler.tick();
    await flush();
    expect(calls.azure).toBe(1);
    expect(ran).toBe(1);
  });

  it('um erro numa conferida vai para o log e não derruba o agendador', async () => {
    const { ctx, sync, scheduler } = setup();
    let ran = 0;
    scheduler.registerJob(job('abertos', async () => void ran++));
    sync.due = () => {
      throw new Error('banco travado');
    };
    expect(() => scheduler.tick()).not.toThrow();
    await flush();
    expect(ctx.logs.some((l) => l.startsWith('warn:') && l.includes('banco travado'))).toBe(true);
    // As tarefas continuam.
    expect(ran).toBe(1);
  });
});

describe('agendador: tarefas', () => {
  /** Sem fontes vencendo no meio: só as tarefas interessam. */
  function jobsOnly(opts: { jobTimeoutMs?: number } = {}) {
    const ctx = createTestCtx({ now: new Date(START) });
    const sync = createBoardSync(ctx);
    return { ctx, sync, scheduler: createBoardScheduler(ctx, sync, opts) };
  }

  it('roda na primeira conferida e depois a cada intervalo', async () => {
    const { ctx, scheduler } = jobsOnly();
    let ran = 0;
    scheduler.registerJob(job('abertos', async () => void ran++));

    scheduler.tick();
    await flush();
    expect(ran).toBe(1);
    ctx.advance(299_000);
    scheduler.tick();
    await flush();
    expect(ran).toBe(1);
    ctx.advance(1_000);
    scheduler.tick();
    await flush();
    expect(ran).toBe(2);
  });

  it('o intervalo salvo nas configurações ("job:<id>") vale na hora', async () => {
    const { ctx, scheduler } = jobsOnly();
    let ran = 0;
    scheduler.registerJob(job('abertos', async () => void ran++));
    scheduler.tick();
    await flush();

    setSyncIntervals(ctx, { 'job:abertos': 60 }, scheduler.intervals());
    ctx.advance(60_000);
    scheduler.tick();
    await flush();
    expect(ran).toBe(2);
  });

  it('a tarefa "openMrs" usa a chave "openMrs" do núcleo; intervalKey escolhe outra', async () => {
    const noop = async () => {};
    expect(jobIntervalKey(job('openMrs', noop))).toBe('openMrs');
    expect(jobIntervalKey(job('entregas:pipelines', noop))).toBe('job:entregas:pipelines');
    expect(jobIntervalKey(job('x', noop, { intervalKey: 'outra' }))).toBe('outra');

    const { ctx, scheduler } = jobsOnly();
    let ran = 0;
    scheduler.registerJob(job('openMrs', async () => void ran++, { interval: OPEN_MRS_INTERVAL }));
    scheduler.tick();
    await flush();
    setSyncIntervals(ctx, { openMrs: 120 });
    ctx.advance(119_000);
    scheduler.tick();
    await flush();
    expect(ran).toBe(1);
    ctx.advance(1_000);
    scheduler.tick();
    await flush();
    expect(ran).toBe(2);
  });

  it('nunca roda ao lado dela mesma', async () => {
    const { ctx, scheduler } = jobsOnly();
    const g = gate();
    let started = 0;
    let finished = 0;
    scheduler.registerJob(
      job('lenta', async () => {
        started++;
        await g.opened;
        finished++;
      }),
    );
    scheduler.tick();
    ctx.advance(600_000);
    scheduler.tick();
    scheduler.tick();
    await flush();
    expect(started).toBe(1);

    g.open();
    await flush();
    expect(finished).toBe(1);
    // Terminou, e o intervalo já passou: roda na conferida seguinte.
    scheduler.tick();
    await flush();
    expect(started).toBe(2);
  });

  it('não roda enquanto uma fonte de skipWhileSyncing sincroniza; roda assim que ela termina', async () => {
    const g = gate();
    const { sync, scheduler } = setup(g.opened);
    let ran = 0;
    let free = 0;
    scheduler.registerJob(job('abertos', async () => void ran++, { skipWhileSyncing: ['mrs'] }));
    scheduler.registerJob(job('livre', async () => void free++, { skipWhileSyncing: ['p:horas:horas'] }));

    // A primeira conferida começa o sync dos MRs: a tarefa espera, a outra não.
    scheduler.tick();
    await flush();
    expect(sync.running()).toContain('mrs');
    expect(ran).toBe(0);
    expect(free).toBe(1);
    scheduler.tick();
    await flush();
    expect(ran).toBe(0);

    g.open();
    await flush();
    await flush();
    scheduler.tick();
    await flush();
    expect(ran).toBe(1);
  });

  it('a tarefa que falha vai para o log e roda de novo no intervalo seguinte', async () => {
    const { ctx, scheduler } = jobsOnly();
    let ran = 0;
    scheduler.registerJob(
      job('quebrada', async () => {
        ran++;
        throw new Error('glab saiu com código 1');
      }),
    );
    // Uma que lança antes de devolver a promessa também não derruba a conferida.
    scheduler.registerJob(
      job('pior', () => {
        throw new Error('quebrou antes');
      }),
    );
    expect(() => scheduler.tick()).not.toThrow();
    await flush();
    const warnings = ctx.logs.filter((l) => l.startsWith('warn:')).join('\n');
    expect(warnings).toMatch(/quebrada falhou: glab saiu com código 1/);
    expect(warnings).toMatch(/pior falhou: quebrou antes/);
    ctx.advance(300_000);
    scheduler.tick();
    await flush();
    expect(ran).toBe(2);
  });

  it('a tarefa travada é abortada depois do tempo máximo e pode rodar de novo', async () => {
    const { ctx, scheduler } = jobsOnly({ jobTimeoutMs: 20 });
    const signals: AbortSignal[] = [];
    scheduler.registerJob(
      job('travada', (signal) => {
        signals.push(signal);
        return new Promise(() => {});
      }),
    );
    scheduler.tick();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(signals[0]?.aborted).toBe(true);
    expect(ctx.logs.some((l) => l.startsWith('warn:') && l.includes('travada passou do tempo'))).toBe(true);
    ctx.advance(300_000);
    scheduler.tick();
    expect(signals).toHaveLength(2);
    scheduler.stop();
  });

  it('unregisterJob e stop abortam o que está rodando; depois do stop nada mais começa', async () => {
    const { ctx, scheduler } = jobsOnly();
    const signals: Record<string, AbortSignal> = {};
    const hang = (id: string) =>
      job(id, (signal) => {
        signals[id] = signal;
        return new Promise(() => {});
      });
    scheduler.registerJob(hang('a'));
    scheduler.registerJob(hang('b'));
    scheduler.tick();
    scheduler.unregisterJob('a');
    expect(signals.a?.aborted).toBe(true);
    expect(signals.b?.aborted).toBe(false);
    scheduler.stop();
    expect(signals.b?.aborted).toBe(true);

    let ran = 0;
    scheduler.registerJob(job('c', async () => void ran++));
    ctx.advance(600_000);
    scheduler.tick();
    await flush();
    expect(ran).toBe(0);
    // Abortar não é falha: nada no log.
    expect(ctx.logs.filter((l) => l.startsWith('warn:'))).toEqual([]);
  });

  it('intervals: os do núcleo, os das fontes e os das tarefas, sem repetir chave', () => {
    const { sync, scheduler } = setup();
    sync.register({ id: 'p:horas:horas', label: 'Horas', timeoutMs: 1_000, intervalKey: 'p:horas:horas', interval: { default: 18_000, min: 900, max: 604_800 }, runSources: ['p:horas:horas'], run: async () => ({ ok: true, changed: null }) });
    scheduler.registerJob(job('openMrs', async () => {}, { label: 'MRs abertos (tarefa)', interval: OPEN_MRS_INTERVAL }));
    scheduler.registerJob(job('entregas:pipelines', async () => {}, { label: 'Pipelines', interval: { default: 30, min: 15, max: 3_600 } }));

    expect(scheduler.intervals()).toEqual([
      { key: 'cards', label: 'Cards e MRs', ...CARDS_INTERVAL },
      { key: 'openMrs', label: 'MRs abertos', ...OPEN_MRS_INTERVAL },
      { key: 'p:horas:horas', label: 'Horas', default: 18_000, min: 900, max: 604_800 },
      { key: 'job:entregas:pipelines', label: 'Pipelines', default: 30, min: 15, max: 3_600 },
    ]);
  });
});
