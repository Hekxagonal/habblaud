// Fork (Iris): os quadros de cards (iris/boards.ts): onde ficam, o que mostram e as idas da Iris e dos agentes até eles,
// no `Sim` de verdade.
import { describe, expect, it } from 'vitest';
import type { IrisCard, IrisInfo, IrisTask } from '../../../shared/iris';
import type { AgentInfo, OfficeSnapshot, RoomInfo } from '../../../shared/types';
import { FURNITURE, type Appearance, type ArtModule, type RoomTheme } from '../art/api';
import { DEFAULT_WORLD_OPTIONS } from '../world/api';
import { coreAreas } from '../world/layout/building';
import { RECEPTION_ID } from '../world/layout/core';
import { layoutProjectRoom } from '../world/layout/room';
import type { AreaLayout } from '../world/layout/types';
import { Sim } from '../world/sim/sim';
import { BOARD_KIND, BOARD_SPOT, CONSULT_FIRST_MS, placeBoard, receptionBoardPrefer, reconcile, roomBoardPrefer } from './boards';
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

function agent(id: string, status: AgentInfo['status'] = 'working'): AgentInfo {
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
  };
}

const card = (n: number): IrisCard => ({ id: `ado:${n}`, ref: `BUG#${n}`, title: `Card ${n}` });
const task = (n: number, agentId: string, extra: Partial<IrisTask> = {}): IrisTask => ({
  id: `t${n}`,
  title: `Tarefa ${n}`,
  status: 'working',
  sessionId: `s-${agentId}`,
  card: card(n),
  updatedAt: T0,
  ...extra,
});

function iris(extra: Partial<IrisInfo> = {}): IrisInfo {
  return { online: true, name: 'Iris', mood: 'idle', emotion: 'neutral', canChat: true, tasks: [], lines: [], lastSeenAt: T0, mode: 'work', profileRev: 0, spawnedCount: 0, emotionSeq: 0, ...extra };
}

class World {
  sim: Sim;
  now = T0;
  rev = 0;
  info: IrisInfo | undefined;

