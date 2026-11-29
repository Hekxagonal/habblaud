// Fork (Iris): a pergunta de um agente à Iris (iris_ask) nos transcripts: a atividade, os sinais do parser, a ponte (só
// ao vivo) e o que NÃO vai ao Habblaud World.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { describeTool } from '../../shared/activity';
import { setIrisActivities } from '../../shared/iris-activity';
import { IRIS_ASK_TTL_MS, IRIS_PROTOCOL } from '../../shared/iris';
import type { AgentInfo } from '../../shared/types';
import { project, type WorldIdSource } from '../../shared/world/projection';
import { AccountsService } from '../accounts/service';
import { setQuiet } from '../log';
import { NameStore } from '../model/names';
import { GITHUB_LIVE_MS, Office } from '../model/office';
import { createTranscriptState, parseLine, type TranscriptSignal } from '../sources/transcript';
import { ClaudeWatcher, encodeCwd } from '../sources/watcher';
import { appendLines, L, tempDir, writeLines } from '../test/fixtures';
import { IrisAskLog, type IrisAskSignal } from './asks';
import { IrisBridge } from './bridge';

setQuiet(true);

const T0 = Date.parse('2026-11-29T04:45:02.000Z');
const QUESTION = 'Olá, Iris! Isto é um teste do escritório: responda só com uma frase curta.';

/** A chamada como o Claude Code grava (exemplo real, sem os campos que não importam). */
function askLine(id: string, message: string, at = T0, name = 'mcp__iris__iris_ask'): string {
  return JSON.stringify({
    type: 'assistant',
    uuid: `u-${id}`,
    timestamp: new Date(at).toISOString(),
    sessionId: 's1',
    message: { model: 'claude-opus-5-5', id: `msg-${id}`, type: 'message', role: 'assistant', content: [{ type: 'tool_use', id, name, input: { agent: 'Teste', message } }], stop_reason: 'tool_use' },
  });
}

/** O tool_result: o JSON da Iris num bloco de texto (com `toolUseResult` igual, como no exemplo). */
function resultLine(id: string, body: unknown, at = T0 + 2_000, error = false): string {
  const text = typeof body === 'string' ? body : JSON.stringify(body, null, 2);
  const content = [{ type: 'text', text }];
  return JSON.stringify({
    type: 'user',
    uuid: `r-${id}`,
    timestamp: new Date(at).toISOString(),
    sessionId: 's1',
    message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content, ...(error ? { is_error: true } : {}) }] },
    toolUseResult: content,
  });
}

function parse(lines: string[]): { signals: TranscriptSignal[]; texts: Array<{ text: string; detail?: string }> } {
  const state = createTranscriptState();
  const signals: TranscriptSignal[] = [];
  const texts: Array<{ text: string; detail?: string }> = [];
  for (const raw of lines) {
    const r = parseLine(state, raw, { idPrefix: 'a', now: T0 });
    signals.push(...r.signals);
    for (const a of r.activities) texts.push({ text: a.activity.text, ...(a.activity.detail ? { detail: a.activity.detail } : {}) });
  }
  return { signals, texts };
}

const iris = (s: TranscriptSignal[]) => s.filter((x): x is IrisAskSignal => x.type === 'irisAsk' || x.type === 'irisReply');

