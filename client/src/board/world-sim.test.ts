// Fork (Board): os quadros do escritório com os cards de verdade (board/world-sim.ts): o que cada quadro mostra, o
// desenho e o clique, e no `Sim` de verdade: os quadros existem só com o quadro ligado (ou a Iris) e a Iris acompanha
// o sync do quadro. Dados de mentira (acme).
import { afterEach, describe, expect, it } from 'vitest';
import type { BoardRoomCard, BoardSummary } from '../../../shared/board';
import type { IrisInfo, IrisTask } from '../../../shared/iris';
import type { AgentInfo, OfficeSnapshot, RoomInfo } from '../../../shared/types';
import type { Appearance, ArtModule, RoomTheme } from '../art/api';
import { BOARD_KIND } from '../iris/boards';
import { DEFAULT_WORLD_OPTIONS } from '../world/api';
import { RECEPTION_ID } from '../world/layout/core';
import { Sim } from '../world/sim/sim';
import { boardOffice, type BoardOfficeUi } from './world-bus';
import { COUNTS_RECT, NOTE_SLOTS, SLATE_SIZE, SYNC_RECT } from './world-draw';
import { BoardWorld } from './world-sim';

const T0 = 1_790_000_000_000;
const WEB: RoomInfo = { id: 'C:\\code\\acme\\web', name: 'web', path: 'C:\\code\\acme\\web', slot: 0, seed: 7, createdAt: T0 };
const API: RoomInfo = { id: 'C:\\code\\acme\\api', name: 'api', path: 'C:\\code\\acme\\api', slot: 1, seed: 9, createdAt: T0 };

const card = (n: number, extra: Partial<BoardRoomCard> = {}): BoardRoomCard => ({ id: `ado:${n}`, ref: `BUG#${n}`, title: `Card ${n}`, source: 'azure', sourceStatus: 'doing', claude: null, ...extra });

function summary(extra: Partial<BoardSummary> = {}): BoardSummary {
  return {
    rev: 1,
    syncing: false,
    syncingSources: [],
    lastSyncAt: null,
    counts: { todo: 4, doing: 3, review: 1, validation: 0, done: 2 },
    rooms: { 'c:/code/acme/web': [card(1, { claude: 'working' }), card(2)], 'c:/code/acme/api': [card(3, { source: 'gitlab', id: 'gitlab:gitlab.example.com:3', ref: 'api#3' })] },
    lobby: [card(1, { claude: 'working' }), card(3), card(2)],
    pluginsRev: 'x',
    ...extra,
  };
}

const irisTask = (n: number, extra: Partial<IrisTask> = {}): IrisTask => ({ id: `t${n}`, title: `Tarefa ${n}`, status: 'working', card: { id: `ado:${n}`, ref: `BUG#${n}`, title: `Card ${n}` }, updatedAt: T0, ...extra });

function iris(extra: Partial<IrisInfo> = {}): IrisInfo {
  return { online: true, name: 'Iris', mood: 'idle', emotion: 'neutral', canChat: true, tasks: [], lines: [], lastSeenAt: T0, mode: 'work', profileRev: 0, spawnedCount: 0, emotionSeq: 0, ...extra };
}

