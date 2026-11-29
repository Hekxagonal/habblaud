import { describe, expect, it, vi } from 'vitest';
import { IRIS_OFFLINE_MS, irisRoomCards, irisTaskFor, normPath, type IrisInfo } from '../../shared/iris';
import { IrisBridge, localCallback, parseTask } from './bridge';

const cb = { url: 'http://127.0.0.1:47803/office', token: 't0k' };

function make(deliver = vi.fn(async () => {})) {
  let now = 1_000_000;
  const onChange = vi.fn();
  const bridge = new IrisBridge({ onChange, deliver, now: () => now });
  return { bridge, onChange, deliver, advance: (ms: number) => (now += ms), at: () => now };
}

describe('IrisBridge', () => {
  it('fica fora do snapshot até a Iris mandar o primeiro estado', () => {
    const { bridge } = make();
    expect(bridge.info()).toBeUndefined();
    bridge.setState({ protocol: 1, name: 'Iris', mood: 'thinking', tasks: [] });
    expect(bridge.info()).toMatchObject({ online: true, name: 'Iris', mood: 'thinking', canChat: false });
  });

  it('recusa protocolo mais novo e ignora campos inválidos', () => {
    const { bridge } = make();
    expect(() => bridge.setState({ protocol: 99 })).toThrow(/protocolo/);
    bridge.setState({ protocol: 1, mood: 'dançando', emotion: 'raiva', tasks: [{ id: 'x' }, { id: 't1', status: 'working', title: 'A' }] });
    const info = bridge.info()!;
    expect(info.mood).toBe('idle');
    expect(info.emotion).toBe('neutral');
    expect(info.tasks.map((t) => t.id)).toEqual(['t1']);
  });

  it('sai do ar sem estado novo e volta quando ele chega', () => {
    const { bridge, onChange, advance } = make();
    bridge.setState({ protocol: 1, mood: 'speaking', callback: cb });
    onChange.mockClear();
    advance(IRIS_OFFLINE_MS + 1);
    bridge.tick();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(bridge.info()).toMatchObject({ online: false, mood: 'idle', canChat: false });
    bridge.setState({ protocol: 1 });
    expect(bridge.info()?.online).toBe(true);
  });

  it('guarda as falas, sem repetir id, e marca a mensagem respondida', async () => {
    const { bridge, deliver } = make();
    bridge.setState({ protocol: 1, callback: cb });
    const asked = await bridge.message({ text: ' oi Iris ' });
    expect(deliver).toHaveBeenCalledWith(cb, { kind: 'message', id: asked.id, text: 'oi Iris', mode: 'work' });
    expect(asked.delivery).toBe('sent');
    bridge.say({ id: 'r1', text: 'Oi!', emotion: 'joy', replyTo: asked.id });
    bridge.say({ id: 'r1', text: 'Oi de novo' });
    const lines = bridge.info()!.lines;
    expect(lines.map((l) => [l.from, l.text])).toEqual([
      ['user', 'oi Iris'],
      ['iris', 'Oi!'],
    ]);
    expect(lines[0].delivery).toBe('answered');
  });

  it('mensagem sem a Iris conectada é recusada; falha na entrega fica registrada', async () => {
    const { bridge } = make(vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }));
    await expect(bridge.message({ text: 'oi' })).rejects.toThrow(/não está conectada/);
    bridge.setState({ protocol: 1, callback: cb });
    const line = await bridge.message({ text: 'oi' });
    expect(line).toMatchObject({ delivery: 'failed', error: 'ECONNREFUSED' });
  });

  it('o adeus tira do ar e esquece o callback', () => {
    const { bridge } = make();
    bridge.setState({ protocol: 1, callback: cb });
    bridge.goodbye();
    expect(bridge.info()).toMatchObject({ online: false, canChat: false });
  });

  it('guarda no máximo 40 falas', () => {
    const { bridge } = make();
    bridge.setState({ protocol: 1 });
    for (let i = 0; i < 50; i++) bridge.say({ text: `fala ${i}` });
    const lines = bridge.info()!.lines;
    expect(lines).toHaveLength(40);
    expect(lines[0].text).toBe('fala 10');
  });
});

describe('validação', () => {
  it('callback só no próprio computador', () => {
    expect(localCallback(cb)).toEqual(cb);
    expect(localCallback({ url: 'http://192.168.0.2:47803/office', token: 'x' })).toBeUndefined();
    expect(localCallback({ url: 'https://127.0.0.1/office', token: 'x' })).toBeUndefined();
    expect(localCallback({ url: 'http://127.0.0.1/office' })).toBeUndefined();
  });

  it('tarefa: data em ISO ou epoch, card com link só http(s)', () => {
    const t = parseTask({ id: 't', status: 'waiting', updatedAt: '2026-11-28T10:00:00.000Z', card: { id: 'local:1', ref: 'L-1', url: 'javascript:alert(1)' } });
    expect(t?.updatedAt).toBe(Date.parse('2026-11-28T10:00:00.000Z'));
    expect(t?.card).toEqual({ id: 'local:1', ref: 'L-1', title: 'L-1' });
  });
});

