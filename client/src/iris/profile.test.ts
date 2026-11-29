// Fork (Iris): regras puras do perfil da Iris (números, conversa por sessão com as pendentes, linha do tempo).
import { describe, expect, it } from 'vitest';
import type { IrisChatMessage, IrisLine, IrisProfile, IrisQuestion, IrisStats, IrisTimelineItem } from '../../../shared/iris';
import { formatClock } from '../ui/format';
import { irisAsking } from './model';
import {
  activityView,
  chatItems,
  questionItems,
  QUESTION_ANSWERED_SHOWN_MS,
  formatIrisUsd,
  irisStatsView,
  NO_VALUE,
  openChatNotice,
  originLabel,
  profileFetchNeeded,
  roundText,
  spawnedItems,
  spawnedResult,
  timelineItems,
  whereText,
} from './profile';

const T0 = 1_790_000_000_000;

function stats(extra: Partial<IrisStats> = {}): IrisStats {
  return {
    toolCallsToday: 1234,
    tokensInToday: 12_340,
    tokensOutToday: 1_250_000,
    agentsSpawnedToday: 2,
    callsToday: 9,
    firstActivityToday: T0,
    costTodayUsd: 0.42,
    costMonthUsd: 12.5,
    dailyBudgetUsd: 5,
    remainingTodayUsd: 4.58,
    ...extra,
  };
}

const msg = (id: string, role: IrisChatMessage['role'], text: string, at: number, extra: Partial<IrisChatMessage> = {}): IrisChatMessage => ({ id, role, text, at, ...extra });
const userLine = (id: string, text: string, at: number, extra: Partial<IrisLine> = {}): IrisLine => ({ id, from: 'user', text, at, delivery: 'sent', ...extra });

function profile(work: IrisChatMessage[] = [], casual: IrisChatMessage[] = []): Pick<IrisProfile, 'chat'> {
  return { chat: { work, casual } };
}

describe('números', () => {
  it('dinheiro com 2 casas; abaixo de um centavo, 4', () => {
    expect(formatIrisUsd(1.234)).toBe('US$ 1,23');
    expect(formatIrisUsd(0)).toBe('US$ 0,00');
    expect(formatIrisUsd(0.01)).toBe('US$ 0,01');
    expect(formatIrisUsd(0.0042)).toBe('US$ 0,0042');
    expect(formatIrisUsd(Number.NaN)).toBe('US$ 0,00');
  });

  it('hoje: ferramentas, tokens com k/M, agentes disparados e o início como hora', () => {
    const v = irisStatsView(stats())!;
    expect(v.today).toEqual({ tools: '1.234', tokensIn: '12,3 k', tokensOut: '1,3 M', spawned: '2', start: formatClock(T0, false) });
  });

  it('sem atividade hoje, o início é "—"', () => {
    expect(irisStatsView(stats({ firstActivityToday: undefined }))!.today.start).toBe(NO_VALUE);
  });

  it('consumo com orçamento diário: o saldo e a legenda do orçamento', () => {
    const v = irisStatsView(stats())!;
    expect(v.usage).toEqual({ month: 'US$ 12,50', today: 'US$ 0,42', remaining: 'US$ 4,58', caption: 'do orçamento diário de US$ 5,00' });
  });

  it('orçamento sem o saldo: calcula o que sobra (nunca negativo)', () => {
    expect(irisStatsView(stats({ remainingTodayUsd: undefined, costTodayUsd: 1.5 }))!.usage.remaining).toBe('US$ 3,50');
    expect(irisStatsView(stats({ remainingTodayUsd: undefined, costTodayUsd: 9 }))!.usage.remaining).toBe('US$ 0,00');
  });

  it('sem orçamento diário: o saldo vira "—"', () => {
    const v = irisStatsView(stats({ dailyBudgetUsd: 0, remainingTodayUsd: undefined }))!;
    expect(v.usage.remaining).toBe(NO_VALUE);
    expect(v.usage.caption).toBe('sem orçamento diário');
  });

  it('sem números, nada', () => {
    expect(irisStatsView(undefined)).toBeNull();
  });
});