  constructor(
    public agents: AgentInfo[],
    info: IrisInfo | null = iris(),
    visit = false,
  ) {
    this.info = info ?? undefined;
    this.sim = new Sim(art, () => ({ ...DEFAULT_WORLD_OPTIONS, liveliness: 'calm' }), null, { visit });
    this.push();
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

  get boards() {
    return this.sim.iris.boards;
  }

  get irisCh() {
    return this.sim.iris.ch!;
  }

  atDesk(): boolean {
    const t = deskTile()!;
    const ch = this.irisCh;
    return ch.tx === t.tx && ch.ty === t.ty && !ch.step && !ch.queue.length;
  }

  /** O personagem está parado num dos lugares da frente de um quadro? */
  atBoard(ch: { tx: number; ty: number; step: unknown } | undefined): boolean {
    if (!ch) return false;
    return this.sim.building.spots.some((s) => s.kind === BOARD_SPOT && s.tx === ch.tx && s.ty === ch.ty);
  }
}

const boardOf = (a: AreaLayout) => a.furniture.find((f) => f.kind === BOARD_KIND);

describe('quadros de cards: lugar', () => {
  it('reconcile: os que ficam não mudam de lugar, os novos entram no fim, até 3', () => {
    expect(reconcile(['a', 'b'], ['b', 'c'])).toEqual(['b', 'c']);
    expect(reconcile([], ['a', 'b', 'c', 'd'])).toEqual(['a', 'b', 'c']);
    expect(reconcile(['c', 'a'], ['a', 'b', 'c'])).toEqual(['c', 'a', 'b']);
    expect(reconcile(['a'], [])).toEqual([]);
  });

  it('toda variação de sala ganha um quadro num canto livre, sem cortar caminho de ninguém', () => {
    for (let i = 0; i < 90; i++) {
      for (const slot of [0, 1]) {
        const base = layoutProjectRoom({ id: `/p/${i}`, slot, seed: (i * 7919 + 13) >>> 0 }, theme);
        const area = placeBoard(base, roomBoardPrefer(base));
        const board = boardOf(area);
        expect(board, `seed ${i} slot ${slot}`).toBeTruthy();
        const { rect } = area;
        expect(board!.tx).toBeGreaterThanOrEqual(rect.x + 1);
        expect(board!.tx + 2).toBeLessThanOrEqual(rect.x + rect.w - 1);
        // não pisa em móvel que bloqueia nem em lugar de ninguém
        const taken = new Set<string>();
        for (const f of base.furniture) {
          const def = FURNITURE[f.kind];
          if (def.mount !== 'floor') continue;
          for (let y = f.ty; y < f.ty + def.footprint.h; y++) for (let x = f.tx; x < f.tx + def.footprint.w; x++) taken.add(`${x},${y}`);
        }
        for (const s of base.spots) taken.add(`${s.tx},${s.ty}`);
        expect(taken.has(`${board!.tx},${board!.ty}`) || taken.has(`${board!.tx + 1},${board!.ty}`)).toBe(false);
        const spots = area.spots.filter((s) => s.kind === BOARD_SPOT);
        expect(spots).toHaveLength(2);
        expect(spots.every((s) => s.ty === board!.ty + 1 && s.dir === 'up')).toBe(true);
      }
    }
  });

  it('com a porta em cima, o quadro não fica no caminho de quem entra', () => {
    for (let i = 0; i < 200; i++) {
      for (let slot = 0; slot < 4; slot++) {
        const base = layoutProjectRoom({ id: `/p/${i}`, slot, seed: (i * 7919 + 13) >>> 0 }, theme);
        if (base.side !== 'south') continue;
        const board = boardOf(placeBoard(base, roomBoardPrefer(base)))!;
        const door = base.door!;
        expect(board.tx + 2 <= door.x || board.tx >= door.x + door.w, `seed ${i} slot ${slot}`).toBe(true);
      }
    }
  });

  it('a recepção ganha o quadro perto do balcão', () => {
    const reception = coreAreas().find((a) => a.id === RECEPTION_ID)!;
    const area = placeBoard(reception, receptionBoardPrefer(reception));
    const board = boardOf(area)!;
    expect(board).toBeTruthy();
    expect(Math.abs(board.tx - 12) + Math.abs(board.ty - 3)).toBeLessThanOrEqual(4);
  });

  it('sem a Iris (ou na Visita) o prédio é o do original: nenhum quadro', () => {
    for (const w of [new World([agent('a')], null), new World([agent('a')], iris(), true)]) {
      const all = [...w.sim.building.core, ...w.sim.building.rooms];
      expect(all.some((a) => boardOf(a))).toBe(false);
      expect(w.sim.building.spots.some((s) => s.kind === BOARD_SPOT)).toBe(false);
    }
  });

  it('com a Iris, a sala e a recepção têm quadro', () => {
    const w = new World([agent('a')]);
    expect(boardOf(w.sim.building.core.find((a) => a.id === RECEPTION_ID)!)).toBeTruthy();
    expect(boardOf(w.sim.rooms.get(ROOM.id)!.layout)).toBeTruthy();
  });
});

describe('quadros de cards: a Iris e os agentes', () => {
  it('ao abrir, o quadro já mostra os cards em andamento (a Iris não sai correndo)', () => {
    const w = new World([agent('a')], iris({ tasks: [task(1, 'a')] }));
    expect(w.boards.papers(ROOM.id)).toBe(1);
    expect(w.boards.papers(RECEPTION_ID)).toBe(1);
    expect(w.boards.nextJob()).toBeNull();
    expect(w.atDesk()).toBe(true);
  });

  it('card novo: a Iris vai até o quadro da sala, prega o papel quando chega e volta ao balcão', () => {
    const w = new World([agent('a'), agent('b')], iris({ tasks: [task(1, 'a')] }));
    w.push({ tasks: [task(1, 'a'), task(2, 'b')] });
    expect(w.boards.nextJob()).toEqual({ area: ROOM.id, why: 'pin' });
    expect(w.run(2, () => w.boards.visit?.area === ROOM.id)).toBe(true);
    expect(w.boards.papers(ROOM.id)).toBe(1);
    expect(w.run(60, () => w.boards.papers(ROOM.id) === 2)).toBe(true);
    expect(w.atBoard(w.irisCh)).toBe(true);
    expect(w.run(60, () => w.atDesk())).toBe(true);
    expect(w.boards.pinned(ROOM.id)).toEqual(['ado:1', 'ado:2']);
  });

  it('tarefa concluída: ela vai tirar o papel', () => {
    const w = new World([agent('a')], iris({ tasks: [task(1, 'a')] }));
    w.push({ tasks: [task(1, 'a', { status: 'done' })] });
    expect(w.boards.nextJob()).toEqual({ area: ROOM.id, why: 'unpin' });
    expect(w.run(60, () => w.boards.papers(ROOM.id) === 0)).toBe(true);
  });

  it('nota nova: ela vai anotar no card (sem papel novo)', () => {
    const w = new World([agent('a')], iris({ tasks: [task(1, 'a', { note: 'começando' })] }));
    w.push({ tasks: [task(1, 'a', { note: 'testes passando' })] });
    expect(w.boards.nextJob()).toEqual({ area: ROOM.id, why: 'note' });
    expect(w.run(2, () => w.boards.visit?.why === 'note')).toBe(true);
    expect(w.run(60, () => w.boards.nextJob() === null)).toBe(true);
    expect(w.boards.papers(ROOM.id)).toBe(1);
  });

  it('sincronização do My Workflow: ela vai ao quadro da recepção e o atualiza lá', () => {
    const w = new World([agent('a')], iris());
    w.push({ tasks: [task(1, 'a')] });
    // a sala primeiro
    expect(w.run(90, () => w.boards.papers(ROOM.id) === 1 && w.atDesk())).toBe(true);
    expect(w.boards.papers(RECEPTION_ID)).toBe(0);
    w.push({ workflowSyncing: true });
    expect(w.boards.nextJob()).toEqual({ area: RECEPTION_ID, why: 'tidy' });
    // espera na frente do quadro enquanto sincroniza, e só então atualiza os papéis
    expect(w.run(60, () => w.atBoard(w.irisCh) && w.irisCh.step?.t === 'until')).toBe(true);
    w.run(5);
    expect(w.boards.papers(RECEPTION_ID)).toBe(0);
    w.push({ workflowSyncing: false });
    expect(w.run(10, () => w.boards.papers(RECEPTION_ID) === 1)).toBe(true);
    expect(w.sim.iris.social()?.where).toEqual({ kind: 'board', room: null });
  });

  it('o agente com o card pregado vai ler o quadro de vez em quando e volta à mesa', () => {
    const w = new World([agent('a')], iris({ tasks: [task(1, 'a')] }));
    const read = () => w.atBoard(w.sim.chars.get('a'));
    expect(w.run(CONSULT_FIRST_MS[1] / 1000 + 30, read)).toBe(true);
    const ch = w.sim.chars.get('a')!;
    expect(w.run(60, () => !!ch.homeSpot && ch.atSpot === ch.homeSpot)).toBe(true);
  });

  it('sem card pregado, o agente não sai para o quadro', () => {
    const w = new World([agent('a')], iris());
    expect(w.run(CONSULT_FIRST_MS[1] / 1000 + 30, () => w.atBoard(w.sim.chars.get('a')))).toBe(false);
  });
});