describe('ligação com os agentes', () => {
  const iris: IrisInfo = {
    online: true,
    name: 'Iris',
    mood: 'idle',
    emotion: 'neutral',
    canChat: true,
    lastSeenAt: 0,
    lines: [],
    mode: 'work',
    profileRev: 0,
    spawnedCount: 0,
    emotionSeq: 0,
    tasks: [
      { id: 'velha', title: 'Velha', status: 'done', sessionId: 's1', updatedAt: 1, card: { id: 'c0', ref: 'L-1', title: 'antigo' } },
      { id: 'nova', title: 'Nova', status: 'working', sessionId: 's1', cwd: 'C:\\repos\\app', updatedAt: 2, card: { id: 'c1', ref: 'L-2', title: 'novo' } },
      { id: 'sem-sessao', title: 'Pasta', status: 'waiting', cwd: 'C:/repos/outro/', updatedAt: 3, card: { id: 'c2', ref: 'L-3', title: 'outro' } },
    ],
  };

  it('pela sessão, preferindo a aberta', () => {
    expect(irisTaskFor(iris, { sessionId: 's1', roomId: 'x', kind: 'main' })?.id).toBe('nova');
    expect(irisTaskFor(iris, { sessionId: 's1', roomId: 'x', kind: 'sub' })).toBeUndefined();
  });

  it('sem sessão conhecida, pela pasta (Windows sem diferença de barra ou maiúscula)', () => {
    expect(irisTaskFor(iris, { sessionId: 's9', roomId: 'c:/Repos/Outro', kind: 'main' })?.id).toBe('sem-sessao');
    expect(irisRoomCards(iris, 'C:/repos/app').map((c) => c.ref)).toEqual(['L-2']);
    expect(normPath('/home/eu/App/')).toBe('/home/eu/App');
  });
});

describe('perfil da Iris', () => {
  it('guarda atividade, números, conversas, sessões e linha do tempo; profileRev só sobe quando o perfil muda', async () => {
    const { bridge, deliver } = make();
    bridge.setState({
      protocol: 1,
      callback: cb,
      mode: 'casual',
      activity: { icon: '🔧', text: 'Olhando os cards', since: 5, by: 'você' },
      stats: { toolCallsToday: 3, tokensInToday: 1200, tokensOutToday: 300, agentsSpawnedToday: 1, callsToday: 2, costTodayUsd: 0.12, costMonthUsd: 4.5, dailyBudgetUsd: 2, remainingTodayUsd: 1.88, firstActivityToday: '2026-11-28T08:00:00Z' },
      chat: { work: [{ id: 'm1', role: 'user', text: 'oi', at: 1 }, { id: 'x', role: 'robô', text: 'x' }], casual: [{ id: 'm2', role: 'iris', text: 'olá', at: 2, notice: true }] },
      spawned: [{ id: 'abc', name: 'Iris: teste', folder: 'C:/x', at: 3, ok: true, card: 'L-1' }],
      timeline: [{ at: 4, icon: '💬', text: 'Pedido seu', kind: 'request' }, { at: 5, text: 'sem tipo' }],
    });
    const info = bridge.info()!;
    expect(info).toMatchObject({ mode: 'casual', spawnedCount: 1, activity: { text: 'Olhando os cards', by: 'você' }, stats: { toolCallsToday: 3, remainingTodayUsd: 1.88 } });
    expect(info.stats?.firstActivityToday).toBe(Date.parse('2026-11-28T08:00:00Z'));
    const rev = info.profileRev;
    const p = bridge.profile()!;
    expect(p.chat.work.map((m) => m.id)).toEqual(['m1']);
    expect(p.chat.casual[0]).toMatchObject({ role: 'iris', notice: true });
    expect(p.timeline).toHaveLength(1);
    bridge.setState({ protocol: 1, activity: { icon: '💤', text: 'À toa', since: 9 } });
    expect(bridge.info()!.profileRev).toBe(rev);
    bridge.setState({ protocol: 1, timeline: [] });
    expect(bridge.info()!.profileRev).toBe(rev + 1);
    await bridge.message({ text: 'na casual', mode: 'casual' });
    expect(deliver).toHaveBeenLastCalledWith(cb, expect.objectContaining({ kind: 'message', mode: 'casual' }));
    await bridge.openChat({ mode: 'work' });
    expect(deliver).toHaveBeenLastCalledWith(cb, { kind: 'open-chat', mode: 'work' });
  });

  it('abrir o chat sem a Iris conectada é recusado', async () => {
    const { bridge } = make();
    await expect(bridge.openChat({})).rejects.toThrow(/não está conectada/);
  });
});

