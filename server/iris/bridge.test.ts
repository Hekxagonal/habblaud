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
    expect(deliver).toHaveBeenCalledWith(cb, { id: asked.id, text: 'oi Iris' });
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
