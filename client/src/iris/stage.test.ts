// Fork (Iris): a personagem no `Sim` de verdade: atrás do balcão, fora de `chars`, falando as falas novas.
import { describe, expect, it } from 'vitest';
import type { IrisInfo, IrisLine } from '../../../shared/iris';
import type { OfficeSnapshot } from '../../../shared/types';
import type { Appearance, ArtModule, RoomTheme } from '../art/api';
import { DEFAULT_WORLD_OPTIONS } from '../world/api';
import { TILE } from '../world/constants';
import { Sim } from '../world/sim/sim';
import { IRIS_ID, IRIS_LANYARD } from './model';
import { deskTile, THINKING_TEXT } from './stage';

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

function snap(iris?: IrisInfo, rev = 1): OfficeSnapshot {
  return {
    rev,
    serverTime: T0,
    rooms: [],
    agents: [],
    accounts: [],
    ...(iris ? { iris } : {}),
    meta: { demo: true, sources: [], startedAt: T0, version: 't' },
  };
}

function iris(extra: Partial<IrisInfo> = {}): IrisInfo {
  return { online: true, name: 'Iris', mood: 'idle', emotion: 'neutral', canChat: true, tasks: [], lines: [], lastSeenAt: T0, mode: 'work', profileRev: 0, spawnedCount: 0, emotionSeq: 0, ...extra };
}

const say = (id: string, text = `fala ${id}`, extra: Partial<IrisLine> = {}): IrisLine => ({ id, from: 'iris', text, at: T0, ...extra });

const newSim = (visit = false) => new Sim(art, () => ({ ...DEFAULT_WORLD_OPTIONS }), null, { visit });

describe('Iris no balcão', () => {
  it('aparece atrás do balcão da recepção, virada para baixo, fora de chars', () => {
    const sim = newSim();
    sim.applySnapshot(snap(iris()), T0);
    sim.update(1 / 30, T0 + 33);
    const ch = sim.iris.ch!;
    expect(ch).toBeTruthy();
    const tile = deskTile()!;
    expect(ch.tx).toBe(tile.tx);
    expect(ch.ty).toBe(tile.ty);
    expect(ch.dir).toBe('down');
    expect(ch.pose).toBe('stand');
    expect(ch.appearance.lanyard).toBe(IRIS_LANYARD);
    expect(ch.appearance.look).toBe('f');
    expect(sim.chars.has(IRIS_ID)).toBe(false);
    expect([...sim.people()].map((c) => c.id)).toContain(IRIS_ID);
    expect(sim.person(IRIS_ID)).toBe(ch);
    // fica parada (sem rotina)
    for (let i = 0; i < 90; i++) sim.update(1 / 30, T0 + 33 + i * 33);
    expect(ch.x).toBe(tile.tx * TILE + TILE / 2);
    expect(ch.queue).toEqual([]);
  });

  it('some fora do ar, sem Iris no snapshot e na Visita', () => {
    const sim = newSim();
    sim.applySnapshot(snap(iris()), T0);
    expect(sim.iris.ch).toBeTruthy();
    sim.applySnapshot(snap(iris({ online: false }), 2), T0 + 1000);
    expect(sim.iris.ch).toBeNull();
    expect(sim.person(IRIS_ID)).toBeUndefined();
    sim.applySnapshot(snap(iris(), 3), T0 + 2000);
    expect(sim.iris.ch).toBeTruthy();
    sim.applySnapshot(snap(undefined, 4), T0 + 3000);
    expect(sim.iris.ch).toBeNull();

    const visit = newSim(true);
    visit.applySnapshot(snap(iris()), T0);
    expect(visit.iris.ch).toBeNull();
    expect([...visit.people()].some((c) => c.id === IRIS_ID)).toBe(false);
  });

  it('fala as falas novas em balão (não as de antes de abrir a página), uma de cada vez', () => {
    const sim = newSim();
    let now = T0;
    sim.applySnapshot(snap(iris({ lines: [say('velha')] })), now);
    sim.update(1 / 30, (now += 33));
    expect(sim.iris.ch!.sayText).toBe('');

    sim.applySnapshot(snap(iris({ lines: [say('velha'), say('a', 'Olá!\nTudo certo?', { emotion: 'wave' }), say('b', 'Segunda')] }), 2), now);
    sim.update(1 / 30, (now += 33));
    const ch = sim.iris.ch!;
    expect(ch.sayText).toBe('Olá! Tudo certo?');
    expect(ch.pose).toBe('raise_hand');
    const until = ch.sayUntil;
    expect(until - ch.sayAt).toBeGreaterThanOrEqual(5_000);
    expect(until - ch.sayAt).toBeLessThanOrEqual(12_000);
    // depois do aceno, a pose de conversa; depois da primeira fala, a segunda
    sim.update(1 / 30, (now += 2_000));
    expect(ch.pose).toBe('talk');
    sim.update(1 / 30, (now = until + 10));
    expect(ch.sayText).toBe('Segunda');
    sim.update(1 / 30, (now = ch.sayUntil + 10));
    expect(ch.pose).toBe('stand');
  });

  it('pensando, mostra "…" enquanto não tem fala', () => {
    const sim = newSim();
    sim.applySnapshot(snap(iris({ mood: 'thinking' })), T0);
    sim.update(1 / 30, T0 + 33);
    const ch = sim.iris.ch!;
    expect(ch.sayText).toBe(THINKING_TEXT);
    expect(ch.sayUntil).toBeGreaterThan(T0 + 33);
    sim.applySnapshot(snap(iris({ mood: 'idle' }), 2), T0 + 100);
    sim.update(1 / 30, T0 + 2_000);
    expect(ch.sayUntil).toBeLessThan(T0 + 2_000);
  });

  it('diz ao painel onde ela está (no balcão, pensando) e some fora do ar', () => {
    const sim = newSim();
    sim.applySnapshot(snap(iris()), T0);
    sim.update(1 / 30, T0 + 33);
    expect(sim.iris.social()).toEqual({ where: { kind: 'desk' }, rounds: [] });
    sim.applySnapshot(snap(iris({ mood: 'thinking' }), 2), T0 + 100);
    sim.update(1 / 30, T0 + 133);
    expect(sim.iris.social()?.where).toEqual({ kind: 'thinking' });
    sim.applySnapshot(snap(iris({ online: false }), 3), T0 + 200);
    expect(sim.iris.social()).toBeNull();
  });
});
