// Fork (Iris): a cena da pergunta de um agente à Iris no `Sim` de verdade: ele vai até ela, os dois conversam e ele volta.
import { describe, expect, it } from 'vitest';
import type { IrisAsk, IrisInfo, IrisLine } from '../../../shared/iris';
import type { AgentInfo, OfficeSnapshot, RoomInfo } from '../../../shared/types';
import type { Appearance, ArtModule, RoomTheme } from '../art/api';
import { DEFAULT_WORLD_OPTIONS } from '../world/api';
import { coreAreas } from '../world/layout/building';
import { CAFE_ID } from '../world/layout/core';
import { Sim } from '../world/sim/sim';
import { QUEUE_WAIT_MS, REFUSAL_ICON, SCENE_MAX_MS, WAITING_TEXT } from './ask-scene';
import { deskTile } from './stage';

const theme: RoomTheme = {
  carpet: '#4f6d8f',
  carpet2: '#486685',
  wall: { base: '#e6e2da', trim: '#9a8f80', pattern: 'plain' },
  accent: '#3f7fd8',
  deskVariant: 'wood',
  chairVariant: 'black',
};

const appearance: Appearance = {
  skin: '#f0c8a0',
  hair: '#3a2a20',
  hairStyle: 'short',
  eyes: '#222',
  top: '#3f7fd8',
  topAccent: '#fff',
  topStyle: 'tshirt',
  bottom: '#333',
  shoes: '#111',
  accessory: 'none',
  accessoryColor: '#000',
  lanyard: null,
  look: 'm',
};

const art = { appearanceFromSeed: () => appearance, roomTheme: () => theme } as unknown as ArtModule;
const T0 = 1_790_000_000_000;
const ROOM: RoomInfo = { id: '/proj', name: 'proj', path: '/proj', slot: 0, seed: 7, createdAt: T0 };

function agent(id: string, status: AgentInfo['status'] = 'working', extra: Partial<AgentInfo> = {}): AgentInfo {
  return {
    id,
    kind: 'main',
    roomId: ROOM.id,
    name: id,
    look: 'f',
    role: 'Agente principal',
    sessionId: `s-${id}`,
    account: '.claude',
    status,
    recent: [],
    tasks: [],
    startedAt: T0,
    lastEventAt: T0,
    statusSince: T0,
    stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
    seed: id.length * 7919,
    ...extra,
  };
}

function iris(extra: Partial<IrisInfo> = {}): IrisInfo {
  return { online: true, name: 'Iris', mood: 'idle', emotion: 'neutral', canChat: true, tasks: [], lines: [], lastSeenAt: T0, mode: 'work', profileRev: 0, spawnedCount: 0, emotionSeq: 0, ...extra };
}

const ask = (id: string, agentId: string, extra: Partial<IrisAsk> = {}): IrisAsk => ({ id, agentId, question: `Pergunta ${id}: tudo certo por aí?`, at: T0, ...extra });

class World {
  sim: Sim;
  now = T0;
  rev = 0;
  agents: AgentInfo[];
  info: IrisInfo | undefined = iris();

  constructor(agents: AgentInfo[], visit = false) {
    this.agents = agents;
    this.sim = new Sim(art, () => ({ ...DEFAULT_WORLD_OPTIONS, liveliness: 'calm' }), null, { visit });
    this.push();
    // sem passeios por conta própria (o teste decide onde ela está)
    this.sim.iris.nextOutingAt = Infinity;
    this.run(1);
  }

  push(extra: Partial<IrisInfo> = {}): void {
    if (this.info) this.info = { ...this.info, ...extra };
    const snap: OfficeSnapshot = {
      rev: ++this.rev,
      serverTime: this.now,
      rooms: [ROOM],
      agents: this.agents,
      accounts: [],
      ...(this.info ? { iris: this.info } : {}),
      meta: { demo: true, sources: [], startedAt: T0, version: 't' },
    };
    this.sim.applySnapshot(snap, this.now);
  }

