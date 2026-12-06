// Fork (Board): o serviço de sync e a conferida do sync automático, com fontes de mentira (sem az/glab, sem rede).
import { describe, expect, it } from 'vitest';
import type { SyncSourceId } from '../../shared/board';
import { autosyncCheck } from './autosync';
import { BoardError } from './ctx';
import { CARDS_INTERVAL, seedDefaults, setAutoSync, setSyncIntervals } from './settings';
import { openSyncRun, RETRY_AFTER_FAILURE_MS } from './sync';
import { createBoardSync, registerCardSources, type BoardSync, type RunnerOutcome, type SyncSourceDef } from './sync-service';
import { createTestCtx, type TestCtx } from './test-ctx';

const LONG = 60_000;
const HOURS: SyncSourceId = 'p:horas:horas';
const NAMES: SyncSourceId[] = ['azure', 'gitlab', HOURS, 'mrs'];
const START = Date.parse('2026-11-30T12:00:00.000Z');
const CARDS_MS = CARDS_INTERVAL.default * 1_000;
const HOURS_INTERVAL = { default: 3_600, min: 60, max: 86_400 };

type Runner = SyncSourceDef['run'];

/** O que cada fonte grava em sync_runs: os MRs gravam "mr", as outras o próprio id. */
const runSourceOf = (id: SyncSourceId): string => (id === 'mrs' ? 'mr' : id);

function def(id: SyncSourceId, run: Runner, over: Partial<SyncSourceDef> = {}): SyncSourceDef {
  const plugin = id.startsWith('p:');
  return { id, label: id, timeoutMs: LONG, intervalKey: plugin ? id : 'cards', interval: plugin ? HOURS_INTERVAL : CARDS_INTERVAL, runSources: [runSourceOf(id)], run, ...over };
}

// Um runner que termina quando o teste manda, contando as chamadas e quantos rodam ao mesmo tempo.
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

/** `record`: grava a rodada em sync_runs, como as fontes de verdade. */
function fakeSources(ctx: TestCtx, sync: BoardSync, wait: Promise<void> = Promise.resolve(), record = false) {
  const calls: Record<string, number> = Object.fromEntries(NAMES.map((n) => [n, 0]));
  let active = 0;
  let maxActive = 0;
  const runner =
    (id: SyncSourceId): Runner =>
    async (signal) => {
      calls[id]!++;
      active++;
      maxActive = Math.max(maxActive, active);
      const run = record ? openSyncRun(ctx, runSourceOf(id), 'acme', signal) : null;
      await wait;
      active--;
      run?.close({ ok: true, count: 1 });
      return { ok: true, changed: { added: 1, updated: 0, removed: 0 } };
    };
  for (const id of NAMES) sync.register(def(id, runner(id)));
  return { calls, runner, maxActive: () => maxActive };
}