describe('iris_ask no transcript', () => {
  afterEach(() => setIrisActivities(true));

  it('a atividade: "💬 Perguntando à Iris: <começo>", com a pergunta inteira no detalhe', () => {
    const d = describeTool('mcp__iris__iris_ask', { agent: 'Teste', message: QUESTION });
    expect(d.icon).toBe('💬');
    expect(d.text.startsWith('Perguntando à Iris: Olá, Iris!')).toBe(true);
    expect(d.text.length).toBeLessThanOrEqual(46);
    expect(d.detail).toBe(QUESTION);
    expect(describeTool('mcp__iris__iris_notify', { agent: 'Teste', message: 'acabei' })).toMatchObject({ icon: '📝', text: 'Avisando a Iris', detail: 'acabei' });
    expect(describeTool('mcp__iris__iris_inbox', { agent: 'Teste' })).toMatchObject({ icon: '📬', text: 'Lendo recados da Iris' });
    expect(describeTool('mcp__iris__iris_status', {}).text).toBe('Consultando a Iris');
    // outro servidor com ferramenta de mesmo nome não é a Iris
    expect(describeTool('mcp__outra__iris_ask', { message: QUESTION }).text).toBe('outra: iris ask');
    // HABBLAUD_IRIS=0: o texto genérico do original
    setIrisActivities(false);
    expect(describeTool('mcp__iris__iris_ask', { message: QUESTION }).text).toBe('iris: iris ask');
  });

  it('pergunta e resposta (answered: true) viram os sinais irisAsk e irisReply', () => {
    const { signals, texts } = parse([
      askLine('toolu_1', QUESTION),
      resultLine('toolu_1', { answered: true, reply: 'Oi, Teste! Recebi sua mensagem, o canal do escritório está funcionando.', inbox: [] }),
    ]);
    expect(iris(signals)).toEqual([
      { type: 'irisAsk', toolUseId: 'toolu_1', question: QUESTION },
      { type: 'irisReply', toolUseId: 'toolu_1', outcome: 'answered', reply: 'Oi, Teste! Recebi sua mensagem, o canal do escritório está funcionando.' },
    ]);
    expect(texts[0].text.startsWith('Perguntando à Iris')).toBe(true);
  });

  it('answered: false é recusa (o reply é o motivo); erro da ferramenta é falha', () => {
    const { signals } = parse([
      askLine('toolu_2', 'Pode abrir um PR?'),
      resultLine('toolu_2', { answered: false, reply: 'Hoje o orçamento acabou.', inbox: [] }),
      askLine('toolu_3', 'E agora?'),
      resultLine('toolu_3', 'MCP error -32001: Request timed out', T0 + 3_000, true),
      askLine('toolu_4', 'Sem JSON?'),
      resultLine('toolu_4', 'uma resposta solta'),
    ]);
    expect(iris(signals).filter((s) => s.type === 'irisReply')).toEqual([
      { type: 'irisReply', toolUseId: 'toolu_2', outcome: 'refused', reply: 'Hoje o orçamento acabou.' },
      { type: 'irisReply', toolUseId: 'toolu_3', outcome: 'failed' },
      { type: 'irisReply', toolUseId: 'toolu_4', outcome: 'answered', reply: 'uma resposta solta' },
    ]);
  });

  it('mascara segredos na pergunta e na resposta', () => {
    const { signals } = parse([
      askLine('toolu_5', 'Use o token ghp_abcdefghijklmnopqrstuvwxyz0123 para isso'),
      resultLine('toolu_5', { answered: true, reply: 'Anotei o password=hunter2hunter2' }),
    ]);
    const [ask, reply] = iris(signals);
    expect(ask.type === 'irisAsk' && ask.question).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123');
    expect(reply.type === 'irisReply' && reply.reply).not.toContain('hunter2hunter2');
  });

  it('outras ferramentas (e outro servidor) não emitem nada', () => {
    const { signals } = parse([askLine('toolu_6', QUESTION, T0, 'mcp__iris__iris_notify'), resultLine('toolu_6', { ok: true }), askLine('toolu_7', QUESTION, T0, 'mcp__github__iris_ask')]);
    expect(iris(signals)).toEqual([]);
  });
});

describe('IrisBridge: perguntas dos agentes', () => {
  function bridge(clock: { now: number }) {
    let changes = 0;
    const b = new IrisBridge({ onChange: () => changes++, now: () => clock.now });
    return { b, changes: () => changes };
  }
  const online = (b: IrisBridge) => b.setState({ protocol: IRIS_PROTOCOL, name: 'Iris' });
  const ask = (id: string, question = QUESTION): IrisAskSignal => ({ type: 'irisAsk', toolUseId: id, question });

  it('só as ao vivo, com a Iris no ar, entram no snapshot; a resposta completa a pergunta', () => {
    const clock = { now: T0 + 1_000 };
    const { b, changes } = bridge(clock);
    // fora do ar: nada
    b.agentAsk('.claude:1', ask('t0'), T0, true);
    online(b);
    // carga inicial / releitura (live: false) e linha antiga: nada
    b.agentAsk('.claude:1', ask('t1'), T0, false);
    b.agentAsk('.claude:1', ask('t2'), clock.now - GITHUB_LIVE_MS - 1, true);
    expect(b.info()?.asks).toBeUndefined();
    // a resposta de uma pergunta que não entrou também não
    b.agentAsk('.claude:1', { type: 'irisReply', toolUseId: 't1', outcome: 'answered', reply: 'x' }, T0, true);
    expect(b.info()?.asks).toBeUndefined();
    const before = changes();
    b.agentAsk('.claude:1', ask('t3'), T0, true);
    expect(changes()).toBe(before + 1);
    expect(b.info()?.asks).toEqual([{ id: 't3', agentId: '.claude:1', question: QUESTION, at: T0 }]);
    b.agentAsk('.claude:1', { type: 'irisReply', toolUseId: 't3', outcome: 'refused', reply: 'sem orçamento' }, T0 + 2_000, true);
    expect(b.info()?.asks?.[0]).toMatchObject({ outcome: 'refused', reply: 'sem orçamento', repliedAt: T0 + 2_000 });
    // a mesma resposta de novo não muda nada
    const n = changes();
    b.agentAsk('.claude:1', { type: 'irisReply', toolUseId: 't3', outcome: 'answered', reply: 'outra' }, T0 + 3_000, true);
    expect(changes()).toBe(n);
  });

  it('as velhas saem (TTL) e a Iris fora do ar leva todas', () => {
    const clock = { now: T0 };
    const { b } = bridge(clock);
    online(b);
    b.agentAsk('a', ask('t1'), T0, true);
    clock.now = T0 + IRIS_ASK_TTL_MS + 1;
    online(b);
    b.tick();
    expect(b.info()?.asks).toBeUndefined();
    b.agentAsk('a', ask('t2'), clock.now, true);
    expect(b.info()?.asks).toHaveLength(1);
    b.goodbye();
    expect(b.info()?.asks).toBeUndefined();
    online(b);
    expect(b.info()?.asks).toBeUndefined();
  });

  it('IrisAskLog guarda poucas', () => {
    const log = new IrisAskLog();
    for (let i = 0; i < 12; i++) log.ask('a', `t${i}`, 'q', T0 + i);
    expect(log.list().map((a) => a.id)).toEqual(['t4', 't5', 't6', 't7', 't8', 't9', 't10', 't11']);
    expect(log.ask('a', 't11', 'q', T0)).toBe(false);
  });
});

