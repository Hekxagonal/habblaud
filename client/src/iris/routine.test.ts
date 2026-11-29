// Fork (Iris): a vida ociosa da Iris no `Sim` de verdade — passeia só pelas áreas comuns, volta ao balcão, entra nas
// rodas sem jogar partida, larga tudo para falar e some fora do ar soltando o que reservou.
import { describe, expect, it } from 'vitest';
import type { IrisInfo, IrisLine } from '../../../shared/iris';
import type { AgentInfo, OfficeSnapshot, RoomInfo } from '../../../shared/types';
import type { Appearance, ArtModule, RoomTheme } from '../art/api';
import { DEFAULT_WORLD_OPTIONS, type WorldOptions } from '../world/api';
import { KINDS } from '../world/social/gathering';
import * as L from '../world/social/lines';
import { inRect } from '../world/layout/geometry';
import { Sim } from '../world/sim/sim';
import { IRIS_LINES, irisVoice } from './lines';
import { IRIS_ID } from './model';
import { IRIS_AREAS, irisPersona } from './routine';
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

const room = (id: string, slot: number): RoomInfo => ({ id, name: id.replace('/', ''), path: id, slot, seed: slot * 99 + 7, createdAt: T0 });

function agent(id: string, roomId: string, status: AgentInfo['status'] = 'idle'): AgentInfo {
  return {
    id,
    kind: 'main',
    roomId,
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
    seed: id.length * 1234567 + id.charCodeAt(0) * 7919,
  };
}

function iris(extra: Partial<IrisInfo> = {}): IrisInfo {
  return { online: true, name: 'Iris', mood: 'idle', emotion: 'neutral', canChat: true, tasks: [], lines: [], lastSeenAt: T0, mode: 'work', profileRev: 0, spawnedCount: 0, emotionSeq: 0, ...extra };
}

function snap(agents: AgentInfo[], i: IrisInfo | undefined, rev = 1): OfficeSnapshot {
  return {
    rev,
    serverTime: T0,
    rooms: [room('/app', 0), room('/api', 1)],
    agents,
    accounts: [{ id: '.claude', short: 'C', name: 'Conta C', color: '#f08a3c', configDir: '~/.claude', sessions: 1, usageStatus: 'ok' }],
    ...(i ? { iris: i } : {}),
    meta: { demo: true, sources: [], startedAt: T0, version: 't' },
  };
}

const say = (id: string, text: string): IrisLine => ({ id, from: 'iris', text, at: T0 });

function newSim(liveliness: WorldOptions['liveliness'] = 'lively'): Sim {
  return new Sim(art, () => ({ ...DEFAULT_WORLD_OPTIONS, liveliness }), null);
}

const AGENTS = () => [agent('ana', '/app'), agent('bia', '/app'), agent('caio', '/api'), agent('duda', '/api')];

/** Avança em passos de 1/30 s chamando `each` a cada frame (para no `until`). */
function run(sim: Sim, clock: { now: number }, seconds: number, each?: () => boolean | void): void {
  for (let i = 0; i < Math.round(seconds * 30); i++) {
    clock.now += 1000 / 30;
    sim.update(1 / 30, clock.now);
    if (each?.()) return;
  }
}

/** A Iris está numa área comum (nunca numa sala de projeto)? */
function inCommonArea(sim: Sim, tx: number, ty: number): boolean {
  for (const r of sim.rooms.values()) if (r.present && inRect(r.layout.rect, tx, ty)) return false;
  return true;
}

/** Os lugares reservados pela Iris agora. */
function irisSpots(sim: Sim): { id: string; kind: string; areaId: string }[] {
  return [...sim.spots.all()].filter((s) => sim.spots.ownerOf(s.id) === IRIS_ID);
}