function setup(wait?: Promise<void>, record = false) {
  const ctx = createTestCtx({ now: new Date(START) });
  const sync = createBoardSync(ctx);
  return { ctx, sync, ...fakeSources(ctx, sync, wait, record) };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const all = (n: number) => Object.fromEntries(NAMES.map((id) => [id, n]));

describe('serviço de sync', () => {
  it('dois pedidos ao mesmo tempo fazem um sync só; o segundo vem com joined', async () => {
    const g = gate();
    const { sync, calls } = setup(g.opened);

    const first = sync.request();
    const second = sync.request(['azure']);
    expect(sync.status().running).toBe(true);
    expect(sync.running()).toEqual(NAMES);
    expect(sync.busy()).toBe(true);
    g.open();
    const [a, b] = await Promise.all([first, second]);

    expect(calls).toEqual(all(1));
    expect(a.joined).toBe(false);
    expect(b.joined).toBe(true);
    expect(b.startedAt).toBe(a.startedAt);
    expect(Object.keys(a.sources)).toEqual(NAMES);
    expect(sync.status().running).toBe(false);
    expect(sync.running()).toEqual([]);
    expect(sync.busy()).toBe(false);
    expect(sync.last()).toBe(a);
  });

  it('fontes que o sync em andamento não cobre esperam e rodam depois, nunca junto', async () => {
    const g = gate();
    const { sync, calls, maxActive } = setup(g.opened);

    const azure = sync.request(['azure']);
    const hours = sync.request([HOURS]);
    const mrs = sync.request(['mrs']); // junta-se à rodada da fila
    await tick();
    expect(calls).toEqual({ ...all(0), azure: 1 });
    const status = sync.status();
    expect(status).toMatchObject({ running: true, queued: true });
    expect(status.sources.filter((s) => s.running).map((s) => s.id)).toEqual(['azure']);
    expect(status.sources.filter((s) => s.queued).map((s) => s.id)).toEqual([HOURS, 'mrs']);

    g.open();
    const [ra, rh, rm] = await Promise.all([azure, hours, mrs]);
    expect(calls).toEqual({ azure: 1, gitlab: 0, [HOURS]: 1, mrs: 1 });
    expect(maxActive()).toBe(2); // horas + mrs juntas, nunca com o azure
    expect(ra.joined).toBe(false);
    expect(rh.joined).toBe(false);
    expect(rm.joined).toBe(true);
    expect(rh.sources[HOURS] && rh.sources.mrs).toBeTruthy();
    expect(sync.status()).toMatchObject({ running: false, queued: false });
  });

  it('uma fonte que passa do tempo vem com timedOut e não segura as outras', async () => {
    let aborted: AbortSignal | undefined;
    const { sync } = setup();
    // O az sem a VPN: nunca responde sozinho.
    sync.register(
      def(
        'azure',
        (signal) => {
          aborted = signal;
          return new Promise(() => {});
        },
        { timeoutMs: 30 },
      ),
    );

    const result = await sync.request();
    expect(result.ok).toBe(false);
    expect(result.sources.azure).toMatchObject({ ok: false, timedOut: true, changed: null });
    expect(result.sources.azure?.error).toMatch(/tempo esgotado/);
    for (const id of ['gitlab', HOURS, 'mrs'] as const) {
      expect(result.sources[id]?.ok, id).toBe(true);
      expect(result.sources[id]?.changed).toEqual({ added: 1, updated: 0, removed: 0 });
    }
    expect(aborted?.aborted).toBe(true); // o runner fica sabendo que o resultado atrasado não vale
    expect(sync.status().sources.find((s) => s.id === 'azure')?.last).toMatchObject({ ok: false, error: expect.stringMatching(/tempo esgotado/) });
  });

  it('um erro de uma fonte vira ok:false só nela', async () => {
    const { ctx, sync } = setup();
    sync.register(def('gitlab', async () => Promise.reject(new Error('glab saiu com código 1'))));
    // Um runner que lança antes de devolver a promessa também não derruba o sync.
    sync.register(
      def('mrs', () => {
        throw new Error('quebrou antes');
      }),
    );
    const result = await sync.request(['azure', 'gitlab', 'mrs']);
    expect(result.ok).toBe(false);
    expect(result.sources.gitlab).toMatchObject({ ok: false, error: 'glab saiu com código 1', changed: null });
    expect(result.sources.mrs).toMatchObject({ ok: false, error: 'quebrou antes' });
    expect(result.sources.azure?.ok).toBe(true);
    expect(result.sources[HOURS]).toBeUndefined();
    expect(ctx.logs.some((l) => l.startsWith('warn:') && l.includes('glab saiu com código 1'))).toBe(true);
  });

  it('fonte desconhecida é recusada com 400 e nada roda', async () => {
    const { sync, calls } = setup();
    for (const sources of [['jira'], ['azure', 'p:horas:outra']] as SyncSourceId[][]) {
      const err = await sync.request(sources).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BoardError);
      expect((err as BoardError).status).toBe(400);
      expect((err as BoardError).message).toMatch(/fontes válidas: azure, gitlab, p:horas:horas, mrs/);
    }
    expect(calls).toEqual(all(0));
    // Lista vazia = todas.
    expect(Object.keys((await sync.request([])).sources)).toEqual(NAMES);
  });

  it('a lista de fontes muda com o serviço rodando', async () => {
    const g = gate();
    const { sync, calls } = setup(g.opened);
    sync.unregister('mrs');
    expect(sync.status().sources.map((s) => s.id)).toEqual(['azure', 'gitlab', HOURS]);

    // Uma fonte que sai da lista enquanto espera na fila volta como erro, sem derrubar as outras.
    const first = sync.request(['azure']);
    const second = sync.request(['gitlab', HOURS]);
    sync.unregister(HOURS);
    g.open();
    const [, r] = await Promise.all([first, second]);
    expect(r.sources.gitlab?.ok).toBe(true);
    expect(r.sources[HOURS]).toMatchObject({ ok: false, error: expect.stringMatching(/não registrada/) });
    expect(calls).toEqual({ azure: 1, gitlab: 1, [HOURS]: 0, mrs: 0 });

    // Sem `sources`, só as que estão registradas agora.
    expect(Object.keys((await sync.request()).sources)).toEqual(['azure', 'gitlab']);
  });

  it('onAfter roda depois de cada fonte que terminou bem; erro vai para o log', async () => {
    const { ctx, sync } = setup();
    sync.register(def('gitlab', async () => ({ ok: false, error: 'falhou', changed: null })));
    const seen: string[] = [];
    sync.onAfter(async (id, signal) => {
      seen.push(`${id}:${signal.aborted}`);
      if (id === 'mrs') throw new Error('plugin quebrou');
    });
    sync.onAfter(async (id) => {
      seen.push(`segundo:${id}`);
    });

    const result = await sync.request(['azure', 'gitlab', 'mrs']);
    expect(seen.sort()).toEqual(['azure:false', 'mrs:false', 'segundo:azure', 'segundo:mrs']);
    // O erro de quem roda depois não muda o resultado da fonte.
    expect(result.sources.mrs?.ok).toBe(true);
    expect(ctx.logs.some((l) => l.startsWith('warn:') && l.includes('plugin quebrou'))).toBe(true);
  });

  it('o que roda depois de uma fonte tem tempo máximo e não segura o sync', async () => {
    const ctx = createTestCtx({ now: new Date(START) });
    const sync = createBoardSync(ctx, { afterTimeoutMs: 20 });
    fakeSources(ctx, sync);
    let signalSeen: AbortSignal | undefined;
    sync.onAfter((_id, signal) => {
      signalSeen = signal;
      return new Promise(() => {});
    });
    const result = await sync.request(['azure']);
    expect(result.ok).toBe(true);
    expect(signalSeen?.aborted).toBe(true);
    expect(ctx.logs.some((l) => l.startsWith('warn:') && l.includes('passou do tempo'))).toBe(true);
  });

  it('onAfterRun roda uma vez no fim e o que devolve entra em extras', async () => {
    const { ctx, sync } = setup();
    const seen: string[][] = [];
    sync.onAfterRun(async (results) => {
      seen.push(Object.keys(results));
      return { repos: { scanned: 3 } };
    });
    sync.onAfterRun(async () => {
      throw new Error('etapa quebrou');
    });
    const result = await sync.request(['azure', 'gitlab']);
    expect(seen).toEqual([['azure', 'gitlab']]);
    expect(result.extras).toEqual({ repos: { scanned: 3 } });
    expect(result.ok).toBe(true);
    expect(ctx.logs.some((l) => l.startsWith('warn:') && l.includes('etapa quebrou'))).toBe(true);
  });
});