describe('conversa por sessão', () => {
  it('mostra a conversa da sessão escolhida, da mais antiga para a mais recente', () => {
    const p = profile([msg('b', 'iris', 'oi!', T0 + 2), msg('a', 'user', 'olá', T0 + 1, { origin: 'mobile' })], [msg('c', 'user', 'bom dia', T0)]);
    expect(chatItems(p, [], 'work').map((m) => [m.key, m.side, m.origin])).toEqual([
      ['c:a', 'user', 'celular'],
      ['c:b', 'iris', ''],
    ]);
    expect(chatItems(p, [], 'casual').map((m) => m.text)).toEqual(['bom dia']);
  });

  it('aviso, origem e erro de cada mensagem', () => {
    const p = profile([msg('n', 'iris', 'PR aberto', T0, { notice: true }), msg('e', 'iris', 'deu ruim', T0 + 1, { error: 'timeout', origin: 'Caio' })]);
    const [n, e] = chatItems(p, [], 'work');
    expect(n).toMatchObject({ notice: true, error: '' });
    expect(e).toMatchObject({ notice: false, error: 'timeout', origin: 'Caio' });
  });

  it('as mensagens mandadas daqui entram no fim da sessão delas como pendentes', () => {
    const p = profile([msg('a', 'iris', 'oi', T0)]);
    const lines = [
      userLine('u1', 'faz o deploy', T0 + 10, { mode: 'work' }),
      userLine('u2', 'e o filme?', T0 + 20, { mode: 'casual' }),
      userLine('u3', 'sem sessão = trabalho', T0 + 30),
      { id: 'i1', from: 'iris', text: 'fala dela', at: T0 + 40 } as IrisLine,
    ];
    const work = chatItems(p, lines, 'work');
    expect(work.map((m) => [m.key, m.pending, m.origin])).toEqual([
      ['c:a', '', ''],
      ['p:u1', 'sent', 'escritório'],
      ['p:u3', 'sent', 'escritório'],
    ]);
    expect(chatItems(p, lines, 'casual').map((m) => m.key)).toEqual(['p:u2']);
  });

  it('a pendente que falhou mostra o erro', () => {
    const [m] = chatItems(profile(), [userLine('u', 'oi', T0, { delivery: 'failed', error: 'connect ECONNREFUSED' })], 'work');
    expect(m).toMatchObject({ pending: 'failed', error: 'connect ECONNREFUSED' });
  });

  it('sai das pendentes quando entra na conversa de verdade (pelo id, pelo texto ou pela resposta)', () => {
    const lines = [
      userLine('u1', 'pelo id', T0),
      userLine('u2', 'pelo  texto', T0),
      userLine('u3', 'pela resposta', T0, { delivery: 'answered' }),
      { id: 'r3', from: 'iris', text: 'feito!', at: T0 + 5, replyTo: 'u3' } as IrisLine,
      userLine('u4', 'ainda não', T0, { delivery: 'answered' }),
    ];
    const p = profile([msg('u1', 'user', 'pelo id', T0 + 1), msg('x', 'user', 'pelo texto', T0 + 2), msg('y', 'iris', 'feito!', T0 + 6)]);
    expect(chatItems(p, lines, 'work').filter((m) => m.pending).map((m) => [m.key, m.pending])).toEqual([['p:u4', 'answered']]);
  });

  it('o mesmo texto mandado muito antes não esconde a pendente', () => {
    const p = profile([msg('x', 'user', 'oi', T0 - 10 * 60_000)]);
    expect(chatItems(p, [userLine('u', 'oi', T0)], 'work').map((m) => m.key)).toEqual(['c:x', 'p:u']);
  });

  it('sem perfil ainda, só as pendentes', () => {
    expect(chatItems(null, [userLine('u', 'oi', T0)], 'work').map((m) => m.key)).toEqual(['p:u']);
  });

  it('origem em palavras', () => {
    expect(originLabel('mobile')).toBe('celular');
    expect(originLabel('office')).toBe('escritório');
    expect(originLabel('Rafaela')).toBe('Rafaela');
    expect(originLabel(undefined)).toBe('');
  });
});

describe('linha do tempo e sessões abertas', () => {
  const item = (at: number, text: string, kind: IrisTimelineItem['kind'] = 'tool'): IrisTimelineItem => ({ at, icon: '🔧', text, kind });

  it('da mais recente para a mais antiga; no mesmo instante, a que veio depois primeiro', () => {
    const list = [item(T0, 'a'), item(T0 + 2, 'b'), item(T0 + 1, 'c'), item(T0 + 2, 'd')];
    expect(timelineItems(list).map((t) => t.text)).toEqual(['d', 'b', 'c', 'a']);
    expect(list.map((t) => t.text)).toEqual(['a', 'b', 'c', 'd']);
    expect(timelineItems(undefined)).toEqual([]);
  });

  it('sessões abertas das mais recentes para as mais antigas, com o resultado', () => {
    const s = [
      { id: '1', name: 'a', folder: 'C:/x', at: T0, ok: true },
      { id: '2', name: 'b', folder: 'C:/y', at: T0 + 5, ok: false, error: 'pasta não existe' },
    ];
    expect(spawnedItems(s).map((x) => x.id)).toEqual(['2', '1']);
    expect(spawnedResult(s[0])).toBe('abriu');
    expect(spawnedResult(s[1])).toBe('não abriu: pasta não existe');
    expect(spawnedResult({ ok: false })).toBe('não abriu');
  });
});