describe('ClaudeWatcher → ponte: só a pergunta ao vivo', () => {
  it('a do boot não entra; a que chega depois entra, com a resposta', () => {
    const tmp = tempDir();
    try {
      const dir = join(tmp.dir, '.claude');
      const cwd = '/projetos/loja';
      mkdirSync(join(dir, 'sessions'), { recursive: true });
      mkdirSync(join(dir, 'projects', encodeCwd(cwd)), { recursive: true });
      let clock = Date.now();
      const now = () => clock;
      const late: { office?: Office } = {};
      const accounts = new AccountsService({ dirs: [dir], home: tmp.dir, env: {}, now, onChange: () => late.office?.markDirty() });
      const bridgeObj = new IrisBridge({ onChange: () => late.office?.markDirty(), now });
      const office = new Office({
        names: new NameStore(null),
        version: 'teste',
        startedAt: clock,
        accounts: (s) => accounts.list(s),
        sources: () => [],
        accountName: (id) => accounts.find(id)?.detected.name,
        now,
        iris: () => bridgeObj.info(),
      });
      late.office = office;
      const watcher = new ClaudeWatcher({
        accounts,
        office,
        inDocker: false,
        now,
        isAlive: () => true,
        watch: false,
        irisAsk: (id, sig, at, live) => bridgeObj.agentAsk(id, sig, at, live && !office.isBooting()),
      });
      bridgeObj.setState({ protocol: IRIS_PROTOCOL, name: 'Iris' });
      const path = join(dir, 'projects', encodeCwd(cwd), 'sess-a.jsonl');
      writeLines(path, [L.prompt('Pergunta à Iris', { at: clock - 6_000 }), askLine('toolu_old', 'antiga', clock - 5_000), resultLine('toolu_old', { answered: true, reply: 'velha' }, clock - 4_000)]);
      writeFileSync(join(dir, 'sessions', '100.json'), JSON.stringify({ pid: 100, sessionId: 'sess-a', cwd, startedAt: clock - 60_000, kind: 'interactive', status: 'busy' }));
      watcher.boot();
      office.commit();
      expect(bridgeObj.info()?.asks).toBeUndefined();
      clock += 1_000;
      appendLines(path, [askLine('toolu_new', QUESTION, clock)]);
      watcher.poll();
      const snap = office.commit().snapshot;
      const agent = snap.agents.find((a) => a.id === '.claude:100')!;
      expect(agent.activity?.text.startsWith('Perguntando à Iris')).toBe(true);
      expect(snap.iris?.asks).toEqual([{ id: 'toolu_new', agentId: '.claude:100', question: QUESTION, at: clock }]);
      clock += 2_000;
      appendLines(path, [resultLine('toolu_new', { answered: true, reply: 'Oi, Teste!' }, clock)]);
      watcher.poll();
      expect(office.commit().snapshot.iris?.asks?.[0]).toMatchObject({ outcome: 'answered', reply: 'Oi, Teste!' });
      watcher.stop();
    } finally {
      tmp.cleanup();
    }
  });
});

describe('Habblaud World: a pergunta não vai', () => {
  it('a projeção do prédio não leva o texto da pergunta nem da resposta', () => {
    const d = describeTool('mcp__iris__iris_ask', { agent: 'Teste', message: QUESTION });
    const a: AgentInfo = {
      id: '.claude:1',
      kind: 'main',
      roomId: '/projetos/loja',
      name: 'Marina',
      look: 'f',
      role: 'Agente principal',
      sessionId: 's1',
      account: '.claude',
      status: 'working',
      activity: { id: 'x1', at: T0, tool: 'mcp__iris__iris_ask', ...d },
      recent: [{ id: 'x1', at: T0, tool: 'mcp__iris__iris_ask', ...d }],
      tasks: [],
      startedAt: T0,
      lastEventAt: T0,
      statusSince: T0,
      stats: { toolCalls: 1, tokensIn: 0, tokensOut: 0, subagents: 0 },
      seed: 7,
    };
    let n = 0;
    const ids: WorldIdSource = { floorId: () => `f_${String(++n).padStart(10, '0')}`, agentId: () => `a_${String(++n).padStart(8, '0')}` };
    const up = project({ rooms: [{ id: a.roomId }], agents: [a], theme: 'none', version: 't', options: { compactions: true, tokensVisible: false } }, ids, T0);
    const json = JSON.stringify(up);
    expect(up.floors[0].agents).toHaveLength(1);
    for (const s of ['Olá, Iris', 'Perguntando', 'Iris', 'iris_ask', 'Oi, Teste']) expect(json).not.toContain(s);
  });
});