describe('autosync', () => {
  it('um autosync que vence durante um sync manual não roda em dobro', async () => {
    const g = gate();
    const { ctx, sync, calls } = setup(g.opened, true);
    sync.unregister(HOURS);
    const cards: SyncSourceId[] = ['azure', 'gitlab', 'mrs'];

    // Nunca rodou: tudo vencido.
    expect(sync.due()).toEqual(cards);
    const manual = sync.request(cards);
    expect(autosyncCheck(sync)).toBeNull(); // vencido, mas o sync manual está rodando
    ctx.advance(5_000);
    expect(autosyncCheck(sync)).toBeNull();

    g.open();
    await manual;
    const end = ctx.now().getTime();
    ctx.advance(5_000);
    expect(sync.due()).toEqual([]);
    expect(autosyncCheck(sync)).toBeNull(); // acabou de sincronizar: só vence no fim + intervalo
    expect(calls).toMatchObject({ azure: 1, gitlab: 1, mrs: 1 });

    ctx.setNow(end + CARDS_MS - 1);
    expect(autosyncCheck(sync)).toBeNull();
    ctx.setNow(end + CARDS_MS);
    const auto = autosyncCheck(sync);
    expect(auto).not.toBeNull();
    await auto;
    expect(calls).toMatchObject({ azure: 2, gitlab: 2, mrs: 2 });
  });

  it('desligado, não roda', () => {
    const { ctx, sync, calls } = setup();
    setAutoSync(ctx, false);
    expect(sync.due()).toEqual([]);
    expect(autosyncCheck(sync)).toBeNull();
    expect(calls.azure).toBe(0);
    expect(sync.status()).toMatchObject({ autoSync: false });
    expect(sync.status().sources.every((s) => s.nextAutoAt === null)).toBe(true);
  });

  it('um sync manual empurra o próximo automático só das fontes que sincronizou', async () => {
    const { ctx, sync } = setup(undefined, true);
    await sync.request();
    const end = ctx.now().getTime();

    // As horas têm intervalo próprio (1 h); os cards, 5 h.
    ctx.setNow(end + 3_600_000);
    expect(sync.due()).toEqual([HOURS]);
    // Sincronizar o gitlab à mão no meio do caminho empurra só o gitlab.
    ctx.setNow(end + 2 * 3_600_000);
    await sync.request(['gitlab', HOURS]);
    ctx.setNow(end + CARDS_MS);
    expect(sync.due()).toEqual(['azure', HOURS, 'mrs']);
    ctx.setNow(end + 2 * 3_600_000 + CARDS_MS);
    expect(sync.due()).toEqual(['azure', 'gitlab', HOURS, 'mrs']);
  });

  it('o intervalo das configurações vale na hora', async () => {
    const { ctx, sync } = setup(undefined, true);
    await sync.request(['azure']);
    const end = ctx.now().getTime();
    ctx.setNow(end + 20 * 60_000);
    expect(sync.due()).not.toContain('azure');
    setSyncIntervals(ctx, { cards: 15 * 60 });
    expect(sync.due()).toContain('azure');
    expect(sync.status().sources.find((s) => s.id === 'azure')?.nextAutoAt).toBe(new Date(ctx.now().getTime()).toISOString());
  });

  it('depois de uma falha, tenta de novo em 30 min (e não a cada conferida)', async () => {
    const { ctx, sync } = setup(undefined, true);
    await sync.request(['azure']);
    const firstEnd = ctx.now().getTime();

    // Falha gravando a rodada, como as fontes de verdade.
    let calls = 0;
    sync.register(
      def('azure', async (signal) => {
        calls++;
        openSyncRun(ctx, 'azure', 'acme', signal).close({ ok: false, error: 'az saiu com código 1' });
        return { ok: false, error: 'az saiu com código 1', changed: null };
      }),
    );
    ctx.setNow(firstEnd + CARDS_MS);
    expect(sync.due()).toContain('azure');
    await sync.request(['azure']);
    const failedAt = ctx.now().getTime();
    ctx.advance(5_000);
    expect(sync.due()).not.toContain('azure');
    ctx.setNow(failedAt + RETRY_AFTER_FAILURE_MS);
    expect(sync.due()).toContain('azure');
    expect(calls).toBe(1);
    const state = sync.status().sources.find((s) => s.id === 'azure')!;
    expect(state.last).toMatchObject({ ok: false, error: 'az saiu com código 1' });
    expect(state.lastOkAt).toBe(new Date(firstEnd).toISOString());
  });

  it('uma fonte que falha sem gravar em sync_runs também espera os 30 min', async () => {
    const { ctx, sync } = setup();
    sync.register(def(HOURS, async () => Promise.reject(new Error('plugin quebrou'))));
    expect(sync.due()).toContain(HOURS);
    await sync.request([HOURS]);
    ctx.advance(5_000);
    expect(sync.due()).not.toContain(HOURS);
    ctx.advance(RETRY_AFTER_FAILURE_MS);
    expect(sync.due()).toContain(HOURS);
  });

  it('depois de um sync manual, nextAutoSyncAt = fim + intervalo', async () => {
    const ctx = createTestCtx({ now: new Date(START) });
    const sync = createBoardSync(ctx);
    // 90 s de sync, contados no relógio do teste.
    const slowAzure: Runner = async (signal) => {
      const run = openSyncRun(ctx, 'azure', 'acme', signal);
      ctx.advance(90_000);
      run.close({ ok: true, count: 2 });
      return { ok: true, changed: { added: 0, updated: 2, removed: 0 } };
    };
    sync.register(def('azure', slowAzure, { timeoutMs: 180_000 }));

    const result = await sync.request(['azure']);
    const end = START + 90_000;
    expect(result.startedAt).toBe(new Date(START).toISOString());
    expect(result.finishedAt).toBe(new Date(end).toISOString());
    expect(result.nextAutoSyncAt).toBe(new Date(end + CARDS_MS).toISOString());
    expect(sync.status().sources[0]).toMatchObject({
      id: 'azure',
      running: false,
      queued: false,
      last: { startedAt: new Date(START).toISOString(), finishedAt: new Date(end).toISOString(), ok: true, error: null },
      lastOkAt: new Date(end).toISOString(),
      nextAutoAt: new Date(end + CARDS_MS).toISOString(),
    });

    setAutoSync(ctx, false);
    expect((await sync.request(['azure'])).nextAutoSyncAt).toBeNull();
  });

  it('o estado sai de sync_runs: vale depois de reiniciar o servidor', async () => {
    const { ctx, sync } = setup(undefined, true);
    await sync.request(['azure', 'mrs']);
    const end = ctx.now().getTime();

    // Outro serviço sobre o mesmo banco, sem nada na memória.
    const restarted = createBoardSync(ctx);
    fakeSources(ctx, restarted, undefined, true);
    ctx.setNow(end + 60_000);
    expect(restarted.due()).toEqual(['gitlab', HOURS]);
    const azure = restarted.status().sources.find((s) => s.id === 'azure')!;
    expect(azure.last).toMatchObject({ startedAt: new Date(end).toISOString(), finishedAt: new Date(end).toISOString(), ok: true, error: null });
    expect(azure.lastOkAt).toBe(new Date(end).toISOString());
    expect(azure.nextAutoAt).toBe(new Date(end + CARDS_MS).toISOString());
    // A fonte que nunca rodou: sem última rodada, e o próximo automático é já.
    expect(restarted.status().sources.find((s) => s.id === 'gitlab')).toMatchObject({ last: null, lastOkAt: null, nextAutoAt: new Date(end + 60_000).toISOString() });
  });

  it('uma origem que saiu da configuração não deixa a fonte vencida para sempre', async () => {
    const { ctx, sync } = setup();
    let origin = 'azure:acme';
    sync.register(
      def('mrs', async (signal) => {
        openSyncRun(ctx, 'mr', origin, signal).close({ ok: true, count: 1 });
        return { ok: true, changed: 1 };
      }),
    );
    await sync.request(['mrs']);
    // Semanas depois, a organização saiu do board.json e só o GitLab roda.
    ctx.advance(20 * 86_400_000);
    origin = 'gitlab:gitlab.example.com';
    expect(sync.due()).toContain('mrs');
    await sync.request(['mrs']);
    ctx.advance(60_000);
    expect(sync.due()).not.toContain('mrs');
    expect(sync.status().sources.find((s) => s.id === 'mrs')?.lastOkAt).toBe(new Date(ctx.now().getTime() - 60_000).toISOString());
  });

  it('intervals: um por chave, com os limites de cada fonte', () => {
    const { sync } = setup();
    expect(sync.intervals()).toEqual([
      { key: 'cards', label: 'azure', ...CARDS_INTERVAL },
      { key: HOURS, label: HOURS, ...HOURS_INTERVAL },
    ]);
  });
});