describe('agora, vida social e ações', () => {
  it('o "fazendo agora" com o tempo e quem pediu', () => {
    expect(activityView({ icon: '🔧', text: 'Lendo os cards', since: T0 - 5 * 60_000, by: 'você' }, T0)).toEqual({ icon: '🔧', text: 'Lendo os cards', meta: 'há 5 min · pedido de: você' });
    expect(activityView({ icon: '', text: '  ', since: T0 }, T0)).toBeNull();
    expect(activityView(undefined, T0)).toBeNull();
  });

  it('onde ela está, em palavras', () => {
    expect(whereText({ kind: 'desk' })).toBe('💁 No balcão da recepção');
    expect(whereText({ kind: 'solo', what: 'coffee' })).toBe('☕ Na copa, tomando um café');
    expect(whereText({ kind: 'round', round: 'kitchen', program: null, with: ['Rafaela', 'Bia'], going: true })).toBe('☕ Papo na copa com Rafaela, Bia (a caminho)');
    expect(whereText({ kind: 'round', round: 'tv', program: 'futebol', with: [], going: false })).toBe('📺 Vendo futebol na TV');
  });

  it('uma roda recente', () => {
    expect(roundText({ kind: 'talk', program: null, with: ['Caio'] })).toBe('💬 Conversando com Caio');
  });

  it('busca o perfil ao abrir e quando a revisão muda (uma de cada vez)', () => {
    expect(profileFetchNeeded({ open: true, inflight: false, loadedRev: null, rev: 0 })).toBe(true);
    expect(profileFetchNeeded({ open: true, inflight: false, loadedRev: 3, rev: 3 })).toBe(false);
    expect(profileFetchNeeded({ open: true, inflight: false, loadedRev: 3, rev: 4 })).toBe(true);
    expect(profileFetchNeeded({ open: true, inflight: true, loadedRev: 3, rev: 4 })).toBe(false);
    expect(profileFetchNeeded({ open: false, inflight: false, loadedRev: null, rev: 4 })).toBe(false);
    expect(profileFetchNeeded({ open: true, inflight: false, loadedRev: null, rev: undefined })).toBe(false);
  });

  it('o aviso do "Abrir chat"', () => {
    expect(openChatNotice(200, { ok: true, mode: 'casual' }, 'casual')).toEqual({ level: 'success', text: 'A Iris abriu o chat (Casual) no computador.' });
    expect(openChatNotice(502, { error: 'fetch failed' }, 'work')).toEqual({ level: 'warn', text: 'Não deu para abrir o chat da Iris: fetch failed' });
    expect(openChatNotice(503, { error: 'x' }, 'work').text).toBe('A Iris não está conectada ao escritório agora.');
  });
});

describe('perguntas da Iris ao usuário na conversa', () => {
  const q = (id: string, mode: 'work' | 'casual', createdAt: number, answeredAt?: number): IrisQuestion => ({
    id,
    mode,
    createdAt,
    questions: [{ index: 0, question: `${id}?`, options: [{ index: 0, label: 'Sim' }] }],
    ...(answeredAt !== undefined ? { answered: { at: answeredAt, outcome: 'ok', decisions: ['Sim'] } } : {}),
  });

  it('pendentes em qualquer sessão; respondidas só na sessão delas e por um tempo, antes das pendentes', () => {
    const now = 10 * 60 * 60_000;
    const list = [q('p2', 'casual', 20), q('p1', 'work', 10), q('r1', 'work', 1, now - 1_000), q('r2', 'casual', 2, now - 1_000), q('velha', 'work', 0, now - QUESTION_ANSWERED_SHOWN_MS - 1)];
    expect(questionItems(list, 'work', now).map((x) => x.id)).toEqual(['r1', 'p1', 'p2']);
    expect(questionItems(undefined, 'work', now)).toEqual([]);
  });

  it('o balão "Responder uma pergunta" só com a Iris no ar e uma pergunta pendente', () => {
    expect(irisAsking({ online: true, questions: [q('a', 'work', 1)] })).toBe(true);
    expect(irisAsking({ online: true, questions: [q('a', 'work', 1, 2)] })).toBe(false);
    expect(irisAsking({ online: false, questions: [q('a', 'work', 1)] })).toBe(false);
    expect(irisAsking(undefined)).toBe(false);
  });
});