describe('modelo 3D da Iris', () => {
  it('repassa os arquivos da Iris com o token e o etag; recusa rota estranha e Iris fora do ar', async () => {
    const calls: [string, Record<string, string>][] = [];
    const fetchAvatar = vi.fn(async (url: string, headers: Record<string, string>) => {
      calls.push([url, headers]);
      return { status: 200, type: 'model/gltf-binary', body: Buffer.from('glb'), etag: '"1-2"' };
    });
    const bridge = new IrisBridge({ onChange: () => {}, deliver: vi.fn(async () => {}), fetchAvatar });
    await expect(bridge.avatar('/model')).rejects.toThrow(/não está conectada/);
    bridge.setState({ protocol: 1, callback: cb, emotionSeq: 7, avatar: { version: 'azure.vrm:10:20' } });
    expect(bridge.info()).toMatchObject({ emotionSeq: 7, avatarVersion: 'azure.vrm:10:20' });
    const r = await bridge.avatar('/model', '"0-0"');
    expect(r).toMatchObject({ status: 200, etag: '"1-2"' });
    expect(calls[0]).toEqual(['http://127.0.0.1:47803/avatar/model', { Authorization: 'Bearer t0k', 'If-None-Match': '"0-0"' }]);
    await bridge.avatar('/clip/idle_flying');
    expect(calls[1][0]).toBe('http://127.0.0.1:47803/avatar/clip/idle_flying');
    await expect(bridge.avatar('/../task')).rejects.toThrow(/rota desconhecida/);
    await expect(bridge.avatar('/clip/../../x')).rejects.toThrow(/rota desconhecida/);
  });
});

describe('IrisBridge: perguntas da Iris ao usuário', () => {
  const question = {
    id: 'q-1',
    mode: 'casual',
    createdAt: 5,
    questions: [{ index: 0, question: 'Qual cor?', header: 'Cor', options: [{ index: 0, label: 'Azul' }, { index: 1, label: 'Verde', description: 'a do mato' }] }],
  };

  it('guarda as perguntas do estado (validadas) e as põe no snapshot', () => {
    const { bridge } = make();
    bridge.setState({ protocol: 1, callback: cb, questions: [question, { id: 'sem-perguntas', questions: [] }, { questions: question.questions }] });
    const info = bridge.info()!;
    expect(info.questions).toEqual([{ id: 'q-1', mode: 'casual', createdAt: 5, questions: question.questions }]);
    bridge.setState({ protocol: 1, questions: [] });
    expect(bridge.info()!.questions).toBeUndefined();
  });

  it('entrega a resposta ao callback da Iris e já mostra a pergunta respondida', async () => {
    const { bridge, deliver, onChange } = make();
    bridge.setState({ protocol: 1, callback: cb, questions: [question] });
    onChange.mockClear();
    await expect(bridge.answer({ id: 'q-1', answers: [{ question: 0, options: [1] }] })).resolves.toEqual({ ok: true });
    expect(deliver).toHaveBeenCalledWith(cb, { kind: 'answer', id: 'q-1', answers: [{ question: 0, options: [1] }] });
    expect(onChange).toHaveBeenCalled();
    expect(bridge.info()!.questions![0].answered).toMatchObject({ outcome: expect.stringContaining('escritório'), decisions: ['Cor: Verde'] });
    await expect(bridge.answer({ id: 'q-1', answers: [{ question: 0, options: [0] }] })).rejects.toMatchObject({ status: 409 });
  });

  it('"Prefiro não responder" vai como decline; resposta inválida, desconhecida ou já dada em outro lugar não passa', async () => {
    const deliver = vi.fn(async () => {});
    const { bridge } = make(deliver);
    bridge.setState({ protocol: 1, callback: cb, questions: [question, { ...question, id: 'q-2' }] });
    await expect(bridge.answer({ id: 'q-1', answers: [{ question: 0, options: [0, 1] }] })).rejects.toMatchObject({ status: 400 });
    await expect(bridge.answer({ id: 'nada', decline: true })).rejects.toMatchObject({ status: 404 });
    await bridge.answer({ id: 'q-1', decline: true });
    expect(deliver).toHaveBeenLastCalledWith(cb, { kind: 'answer', id: 'q-1', decline: true });
    deliver.mockRejectedValueOnce(new Error('a Iris respondeu 409'));
    await expect(bridge.answer({ id: 'q-2', answers: [{ question: 0, other: 'roxo' }] })).rejects.toMatchObject({ status: 409 });
    expect(bridge.info()!.questions!.find((q) => q.id === 'q-2')!.answered).toBeUndefined();
  });

  it('fora do ar não responde', async () => {
    const { bridge, advance } = make();
    bridge.setState({ protocol: 1, callback: cb, questions: [question] });
    advance(IRIS_OFFLINE_MS + 1);
    await expect(bridge.answer({ id: 'q-1', answers: [{ question: 0, options: [0] }] })).rejects.toMatchObject({ status: 503 });
  });
});