/** Um contexto de canvas de mentira: guarda cada retângulo pintado. */
function fakeCtx() {
  const fills: { x: number; y: number; w: number; h: number; color: string }[] = [];
  const ctx = {
    fillStyle: '',
    fillRect(x: number, y: number, w: number, h: number) {
      fills.push({ x, y, w, h, color: String(this.fillStyle) });
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, fills };
}

const SLATE = { x: 100, y: 50, ...SLATE_SIZE };

afterEach(() => boardOffice.mount(null));

describe('BoardWorld: o que cada quadro mostra', () => {
  it('sem `board` no snapshot fica desligado e não desenha nem recebe clique', () => {
    const w = new BoardWorld();
    w.sync({ rooms: [WEB] });
    expect(w.active).toBe(false);
    expect(w.syncing).toBeNull();
    expect(w.notes(WEB.id)).toEqual([]);
    const { ctx, fills } = fakeCtx();
    w.draw(ctx, WEB.id, SLATE, T0);
    expect(fills).toEqual([]);
    expect(w.pick(SLATE.x + 3, SLATE.y + 4)).toBeNull();
  });

  it('cada sala mostra os cards da pasta dela e a recepção os do prédio', () => {
    const w = new BoardWorld();
    w.sync({ rooms: [WEB, API], board: summary() });
    expect(w.active).toBe(true);
    expect(w.syncing).toBe(false);
    expect(w.notes(WEB.id).map((n) => n.ref)).toEqual(['BUG#1', 'BUG#2']);
    expect(w.notes(API.id)).toEqual([{ id: 'gitlab:gitlab.example.com:3', ref: 'api#3', title: 'Card 3', source: 'gitlab', claude: null }]);
    expect(w.notes(RECEPTION_ID).map((n) => n.id)).toEqual(['ado:1', 'ado:3', 'ado:2']);
    expect(w.notes('sala-que-não-existe')).toEqual([]);
  });

  it('a Visita (snapshot nulo) desliga tudo', () => {
    const w = new BoardWorld();
    w.sync({ rooms: [WEB], board: summary() });
    w.sync(null);
    expect(w.active).toBe(false);
    expect(w.notes(WEB.id)).toEqual([]);
  });

  it('mostra o que está pregado; o card que saiu do resumo fica, sem luz, até a Iris tirar o papel', () => {
    const pinned: Record<string, string[]> = { [WEB.id]: ['ado:1', 'ado:7'] };
    const w = new BoardWorld((area) => pinned[area] ?? []);
    w.sync({ rooms: [WEB, API], board: summary(), iris: iris({ tasks: [irisTask(1), irisTask(7, { status: 'waiting' })] }) });
    expect(w.notes(WEB.id).map((n) => [n.id, n.claude])).toEqual([['ado:1', 'working'], ['ado:7', 'waiting']]);
    expect(w.notes(API.id)).toEqual([]);
    // O que a sala deveria ter: os cards com agente primeiro, depois os outros da pasta.
    expect(w.wanted(WEB.id, ['ado:1', 'ado:7'])).toEqual(['ado:1', 'ado:7', 'ado:2']);
    w.sync({ rooms: [WEB, API], board: summary({ rooms: {}, lobby: [] }) });
    expect(w.notes(WEB.id).map((n) => [n.id, n.claude])).toEqual([['ado:1', null], ['ado:7', null]]);
    pinned[WEB.id] = [];
    expect(w.notes(WEB.id)).toEqual([]);
  });

  it('?mock=1: o resumo vem do quadro de mentira e as salas ficam com as pastas dele por ordem de chegada', () => {
    const mock = summary({ rooms: { 'C:/code/loja/web': [card(1)], 'C:/code/loja/api': [card(3)] } });
    boardOffice.mount({ available: () => true, mockSummary: () => mock } as unknown as BoardOfficeUi);
    const demo = (name: string, slot: number): RoomInfo => ({ id: `/Users/dev/projetos/${name}`, name, path: `/Users/dev/projetos/${name}`, slot, seed: 1, createdAt: T0 });
    const w = new BoardWorld();
    w.sync({ rooms: [demo('chatbot-suporte', 2), demo('app-mobile', 1), demo('loja-virtual', 0)] });
    expect(w.active).toBe(true);
    expect(w.notes('/Users/dev/projetos/loja-virtual').map((n) => n.id)).toEqual(['ado:1']);
    expect(w.notes('/Users/dev/projetos/app-mobile').map((n) => n.id)).toEqual(['ado:3']);
    expect(w.notes('/Users/dev/projetos/chatbot-suporte')).toEqual([]);
    // O clique na sala filtra pela pasta de mentira que ficou com ela.
    expect(w.target({ area: '/Users/dev/projetos/app-mobile', card: null })).toMatchObject({ kind: 'room', name: 'app-mobile', path: 'C:/code/loja/api' });
    // O `board` de verdade no snapshot vale mais que o de mentira.
    w.sync({ rooms: [WEB], board: summary() });
    expect(w.notes(WEB.id).map((n) => n.id)).toEqual(['ado:1', 'ado:2']);
  });
});

describe('BoardWorld: desenho e clique', () => {
  it('desenha um papel por card, dentro da ardósia, com a faixa da fonte e a luz do selo', () => {
    const w = new BoardWorld();
    w.sync({ rooms: [WEB, API], board: summary() });
    const { ctx, fills } = fakeCtx();
    w.draw(ctx, WEB.id, SLATE, T0);
    expect(fills.length).toBeGreaterThan(0);
    // Tudo em coordenadas inteiras e sem sair da ardósia (a tachinha e a sombra ficam dentro também).
    for (const f of fills) {
      expect(Number.isInteger(f.x) && Number.isInteger(f.y) && f.w > 0 && f.h > 0).toBe(true);
      expect(f.x >= SLATE.x && f.x + f.w <= SLATE.x + SLATE.w && f.y >= SLATE.y && f.y + f.h <= SLATE.y + SLATE.h).toBe(true);
    }
    // Dois papéis: nada no lugar do terceiro; quadro de sala não tem a faixa das colunas.
    const inSlot = (i: number) => fills.filter((f) => f.x >= SLATE.x + NOTE_SLOTS[i].x && f.x < SLATE.x + NOTE_SLOTS[i].x + NOTE_SLOTS[i].w);
    expect(inSlot(0).length).toBeGreaterThan(0);
    expect(inSlot(1).length).toBeGreaterThan(0);
    expect(inSlot(2)).toEqual([]);
    expect(fills.some((f) => f.y >= SLATE.y + COUNTS_RECT.y)).toBe(false);
    // O card com agente tem mais uma peça (a luz) que o sem agente.
    expect(inSlot(0).length).toBeGreaterThan(inSlot(1).length);
  });

  it('papel azul do Azure, laranja do GitLab: a faixa do topo muda com a fonte', () => {
    const w = new BoardWorld();
    w.sync({ rooms: [WEB, API], board: summary() });
    const top = (area: string) => {
      const { ctx, fills } = fakeCtx();
      w.draw(ctx, area, SLATE, T0);
      // A primeira linha inteira do primeiro papel é a faixa.
      return fills.find((f) => f.y === SLATE.y + NOTE_SLOTS[0].y && f.h === 1 && f.w === NOTE_SLOTS[0].w && f.x === SLATE.x + NOTE_SLOTS[0].x)?.color;
    };
    expect(top(WEB.id)).toBe('#2a66b8');
    expect(top(API.id)).toBe('#e8873a');
  });

  it('a recepção ganha a faixa das colunas e, durante o sync, o giz girando', () => {
    const w = new BoardWorld();
    const footer = (s: BoardSummary) => {
      w.sync({ rooms: [WEB], board: s });
      const { ctx, fills } = fakeCtx();
      w.draw(ctx, RECEPTION_ID, SLATE, T0);
      return {
        bar: fills.filter((f) => f.y >= SLATE.y + COUNTS_RECT.y && f.x < SLATE.x + SYNC_RECT.x),
        cue: fills.filter((f) => f.x >= SLATE.x + SYNC_RECT.x && f.y >= SLATE.y + SYNC_RECT.y && f.w === 1 && f.h === 1),
      };
    };
    const idle = footer(summary());
    // 4 colunas com card, duas linhas cada, somando a largura da faixa.
    expect(idle.bar).toHaveLength(8);
    expect(idle.bar.filter((f) => f.y === SLATE.y + COUNTS_RECT.y).reduce((sum, f) => sum + f.w, 0)).toBe(COUNTS_RECT.w);
    expect(idle.cue).toEqual([]);
    expect(footer(summary({ syncing: true })).cue).toHaveLength(4);
  });

  it('o clique acha o quadro e o papel desenhados; fora deles, nada', () => {
    const w = new BoardWorld();
    w.sync({ rooms: [WEB, API], board: summary() });
    const { ctx } = fakeCtx();
    w.draw(ctx, WEB.id, SLATE, T0);
    const s0 = NOTE_SLOTS[0];
    const s1 = NOTE_SLOTS[1];
    expect(w.pick(SLATE.x + s0.x + 2, SLATE.y + s0.y + 3)).toEqual({ type: 'board', area: WEB.id, card: 'ado:1' });
    expect(w.pick(SLATE.x + s1.x + 2, SLATE.y + s1.y + 3)).toEqual({ type: 'board', area: WEB.id, card: 'ado:2' });
    // Na ardósia, fora dos papéis (o lugar do terceiro está vazio), e na moldura: o quadro.
    expect(w.pick(SLATE.x + NOTE_SLOTS[2].x + 2, SLATE.y + 5)).toEqual({ type: 'board', area: WEB.id, card: null });
    expect(w.pick(SLATE.x - 1, SLATE.y - 1)).toEqual({ type: 'board', area: WEB.id, card: null });
    expect(w.pick(SLATE.x - 6, SLATE.y)).toBeNull();
    expect(w.pick(SLATE.x + 5, SLATE.y + SLATE.h + 9)).toBeNull();
    // Quadro na animação de montagem (fora do tamanho de verdade) não recebe clique.
    w.draw(ctx, WEB.id, SLATE, T0, false);
    expect(w.pick(SLATE.x + s0.x + 2, SLATE.y + s0.y + 3)).toBeNull();
  });

  it('o alvo do clique: o card do papel, a pasta da sala ou o quadro inteiro na recepção', () => {
    const w = new BoardWorld();
    w.sync({ rooms: [WEB, API], board: summary({ syncing: true }) });
    expect(w.target({ area: WEB.id, card: 'ado:2' })).toEqual({ kind: 'card', area: WEB.id, note: { id: 'ado:2', ref: 'BUG#2', title: 'Card 2', source: 'azure', claude: null } });
    expect(w.target({ area: WEB.id, card: null })).toMatchObject({ kind: 'room', area: WEB.id, name: 'web', path: WEB.path, roomPaths: [WEB.path, API.path] });
    expect(w.target({ area: RECEPTION_ID, card: null })).toMatchObject({ kind: 'lobby', syncing: true, counts: { todo: 4, doing: 3, review: 1, validation: 0, done: 2 } });
    // O papel saiu do quadro entre o desenho e o clique: abre o quadro da sala.
    expect(w.target({ area: WEB.id, card: 'ado:99' })).toMatchObject({ kind: 'room' });
    expect(w.target({ area: 'sala-que-não-existe', card: null })).toBeNull();
  });
});

// ---------------------------------------------------------------- no Sim de verdade

const theme: RoomTheme = { carpet: '#4f6d8f', carpet2: '#486685', wall: { base: '#e6e2da', trim: '#9a8f80', pattern: 'plain' }, accent: '#3f7fd8', deskVariant: 'wood', chairVariant: 'black' };
const appearance: Appearance = { skin: '#f0c8a0', hair: '#3a2a20', hairStyle: 'short', eyes: '#222', top: '#3f7fd8', topAccent: '#fff', topStyle: 'tshirt', bottom: '#333', shoes: '#111', accessory: 'none', accessoryColor: '#000', lanyard: null, look: 'm' };
const art = { appearanceFromSeed: () => appearance, roomTheme: () => theme } as unknown as ArtModule;

function agent(id: string): AgentInfo {
  return { id, kind: 'main', roomId: WEB.id, name: id, look: 'f', role: 'Agente principal', sessionId: `s-${id}`, account: '.claude', status: 'working', recent: [], tasks: [], startedAt: T0, lastEventAt: T0, statusSince: T0, stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 }, seed: 7919 };
}