  run(seconds: number, until?: () => boolean): boolean {
    const n = Math.round(seconds * 30);
    for (let i = 0; i < n; i++) {
      this.now += 1000 / 30;
      this.sim.update(1 / 30, this.now);
      if (until?.()) return true;
    }
    return false;
  }

  ch(id: string) {
    return this.sim.chars.get(id)!;
  }

  get iris() {
    return this.sim.iris.ch!;
  }

  get scene() {
    return this.sim.iris.asks.scene;
  }

  /** Lado a lado (8 vizinhos) ou na frente do balcão. */
  nextToIris(id: string): boolean {
    const a = this.ch(id);
    const i = this.iris;
    const dx = Math.abs(a.tx - i.tx);
    const dy = Math.abs(a.ty - i.ty);
    return (dx <= 1 && dy <= 1 && dx + dy > 0) || (dx === 0 && a.ty - i.ty === 2);
  }

  atHome(id: string): boolean {
    const a = this.ch(id);
    return !!a.homeSpot && a.atSpot === a.homeSpot && !a.step && !a.queue.length;
  }
}

describe('pergunta à Iris: o agente vai até ela', () => {
  it('levanta, vai até a Iris no balcão, mostra a pergunta, ela mostra "…" e depois a resposta; ele volta à mesa', () => {
    const w = new World([agent('ana')]);
    expect(w.atHome('ana')).toBe(true);
    const desk = deskTile()!;
    w.push({ asks: [ask('t1', 'ana')] });
    w.run(0.5);
    expect(w.scene?.agentId).toBe('ana');
    expect(w.ch('ana').atSpot).not.toBe(w.ch('ana').homeSpot);
    // chega e para na frente do balcão, virado para ela
    expect(w.run(30, () => w.scene?.phase === 'talking')).toBe(true);
    expect(w.nextToIris('ana')).toBe(true);
    expect(w.ch('ana').ty).toBe(desk.ty + 2);
    expect(w.ch('ana').dir).toBe('up');
    // a Iris esperou no balcão, virada para ele
    expect([w.iris.tx, w.iris.ty]).toEqual([desk.tx, desk.ty]);
    expect(w.iris.dir).toBe('down');
    w.run(0.1);
    expect(w.ch('ana').sayText).toBe('Pergunta t1: tudo certo por aí?');
    const qms = w.ch('ana').sayUntil - w.ch('ana').sayAt;
    expect(qms).toBeGreaterThanOrEqual(4_000);
    expect(qms).toBeLessThanOrEqual(6_000);
    expect(w.ch('ana').pose).toBe('talk');
    // a pergunta acabou e a resposta ainda não chegou: "…"
    w.run(qms / 1000 + 0.3);
    expect(w.iris.sayText).toBe(WAITING_TEXT);
    expect(w.ch('ana').pose).toBe('stand');
    // chega a resposta
    w.push({ asks: [ask('t1', 'ana', { outcome: 'answered', reply: 'Tudo ótimo por aqui, Ana!', repliedAt: w.now })] });
    w.run(0.1);
    expect(w.iris.sayText).toBe('Tudo ótimo por aqui, Ana!');
    const rms = w.iris.sayUntil - w.iris.sayAt;
    expect(rms).toBeGreaterThanOrEqual(5_000);
    expect(rms).toBeLessThanOrEqual(10_000);
    expect(w.iris.pose).toBe('talk');
    expect(w.sim.iris.social()?.where).toEqual({ kind: 'agent', name: 'ana', going: false });
    // fim: ele volta para a mesa e retoma o trabalho; ela fica livre
    expect(w.run(40, () => w.atHome('ana'))).toBe(true);
    expect(w.scene).toBeNull();
    expect(w.ch('ana').mode).toBe('work');
    expect(w.sim.chars.get('ana')!.info.status).toBe('working');
  });

  it('a resposta que chega antes de ele chegar fica guardada; recusa mostra o motivo com 🙅', () => {
    const w = new World([agent('bea')]);
    w.push({ asks: [ask('t1', 'bea', { outcome: 'refused', reply: 'Hoje o orçamento acabou.', repliedAt: T0 })] });
    w.run(0.2);
    expect(w.scene?.phase).toBe('going');
    expect(w.iris.sayText).toBe('');
    expect(w.run(30, () => w.iris.sayText.startsWith(REFUSAL_ICON))).toBe(true);
    expect(w.iris.sayText).toBe(`${REFUSAL_ICON} Hoje o orçamento acabou.`);
    // a pergunta saiu antes (o balão dele já acabou)
    expect(w.now).toBeGreaterThanOrEqual(w.ch('bea').sayUntil);
  });

  it('a chamada que falhou também vira 🙅', () => {
    const w = new World([agent('cai')]);
    w.push({ asks: [ask('t1', 'cai', { outcome: 'failed' })] });
    expect(w.run(30, () => w.iris.sayText.startsWith(REFUSAL_ICON))).toBe(true);
  });

  it('a Iris longe do balcão (na copa): para onde está e o agente vai até lá', () => {
    const w = new World([agent('dan')]);
    const cafe = coreAreas().find((a) => a.id === CAFE_ID)!;
    const coffee = w.sim.spots.ofKind('coffee').find((s) => s.areaId === CAFE_ID)!;
    expect(coffee).toBeTruthy();
    // ela a caminho do café (um passeio de verdade, com o lugar reservado)
    expect(w.sim.reserveTemp(w.iris, coffee)).toBe(true);
    w.iris.queue.push({ t: 'go', tx: coffee.tx, ty: coffee.ty, fx: coffee.x, fy: coffee.y, dir: coffee.dir }, { t: 'act', pose: 'use', ms: 60_000 }, { t: 'do', fn: () => w.sim.releaseTemp(w.iris) });
    w.run(30, () => w.iris.step?.t === 'act');
    expect(w.iris.step?.t).toBe('act');
    w.push({ asks: [ask('t1', 'dan')] });
    w.run(0.2);
    // largou o café (e o lugar), ficou ali
    expect(w.iris.step?.t === 'act').toBe(false);
    expect(w.sim.spots.isFree(coffee.id)).toBe(true);
    const at = [w.iris.tx, w.iris.ty];
    expect(w.run(40, () => w.scene?.phase === 'talking')).toBe(true);
    expect([w.iris.tx, w.iris.ty]).toEqual(at);
    expect(w.nextToIris('dan')).toBe(true);
    const r = cafe.rect;
    expect(w.iris.tx >= r.x && w.iris.tx < r.x + r.w && w.iris.ty >= r.y && w.iris.ty < r.y + r.h).toBe(true);
    // virados um para o outro
    w.run(0.1);
    const a = w.ch('dan');
    const dirTo = (fx: number, fy: number, tx: number, ty: number) => (Math.abs(tx - fx) >= Math.abs(ty - fy) ? (tx > fx ? 'right' : 'left') : ty > fy ? 'down' : 'up');
    expect(a.dir).toBe(dirTo(a.x, a.y, w.iris.x, w.iris.y));
    expect(w.iris.dir).toBe(dirTo(w.iris.x, w.iris.y, a.x, a.y));
    // a resposta e a volta; ela volta ao balcão depois
    w.push({ asks: [ask('t1', 'dan', { outcome: 'answered', reply: 'Pronto!' })] });
    expect(w.run(40, () => w.atHome('dan'))).toBe(true);
    const desk = deskTile()!;
    expect(w.run(40, () => w.iris.tx === desk.tx && w.iris.ty === desk.ty && !w.iris.step)).toBe(true);
  });

  it('cancela se o agente passa a precisar do usuário: volta à mesa (pedindo atenção) e a Iris fica livre', () => {
    const w = new World([agent('eva')]);
    w.push({ asks: [ask('t1', 'eva')] });
    w.run(1.5);
    expect(w.scene?.phase).toBe('going');
    w.agents = [agent('eva', 'waiting', { waitingFor: 'aprovar' })];
    w.push();
    expect(w.scene).toBeNull();
    expect(w.ch('eva').mode).toBe('wait');
    expect(w.run(30, () => w.atHome('eva'))).toBe(true);
    expect(w.sim.iris.available(w.iris, w.now + 10_000)).toBe(true);
  });

  it('mudar de idle para trabalhando (ou o contrário) não cancela', () => {
    const w = new World([agent('fil')]);
    w.push({ asks: [ask('t1', 'fil')] });
    w.run(1);
    w.agents = [agent('fil', 'idle')];
    w.push();
    expect(w.scene?.agentId).toBe('fil');
    expect(w.run(30, () => w.scene?.phase === 'talking')).toBe(true);
  });

  it('cancela se a Iris sai do ar ou se o agente vai embora', () => {
    const w = new World([agent('gil'), agent('hal')]);
    w.push({ asks: [ask('t1', 'gil')] });
    w.run(1);
    w.push({ online: false });
    expect(w.scene).toBeNull();
    expect(w.sim.iris.ch).toBeNull();
    expect(w.run(30, () => w.atHome('gil'))).toBe(true);

    w.push({ online: true });
    w.run(0.5);
    w.push({ asks: [ask('t2', 'hal')] });
    w.run(1);
    expect(w.scene?.agentId).toBe('hal');
    w.agents = [agent('gil'), agent('hal', 'offline')];
    w.push();
    w.run(3);
    expect(w.scene).toBeNull();
    expect(w.ch('hal')?.leaving ?? true).toBe(true);
  });

  it('teto de tempo: sem resposta, desiste depois de SCENE_MAX_MS', () => {
    const w = new World([agent('ivo')]);
    w.push({ asks: [ask('t1', 'ivo')] });
    w.run(1);
    expect(w.scene).not.toBeNull();
    w.run(SCENE_MAX_MS / 1000 + 1);
    expect(w.scene).toBeNull();
    expect(w.run(30, () => w.atHome('ivo'))).toBe(true);
  });

  it('fila: um de cada vez; o segundo vai depois que o primeiro termina', () => {
    const w = new World([agent('jon'), agent('kim')]);
    w.push({ asks: [ask('t1', 'jon'), ask('t2', 'kim')] });
    w.run(0.3);
    expect(w.scene?.agentId).toBe('jon');
    expect(w.sim.iris.asks.waiting).toBe(1);
    expect(w.atHome('kim')).toBe(true);
    w.push({ asks: [ask('t1', 'jon', { outcome: 'answered', reply: 'Sim.' }), ask('t2', 'kim', { outcome: 'answered', reply: 'Também.' })] });
    expect(w.run(40, () => w.scene?.agentId === 'kim')).toBe(true);
    expect(w.run(40, () => w.iris.sayText === 'Também.')).toBe(true);
    expect(w.run(40, () => w.atHome('kim') && w.atHome('jon'))).toBe(true);
  });

  it('quem espera demais na fila desiste', () => {
    const w = new World([agent('leo'), agent('mia'), agent('nia')]);
    w.push({ asks: [ask('t1', 'leo'), ask('t2', 'mia'), ask('t3', 'nia')] });
    w.run(0.3);
    expect(w.sim.iris.asks.waiting).toBe(2);
    // sem resposta, cada cena vai até o teto: a terceira esperaria mais que QUEUE_WAIT_MS e desiste
    expect(w.run(SCENE_MAX_MS / 1000 + 2, () => w.scene?.agentId === 'mia')).toBe(true);
    expect(QUEUE_WAIT_MS).toBeLessThan(2 * SCENE_MAX_MS);
    w.run(SCENE_MAX_MS / 1000 + 2);
    expect(w.scene?.agentId).not.toBe('nia');
    expect(w.sim.iris.asks.waiting).toBe(0);
    expect(w.atHome('nia')).toBe(true);
  });

  it('segunda pergunta do mesmo agente durante a cena só troca os textos', () => {
    const w = new World([agent('ned')]);
    w.push({ asks: [ask('t1', 'ned', { outcome: 'answered', reply: 'Primeira resposta.' })] });
    expect(w.run(30, () => w.iris.sayText === 'Primeira resposta.')).toBe(true);
    w.push({ asks: [ask('t1', 'ned', { outcome: 'answered', reply: 'Primeira resposta.' }), ask('t2', 'ned', { question: 'E a segunda?' })] });
    w.run(0.1);
    expect(w.scene?.ask.id).toBe('t2');
    expect(w.ch('ned').sayText).toBe('E a segunda?');
    expect(w.sim.iris.asks.waiting).toBe(0);
    w.push({ asks: [ask('t2', 'ned', { question: 'E a segunda?', outcome: 'answered', reply: 'Segunda resposta.' })] });
    expect(w.run(30, () => w.iris.sayText === 'Segunda resposta.')).toBe(true);
  });

  it('uma fala de verdade da Iris tem a vez: a resposta aparece depois dela', () => {
    const w = new World([agent('oto')]);
    w.push({ asks: [ask('t1', 'oto')] });
    expect(w.run(30, () => w.iris.sayText === WAITING_TEXT)).toBe(true);
    const line: IrisLine = { id: 'l1', from: 'iris', text: 'Aviso: o CI ficou vermelho.', at: w.now };
    w.push({ lines: [line], asks: [ask('t1', 'oto', { outcome: 'answered', reply: 'Já respondo.' })] });
    w.run(0.1);
    expect(w.iris.sayText).toBe('Aviso: o CI ficou vermelho.');
    expect(w.run(20, () => w.iris.sayText === 'Já respondo.')).toBe(true);
  });

  it('as perguntas que já estavam no primeiro snapshot (página aberta agora) não viram cena', () => {
    const sim = new Sim(art, () => ({ ...DEFAULT_WORLD_OPTIONS }), null);
    const snap = (rev: number, asks: IrisAsk[]): OfficeSnapshot => ({
      rev,
      serverTime: T0,
      rooms: [ROOM],
      agents: [agent('pia')],
      accounts: [],
      iris: iris({ asks }),
      meta: { demo: true, sources: [], startedAt: T0, version: 't' },
    });
    sim.applySnapshot(snap(1, [ask('old', 'pia')]), T0);
    sim.update(1 / 30, T0 + 33);
    sim.applySnapshot(snap(2, [ask('old', 'pia', { outcome: 'answered', reply: 'x' })]), T0 + 100);
    sim.update(1 / 30, T0 + 133);
    expect(sim.iris.asks.scene).toBeNull();
  });

  it('nada na Visita, nem para agente do modo demonstração', () => {
    const v = new World([agent('qui')], true);
    v.push({ asks: [ask('t1', 'qui')] });
    v.run(2);
    expect(v.sim.iris.ch).toBeNull();
    expect(v.sim.iris.asks.scene).toBeNull();
    expect(v.atHome('qui')).toBe(true);

    const d = new World([agent('demo:rui')]);
    d.push({ asks: [ask('t1', 'demo:rui')] });
    d.run(2);
    expect(d.scene).toBeNull();
    expect(d.atHome('demo:rui')).toBe(true);
  });

  it('sem Iris no snapshot (o timelapse não grava a Iris): nada', () => {
    const w = new World([agent('sol')]);
    w.info = undefined;
    w.push();
    w.run(2);
    expect(w.scene).toBeNull();
    expect(w.atHome('sol')).toBe(true);
  });
});