describe('Iris à toa', () => {
  it('sai do balcão, passeia só pelas áreas comuns, reserva só lugares comuns e volta', () => {
    const sim = newSim();
    const clock = { now: T0 };
    sim.applySnapshot(snap(AGENTS(), iris()), clock.now);
    const ch = sim.iris.ch!;
    const desk = deskTile()!;
    let left = false;
    let back = false;
    const kinds = new Set<string>();
    run(sim, clock, 240, () => {
      expect(inCommonArea(sim, ch.tx, ch.ty)).toBe(true);
      for (const s of irisSpots(sim)) {
        expect(IRIS_AREAS.has(s.areaId)).toBe(true);
        expect(['desk', 'stool', 'nook', 'stand', 'switch', 'whiteboard']).not.toContain(s.kind);
        kinds.add(s.kind);
      }
      const atDesk = ch.tx === desk.tx && ch.ty === desk.ty && !ch.step && !ch.queue.length;
      if (!atDesk && (ch.step || ch.queue.length)) left = true;
      if (left && atDesk) back = true;
      return left && back && kinds.size >= 2;
    });
    expect(left).toBe(true);
    expect(back).toBe(true);
    // nunca virou agente
    expect(sim.chars.has(IRIS_ID)).toBe(false);
    expect([...sim.rooms.values()].every((r) => sim.occupants(r) <= 2)).toBe(true);
  });

  it('entra nas rodas sem jogar partida e fala com a voz dela', () => {
    let joined = 0;
    for (let k = 0; k < 6; k++) {
      const sim = newSim();
      const clock = { now: T0 + k * 1_000_003 };
      sim.applySnapshot(snap(AGENTS(), iris()), clock.now);
      const ch = sim.iris.ch!;
      run(sim, clock, 400, () => {
        for (const g of sim.social.gatherings) {
          const m = g.members.find((x) => x.id === IRIS_ID);
          if (!m) continue;
          // partida é só entre agentes: a Iris, no máximo, torce
          if (KINDS[g.kind].match) expect(m.role).toBe('watcher');
          expect(g.bet === 0 || m.role === 'watcher').toBe(true);
        }
        if (ch.gathering) {
          joined++;
          return true;
        }
      });
    }
    expect(joined).toBeGreaterThan(0);
  });

  it('uma fala nova interrompe o passeio; depois ela volta ao balcão', () => {
    const sim = newSim();
    const clock = { now: T0 };
    const agents = AGENTS();
    sim.applySnapshot(snap(agents, iris()), clock.now);
    const ch = sim.iris.ch!;
    const desk = deskTile()!;
    // espera ela sair (passeio ou roda) e se afastar do balcão
    run(sim, clock, 240, () => !!(ch.step || ch.queue.length) && Math.abs(ch.tx - desk.tx) + Math.abs(ch.ty - desk.ty) > 2);
    expect(ch.step || ch.queue.length).toBeTruthy();
    sim.applySnapshot(snap(agents, iris({ lines: [say('n1', 'Chegou um card novo! 📬')] }), 2), clock.now);
    run(sim, clock, 0.5);
    expect(ch.sayText).toBe('Chegou um card novo! 📬');
    expect(ch.gathering).toBeNull();
    // larga o plano: no máximo termina de levantar/sentar
    expect(ch.queue.length).toBe(0);
    const where = { tx: ch.tx, ty: ch.ty };
    run(sim, clock, 3);
    expect({ tx: ch.tx, ty: ch.ty }).toEqual(where);
    expect(irisSpots(sim)).toEqual([]);
    // a fala acaba e ela volta ao balcão
    run(sim, clock, 40, () => ch.tx === desk.tx && ch.ty === desk.ty && !ch.step && !ch.queue.length);
    expect([ch.tx, ch.ty]).toEqual([desk.tx, desk.ty]);
  });

  it('pensando, fica onde está com o "…"', () => {
    const sim = newSim();
    const clock = { now: T0 };
    const agents = AGENTS();
    sim.applySnapshot(snap(agents, iris()), clock.now);
    const ch = sim.iris.ch!;
    run(sim, clock, 240, () => !!(ch.step || ch.queue.length));
    sim.applySnapshot(snap(agents, iris({ mood: 'thinking' }), 2), clock.now);
    run(sim, clock, 1);
    expect(ch.sayText).toBe('…');
    expect(ch.queue.length).toBe(0);
  });

  it('fora do ar some e solta os lugares e a roda', () => {
    const sim = newSim();
    const clock = { now: T0 };
    const agents = AGENTS();
    sim.applySnapshot(snap(agents, iris()), clock.now);
    const ch = sim.iris.ch!;
    run(sim, clock, 240, () => irisSpots(sim).length > 0 || !!ch.gathering);
    expect(irisSpots(sim).length > 0 || !!ch.gathering).toBe(true);
    sim.applySnapshot(snap(agents, iris({ online: false }), 2), clock.now);
    expect(sim.iris.ch).toBeNull();
    expect(irisSpots(sim)).toEqual([]);
    expect(ch.gathering).toBeNull();
    run(sim, clock, 2);
    expect([...sim.people()].some((c) => c.id === IRIS_ID)).toBe(false);
  });

  it('a aba volta do segundo plano: ela reaparece no balcão', () => {
    const sim = newSim();
    const clock = { now: T0 };
    sim.applySnapshot(snap(AGENTS(), iris()), clock.now);
    const ch = sim.iris.ch!;
    run(sim, clock, 240, () => !!(ch.step || ch.queue.length));
    sim.fastForward(clock.now + 60_000);
    const desk = deskTile()!;
    expect([ch.tx, ch.ty, ch.queue.length, ch.atSpot]).toEqual([desk.tx, desk.ty, 0, null]);
    expect(irisSpots(sim)).toEqual([]);
  });
});

describe('personalidade e voz da Iris', () => {
  it('é sociável e não aposta, não cochila nem compete', () => {
    const p = irisPersona();
    expect(p.sociability).toBeGreaterThanOrEqual(0.6);
    for (const t of ['apostas', 'sonecas', 'timidez', 'competicao', 'economia'] as const) expect(p.traits).not.toContain(t);
  });

  it('troca as frases genéricas das rodas pelas dela e mantém as da roda', () => {
    const rng = () => 0.3;
    expect(IRIS_LINES.invite).toContain(irisVoice(L.INVITE.talk[0], rng));
    expect(IRIS_LINES.invite).toContain(irisVoice('Opa, Rafaela! Beleza?', rng));
    expect(IRIS_LINES.accept).toContain(irisVoice(L.ACCEPT[0], rng));
    expect(IRIS_LINES.chat).toContain(irisVoice('Esse bug em habblaud tá osso', rng));
    expect(IRIS_LINES.react).toContain(irisVoice(L.CHAT.react[1], rng));
    expect(irisVoice('GOOOL! ⚽', rng)).toBe('GOOOL! ⚽');
    expect(irisVoice(L.RPS.count[0], rng)).toBe(L.RPS.count[0]);
  });
});