class World {
  sim: Sim;
  now = T0;
  rev = 0;
  rooms = [WEB];
  agents = [agent('a')];

  constructor(
    public info: IrisInfo | undefined,
    public board: BoardSummary | undefined,
    visit = false,
  ) {
    this.sim = new Sim(art, () => ({ ...DEFAULT_WORLD_OPTIONS, liveliness: 'calm' }), null, { visit });
    this.push();
    this.sim.iris.nextOutingAt = Infinity;
    this.run(1);
  }

  push(): void {
    const snap: OfficeSnapshot = {
      rev: ++this.rev,
      serverTime: this.now,
      rooms: this.rooms,
      agents: this.agents,
      accounts: [],
      ...(this.info ? { iris: this.info } : {}),
      ...(this.board ? { board: this.board } : {}),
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

  /** Os papéis no quadro da sala. */
  ids(): string[] {
    return this.sim.boardWorld.notes(WEB.id).map((n) => n.id);
  }

  hasBoards(): boolean {
    return [...this.sim.building.core, ...this.sim.building.rooms].some((a) => a.furniture.some((f) => f.kind === BOARD_KIND));
  }
}

describe('quadros do escritório no Sim', () => {
  it('sem o quadro e sem a Iris o prédio é o do original', () => {
    const w = new World(undefined, undefined);
    expect(w.hasBoards()).toBe(false);
    expect(w.sim.boardWorld.active).toBe(false);
  });

  it('só com o quadro (sem a Iris) a sala e a recepção ganham o quadro, com os cards', () => {
    const w = new World(undefined, summary());
    expect(w.hasBoards()).toBe(true);
    expect(w.sim.rooms.get(WEB.id)!.layout.furniture.some((f) => f.kind === BOARD_KIND)).toBe(true);
    expect(w.sim.boardWorld.notes(WEB.id).map((n) => n.id)).toEqual(['ado:1', 'ado:2']);
    expect(w.sim.boardWorld.notes(RECEPTION_ID)).toHaveLength(3);
  });

  it('o quadro some junto quando é desligado, e na Visita nunca aparece', () => {
    const w = new World(undefined, summary());
    w.board = undefined;
    w.push();
    expect(w.hasBoards()).toBe(false);
    expect(new World(undefined, summary(), true).hasBoards()).toBe(false);
  });

  it('com a Iris e o quadro: o card que a Iris pregou e o quadro já mostra não aparece duas vezes', () => {
    const w = new World(iris({ tasks: [irisTask(1, { sessionId: 's-a' }), irisTask(7, { sessionId: 's-a' })] }), summary());
    expect(w.sim.iris.boards.pinned(WEB.id)).toEqual(['ado:1', 'ado:7', 'ado:2']);
    expect(w.ids()).toEqual(['ado:1', 'ado:7', 'ado:2']);
  });

  it('card novo no quadro: o papel só aparece quando a Iris chega à sala; concluído, ela vai tirar', () => {
    const only = (...cards: BoardRoomCard[]) => summary({ rooms: { 'c:/code/acme/web': cards }, lobby: cards });
    const w = new World(iris(), only());
    expect(w.ids()).toEqual([]);
    w.board = only(card(5, { claude: 'working' }));
    w.push();
    expect(w.ids()).toEqual([]);
    expect(w.sim.iris.boards.nextJob()).toEqual({ area: WEB.id, why: 'pin' });
    expect(w.run(60, () => w.ids().length === 1)).toBe(true);
    expect(w.sim.iris.social()?.where).toEqual({ kind: 'board', room: 'web' });
    w.board = only();
    w.push();
    expect(w.ids()).toEqual(['ado:5']);
    expect(w.run(90, () => w.ids().length === 0)).toBe(true);
  });

  it('com a Iris fora do ar os papéis mudam sozinhos, e ela não corre para refazer tudo ao voltar', () => {
    const w = new World(iris({ online: false }), summary());
    w.board = summary({ rooms: { 'c:/code/acme/web': [card(5)] } });
    w.push();
    expect(w.ids()).toEqual(['ado:5']);
    w.info = iris();
    w.push();
    expect(w.sim.iris.boards.nextJob()).toBeNull();
  });

  it('a sala que está fechando fica com os papéis e a Iris não vai até lá', () => {
    const w = new World(iris(), summary());
    w.rooms = [];
    w.agents = [];
    w.push();
    expect(w.sim.iris.boards.nextJob()).toBeNull();
    expect(w.ids()).toEqual(['ado:1', 'ado:2']);
  });

  it('a Iris vai ao quadro da recepção quando o quadro começa a sincronizar (`board.syncing`)', () => {
    const w = new World(iris(), summary());
    expect(w.sim.iris.boards.nextJob()).toBeNull();
    w.board = summary({ syncing: true, rev: 2 });
    w.push();
    expect(w.sim.iris.boards.nextJob()).toEqual({ area: RECEPTION_ID, why: 'tidy' });
    expect(w.run(60, () => w.sim.iris.boards.visit?.area === RECEPTION_ID)).toBe(true);
    expect(w.sim.iris.social()?.where).toEqual({ kind: 'board', room: null });
  });

  it('com o quadro aqui, o `workflowSyncing` antigo da Iris não manda mais; sem o quadro, continua valendo', () => {
    const withBoard = new World(iris(), summary());
    withBoard.info = iris({ workflowSyncing: true });
    withBoard.push();
    expect(withBoard.sim.iris.boards.nextJob()).toBeNull();

    const old = new World(iris(), undefined);
    old.info = iris({ workflowSyncing: true });
    old.push();
    expect(old.sim.iris.boards.nextJob()).toEqual({ area: RECEPTION_ID, why: 'tidy' });
  });
});