// --- As fontes de cards do núcleo, com o glab de mentira -------------------------------------------------------------

describe('registerCardSources', () => {
  const HOST = 'gitlab.example.com';
  const ME = { name: 'Ana Souza', userId: 7, username: 'ana.souza', email: 'ana.souza@acme.example' };
  const GITLAB = { gitlab: [{ host: HOST, me: ME }] };
  const issue = (id: number) => ({
    id,
    iid: id,
    title: `Issue ${id}`,
    state: 'opened',
    labels: [],
    web_url: `https://${HOST}/acme/loja/web/-/issues/${id}`,
    created_at: '2026-11-20T09:00:00.000Z',
    updated_at: '2026-11-30T10:00:00.000Z',
    author: { id: 8, username: 'bruno.lima' },
    assignees: [{ id: 7, username: 'ana.souza' }],
    references: { full: `acme/loja/web#${id}` },
  });

  function cards(config: unknown) {
    const ctx = createTestCtx({
      config,
      now: new Date(START),
      cli: (cli, args) => {
        if (cli !== 'glab') throw new Error(`comando inesperado: ${cli} ${args.join(' ')}`);
        return JSON.stringify(args[3]!.includes('assignee_id=7&state=opened') ? [issue(1), issue(2)] : []);
      },
    });
    seedDefaults(ctx);
    const sync = createBoardSync(ctx);
    registerCardSources(ctx, sync);
    return { ctx, sync };
  }

  it('sem nada configurado: as três fontes existem, respondem "não configurado" e o automático não as chama', async () => {
    const { ctx, sync } = cards({});
    expect(sync.status().sources.map((s) => [s.id, s.label])).toEqual([
      ['azure', 'Azure DevOps'],
      ['gitlab', 'GitLab'],
      ['jira', 'Jira'],
    ]);
    expect(sync.due()).toEqual([]);
    expect(sync.status().sources.every((s) => s.nextAutoAt === null)).toBe(true);

    const result = await sync.request();
    const outcome: RunnerOutcome = { ok: true, changed: null, note: 'não configurado' };
    expect(result.ok).toBe(true);
    expect(result.sources.azure).toMatchObject(outcome);
    expect(result.sources.gitlab).toMatchObject(outcome);
    expect(result.sources.jira).toMatchObject(outcome);
    expect(result.nextAutoSyncAt).toBeNull();
    expect(ctx.db.all('SELECT id FROM sync_runs')).toEqual([]);
    expect(ctx.calls).toEqual([]);
    expect(sync.due()).toEqual([]);
  });

  it('com um host do GitLab: sincroniza os cards, atualiza as pastas e marca o próximo automático', async () => {
    const { ctx, sync } = cards(GITLAB);
    expect(sync.due()).toEqual(['gitlab']);

    const result = await sync.request();
    expect(result.sources.gitlab).toMatchObject({ ok: true, changed: { added: 2, updated: 0, removed: 0 } });
    expect(result.sources.gitlab?.note).toBeUndefined();
    expect(result.sources.azure).toMatchObject({ ok: true, changed: null, note: 'não configurado' });
    // Sem reposRoot não há varredura de pastas.
    expect(result.extras).toEqual({ repos: { scanned: null, azureRepos: null, azureLinksChecked: null, errors: [] } });
    expect(ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')!.n).toBe(2);
    expect(result.nextAutoSyncAt).toBe(new Date(START + CARDS_MS).toISOString());
    expect(sync.due()).toEqual([]);

    // De novo, sem mudança na fonte.
    const again = await sync.request(['gitlab']);
    expect(again.sources.gitlab?.changed).toEqual({ added: 0, updated: 0, removed: 0 });
    expect(again.sources.azure).toBeUndefined();
  });

  it('o board.json muda com o servidor rodando: a fonte nova vence na hora', async () => {
    const { ctx, sync } = cards({});
    await sync.request();
    expect(sync.due()).toEqual([]);

    ctx.setConfig(GITLAB);
    expect(sync.due()).toEqual(['gitlab']);
    const result = await sync.request(sync.due());
    expect(result.sources.gitlab).toMatchObject({ ok: true, changed: { added: 2, updated: 0, removed: 0 } });

    // Um segundo host entra depois: a fonte vence de novo, mesmo tendo acabado de rodar.
    ctx.advance(60_000);
    expect(sync.due()).toEqual([]);
    ctx.setConfig({ gitlab: [...GITLAB.gitlab, { host: 'gitlab.outro.example', me: ME }] });
    expect(sync.due()).toEqual(['gitlab']);
  });

  it('a falha de um host aparece no erro da fonte, com a origem', async () => {
    const ctx = createTestCtx({
      config: { gitlab: [...GITLAB.gitlab, { host: 'gitlab.outro.example', me: ME }] },
      now: new Date(START),
      cli: (_cli, args) => {
        if (args[2] !== HOST) throw new Error('glab saiu com código 1: 401 Unauthorized');
        return '[]';
      },
    });
    seedDefaults(ctx);
    const sync = createBoardSync(ctx);
    registerCardSources(ctx, sync);
    const result = await sync.request(['gitlab']);
    expect(result.ok).toBe(false);
    expect(result.sources.gitlab).toMatchObject({ ok: false, error: 'gitlab.outro.example: glab saiu com código 1: 401 Unauthorized', changed: { added: 0, updated: 0, removed: 0 } });
    // O host que falhou tenta de novo em 30 min; o outro não segura a fonte.
    ctx.advance(RETRY_AFTER_FAILURE_MS - 1);
    expect(sync.due()).toEqual([]);
    ctx.advance(1);
    expect(sync.due()).toEqual(['gitlab']);
  });
});
