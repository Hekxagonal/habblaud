// Fork (Iris): os quadros de cards. Com a Iris ligada, cada sala de projeto e a recepção ganham um quadro negro de pé
// (art 'blackboard_stand') num canto livre do chão, e o quadro mostra papéis pregados (até 3), um por card:
//
// - Sala de projeto: os cards das tarefas abertas (working/waiting) dos agentes daquela sala (iris.tasks, pela sessão do
//   agente ou pela pasta). Quando um card entra ou sai, a Iris vai até o quadro e prega ou tira o papel (o quadro só muda
//   quando ela chega). Quando a nota de uma tarefa muda, ela vai anotar no papel daquele card (sem papel novo).
// - Recepção: os cards em andamento no prédio todo. A Iris passa lá às vezes quando está à toa e sempre que o My
//   Workflow começa uma sincronização (`IrisInfo.workflowSyncing`); é nessas idas que o quadro de lá se atualiza.
// - O agente com o card pregado no quadro da sala dele vai, de tempos em tempos enquanto trabalha, consultar o quadro e
//   volta à mesa (o planejador do `Sim` o leva de volta quando a fila acaba, como na cena da pergunta).
//
// Sem a Iris (ou na Visita), nada disso existe: o layout é o do original (Sim.roomLayout, Sim.relayout). Ao abrir a
// página, os quadros já aparecem como estão (sem a Iris correr para atualizar tudo).
//
// Fork (Board): com o quadro de cards dentro do Habblaud (`OfficeSnapshot.board`), os quadros existem mesmo sem a Iris e
// mostram os cards de verdade (client/src/board/world.ts). Quem prega e tira os papéis continua sendo a Iris: o quadro diz
// que cards cada sala deveria ter (`boardWorld.wanted`) e o papel só muda quando ela chega. Com ela fora do ar, os
// quadros se atualizam sozinhos. Na recepção ela espera o sync do quadro acabar (`board.syncing`) para atualizar os papéis.
import type { IrisInfo, IrisTask } from '../../../shared/iris';
import { irisTaskFor, irisTaskOpen, normPath } from '../../../shared/iris';
import type { FurnitureKind } from '../art/api';
import { FOOT_DX, FOOT_DY, TILE } from '../world/constants';
import { coreAreas, paintArea } from '../world/layout/building';
import { RECEPTION_ID } from '../world/layout/core';
import type { AreaLayout, SpotDef, SpotKind } from '../world/layout/types';
import { BLOCKED, FREE, WalkGrid } from '../world/path/grid';
import type { Character } from '../world/sim/character';
import type { Step } from '../world/sim/steps';

export const BOARD_KIND: FurnitureKind = 'blackboard_stand';
export const BOARD_SPOT: SpotKind = 'board';
/** Papéis que cabem num quadro. */
export const BOARD_MAX = 3;
/** Chance de a Iris, na hora de um passeio, ir arrumar o quadro da recepção. */
export const RECEPTION_VISIT_CHANCE = 0.25;
/** O agente vai consultar o quadro pela primeira vez entre estes tempos depois de o card ser pregado... */
export const CONSULT_FIRST_MS: readonly [number, number] = [90_000, 240_000];
/** ...e depois, entre estes. */
export const CONSULT_EVERY_MS: readonly [number, number] = [240_000, 540_000];
/** Quanto tempo ele fica lendo o quadro. */
const CONSULT_READ_MS: readonly [number, number] = [6_000, 10_000];
/** Sem poder ir agora (não está na mesa, lugar ocupado): tenta de novo depois disto. */
const CONSULT_RETRY_MS = 20_000;
/** Quanto a Iris espera, no quadro da recepção, o sync acabar. */
const SYNC_WAIT_MS = 120_000;
/** A Iris pregando ou anotando, e lendo o quadro depois. */
const PIN_MS = 2_200;
const LOOK_MS = 1_400;

/** Por que a Iris vai a um quadro. */
export type BoardWhy = 'pin' | 'unpin' | 'note' | 'tidy';
export interface BoardJob {
  area: string;
  why: BoardWhy;
}

const key = (x: number, y: number): string => `${x},${y}`;

// ---------------------------------------------------------------- lugar do quadro (puro)

/** Ponto preferido do quadro numa sala: o lado oposto ao do quadro branco da parede, logo abaixo da parede. */
export function roomBoardPrefer(area: AreaLayout): { x: number; y: number } {
  const wb = area.spots.find((s) => s.kind === 'whiteboard');
  const x = wb ? 2 * area.rect.x + area.rect.w - 1 - wb.tx : area.rect.x + area.rect.w - 3;
  return { x, y: area.rect.y + 3 };
}

/** Ponto preferido na recepção: o canto livre à direita do balcão, perto da Iris. */
export function receptionBoardPrefer(area: AreaLayout): { x: number; y: number } {
  return { x: area.rect.x + 12, y: area.rect.y + 3 };
}

/**
 * A área com o quadro (2x1, bloqueia) e os dois lugares de quem o usa (os tiles logo abaixo, virados para cima), no
 * canto livre mais perto de `prefer`. Só vale um canto em que tudo o que se alcançava continua alcançável (lugares da
 * área e os do quadro, a partir da porta). Sem canto possível, a área volta como estava.
 */
export function placeBoard(area: AreaLayout, prefer: { x: number; y: number }): AreaLayout {
  const { rect } = area;
  const grid = new WalkGrid(rect.x + rect.w, rect.y + rect.h);
  paintArea(grid, area);
  const spotTiles = new Set(area.spots.map((s) => key(s.tx, s.ty)));
  const door = area.door;
  const inDoor = (x: number, y: number): boolean => !!door && x >= door.x && x < door.x + door.w && y >= door.y && y < door.y + door.h;
  const clear = (x: number, y: number): boolean => grid.get(x, y) === FREE && !spotTiles.has(key(x, y)) && !inDoor(x, y);
  const starts: Array<[number, number]> = [];
  if (door) for (let y = door.y; y < door.y + door.h; y++) for (let x = door.x; x < door.x + door.w; x++) starts.push([x, y]);
  else for (let x = rect.x; x < rect.x + rect.w; x++) if (grid.walkable(x, rect.y + rect.h - 1)) starts.push([x, rect.y + rect.h - 1]);
  const targets: Array<[number, number]> = area.spots.map((s) => [s.tx, s.ty]);

  // Fork (Board): com a porta em cima (salas do sul), as colunas dela são o caminho de quem entra
  const inPath = (x: number): boolean => !!door && door.y === rect.y && x + 1 >= door.x && x < door.x + door.w;

  const nearest = (y0: number, y1: number, ok: (x: number, y: number) => boolean): { x: number; y: number } | null => {
    let found: { x: number; y: number } | null = null;
    let foundD = Infinity;
    for (let y = y0; y <= y1; y++) {
      for (let x = rect.x + 1; x <= rect.x + rect.w - 3; x++) {
        if (!ok(x, y) || !clear(x, y) || !clear(x + 1, y) || !clear(x, y + 1) || !clear(x + 1, y + 1)) continue;
        const d = Math.abs(x + 0.5 - prefer.x) + Math.abs(y - prefer.y);
        if (d >= foundD) continue;
        if (!reachable(area, x, y, starts, [...targets, [x, y + 1], [x + 1, y + 1]])) continue;
        found = { x, y };
        foundD = d;
      }
    }
    return found;
  };
  let best = nearest(rect.y + 3, rect.y + rect.h - 3, () => true);
  // Fork (Board): caiu na frente da porta (a mesa de reunião ocupa o canto preferido): vai para o lado, junto à parede
  if (best && inPath(best.x)) best = nearest(rect.y + 2, rect.y + 2, (x) => !inPath(x)) ?? best;
  if (!best) return area;
  const id = `${area.id}#iris:board`;
  const spots: SpotDef[] = [0, 1].map((i) => ({
    id: `${area.id}#iris:board-${i}`,
    kind: BOARD_SPOT,
    areaId: area.id,
    tx: best.x + i,
    ty: best.y + 1,
    x: (best.x + i) * TILE + FOOT_DX + (i === 0 ? 2 : -2),
    y: (best.y + 1) * TILE + FOOT_DY - 3,
    dir: 'up',
    furnitureId: id,
  }));
  return {
    ...area,
    furniture: [...area.furniture, { id, kind: BOARD_KIND, tx: best.x, ty: best.y, order: 0.55 }],
    spots: [...area.spots, ...spots],
  };
}

/** Com o quadro em (bx, by), todos os `targets` ainda se alcançam a partir de `starts`? */
function reachable(area: AreaLayout, bx: number, by: number, starts: Array<[number, number]>, targets: Array<[number, number]>): boolean {
  const grid = new WalkGrid(area.rect.x + area.rect.w, area.rect.y + area.rect.h);
  paintArea(grid, area);
  grid.fill(bx, by, 2, 1, BLOCKED);
  const seen = new Set<string>();
  const todo = starts.filter(([x, y]) => grid.walkable(x, y));
  for (const [x, y] of todo) seen.add(key(x, y));
  while (todo.length) {
    const [x, y] = todo.pop()!;
    for (const [nx, ny] of [
      [x + 1, y],
      [x - 1, y],
      [x, y + 1],
      [x, y - 1],
    ]) {
      const k = key(nx, ny);
      if (seen.has(k) || !grid.walkable(nx, ny)) continue;
      seen.add(k);
      todo.push([nx, ny]);
    }
  }
  return targets.every(([x, y]) => seen.has(key(x, y)));
}

// ---------------------------------------------------------------- o que cada quadro mostra (puro)

/** Os papéis depois de atualizar: os que continuam ficam onde estão; os novos entram no fim, até BOARD_MAX. */
export function reconcile(shown: readonly string[], wanted: readonly string[]): string[] {
  const want = new Set(wanted);
  const out = shown.filter((id) => want.has(id));
  for (const id of wanted) {
    if (out.length >= BOARD_MAX) break;
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** O que os quadros usam do `Sim` (o próprio `Sim` serve). */
export interface BoardsHost {
  readonly chars: ReadonlyMap<string, Character>;
  readonly rooms: ReadonlyMap<string, { readonly id: string; readonly listed: boolean; readonly phase: string; readonly info: { readonly path: string; readonly name: string } }>;
  readonly spots: {
    ofKind(kind: SpotKind): readonly SpotDef[];
    isFree(id: string, by?: string): boolean;
  };
  reserveTemp(ch: Character, spot: SpotDef): boolean;
  releaseTemp(ch: Character): void;
  clearPlan(ch: Character): void;
  interruptible(s: Step): boolean;
  /**
   * Fork (Board): o quadro de cards do Habblaud (client/src/board/world-sim.ts). `syncing` null = não há quadro nesta
   * página, e valem o `workflowSyncing` e as tarefas da Iris. `wanted` = os cards que o quadro de uma área deveria
   * mostrar (`extras`: os das tarefas da Iris naquela área).
   */
  readonly boardWorld?: { readonly active: boolean; readonly syncing: boolean | null; wanted(areaId: string, extras: readonly string[]): string[] };
}

function between(rng: () => number, [a, b]: readonly [number, number]): number {
  return a + rng() * (b - a);
}

export class IrisBoards {
  /** Há quadros (Iris ligada e fora da Visita). */
  enabled = false;
  /** A ida da Iris a um quadro em curso (o painel diz onde ela está). */
  visit: BoardJob | null = null;
  /** Os cards pregados em cada quadro (por área), na ordem dos papéis. */
  private shown = new Map<string, string[]>();
  /** Os cards que cada quadro deveria mostrar (do último snapshot). */
  private desired = new Map<string, string[]>();
  /** A última nota de cada tarefa (para saber quando muda). */
  private notes = new Map<string, string>();
  /** Salas com nota nova para a Iris anotar. */
  private writes = new Set<string>();
  /** A Iris deve passar no quadro da recepção (começou uma sincronização). */
  private reception = false;
  private syncing = false;
  private primed = false;
  private info: IrisInfo | undefined;
  /** Próxima consulta ao quadro de cada agente com card pregado. */
  private consultAt = new Map<string, number>();
  private coreCache: AreaLayout[] | null = null;

  constructor(private readonly host: BoardsHost) {}

  /** Liga ou desliga os quadros. true = mudou (o `Sim` refaz os layouts). */
  setEnabled(on: boolean): boolean {
    if (on === this.enabled) return false;
    this.enabled = on;
    this.coreCache = null;
    if (!on) {
      this.shown.clear();
      this.desired.clear();
      this.writes.clear();
      this.consultAt.clear();
      this.visit = null;
      this.reception = false;
      this.primed = false;
    }
    return true;
  }

  /** O layout de uma sala de projeto, com o quadro se ligado. */
  room(layout: AreaLayout): AreaLayout {
    return this.enabled ? placeBoard(layout, roomBoardPrefer(layout)) : layout;
  }

  /** As áreas do núcleo, com o quadro na recepção se ligado (sempre os mesmos objetos: o renderer não refaz à toa). */
  core(): AreaLayout[] {
    if (!this.enabled) return coreAreas();
    return (this.coreCache ??= coreAreas().map((a) => (a.id === RECEPTION_ID ? placeBoard(a, receptionBoardPrefer(a)) : a)));
  }

  /** Quantos papéis o quadro da área mostra agora (o estado do sprite). */
  papers(areaId: string): number {
    return Math.min(BOARD_MAX, this.shown.get(areaId)?.length ?? 0);
  }

  /** Os cards pregados num quadro (testes e depuração). */
  pinned(areaId: string): readonly string[] {
    return this.shown.get(areaId) ?? [];
  }

  /** A sala (área) de uma tarefa: a do agente da sessão; sem ele, a da pasta. */
  private roomOf(t: IrisTask): string | null {
    if (t.sessionId) {
      for (const ch of this.host.chars.values()) {
        if (ch.gone || ch.info.kind !== 'main' || ch.info.sessionId !== t.sessionId) continue;
        return this.host.rooms.has(ch.info.roomId) ? ch.info.roomId : null;
      }
    }
    if (!t.cwd) return null;
    const path = normPath(t.cwd);
    for (const r of this.host.rooms.values()) if (normPath(r.info.path) === path || normPath(r.id) === path) return r.id;
    return null;
  }

  private computeDesired(iris: IrisInfo): Map<string, string[]> {
    const out = new Map<string, string[]>();
    const all: string[] = [];
    for (const t of iris.tasks) {
      if (!t.card || !irisTaskOpen(t)) continue;
      const id = t.card.id;
      if (!all.includes(id)) all.push(id);
      const area = this.roomOf(t);
      if (!area) continue;
      const list = out.get(area) ?? [];
      if (!list.includes(id)) list.push(id);
      out.set(area, list);
    }
    out.set(RECEPTION_ID, all);
    return out;
  }

  /** Fork (Board): os cards que cada quadro deveria mostrar, com o quadro de cards do Habblaud. */
  private boardDesired(board: NonNullable<BoardsHost['boardWorld']>, iris: IrisInfo | undefined): Map<string, string[]> {
    const tasks = iris ? this.computeDesired(iris) : new Map<string, string[]>();
    const out = new Map<string, string[]>([[RECEPTION_ID, board.wanted(RECEPTION_ID, tasks.get(RECEPTION_ID) ?? [])]]);
    // a sala que está fechando fica com os papéis que tem
    for (const r of this.host.rooms.values()) out.set(r.id, r.listed ? board.wanted(r.id, tasks.get(r.id) ?? []) : [...this.pinned(r.id)]);
    return out;
  }

  /** O quadro da recepção está diferente do que deveria mostrar? */
  private receptionStale(): boolean {
    const cur = this.pinned(RECEPTION_ID);
    return !sameList(cur, reconcile(cur, this.desired.get(RECEPTION_ID) ?? []));
  }

  /** Novo snapshot. Na primeira vez os quadros já ficam como estão (quem abre a página não vê a Iris correr). */
  sync(iris: IrisInfo | undefined): void {
    this.info = iris;
    const board = this.host.boardWorld?.active ? this.host.boardWorld : null;
    if (!this.enabled || (!iris && !board)) return;
    // a sala que fechou leva os papéis: se abrir de novo, o quadro começa vazio
    for (const area of [...this.shown.keys()]) if (area !== RECEPTION_ID && !this.host.rooms.has(area)) this.shown.delete(area);
    this.desired = board ? this.boardDesired(board, iris) : this.computeDesired(iris!);
    // Fork (Board): com o quadro dentro do Habblaud quem diz que há um sync é ele (`OfficeSnapshot.board.syncing`); a
    // Iris nova nem manda mais o `workflowSyncing`. Sem o quadro aqui, vale o campo antigo.
    const syncing = this.host.boardWorld?.syncing ?? !!iris?.workflowSyncing;
    const tasks = iris?.tasks ?? [];
    // Fork (Board): com a Iris fora do ar não há quem pregue: os cards do quadro aparecem e somem sozinhos
    if (!this.primed || (board && !iris?.online)) {
      this.primed = true;
      this.settleAll();
      this.notes = new Map(tasks.map((t) => [t.id, t.note ?? '']));
      this.syncing = syncing;
      return;
    }
    // começou um sync: ela vai para a recepção; acabou e os cards mudaram: ela atualiza os papéis
    if (syncing !== this.syncing && (syncing || this.receptionStale())) this.reception = true;
    this.syncing = syncing;
    const present = new Set<string>();
    for (const t of tasks) {
      present.add(t.id);
      const note = t.note ?? '';
      const prev = this.notes.get(t.id);
      this.notes.set(t.id, note);
      if (prev === undefined || !note || note === prev || !t.card || !irisTaskOpen(t)) continue;
      const area = this.roomOf(t);
      if (area && this.shown.get(area)?.includes(t.card.id)) this.writes.add(area);
    }
    for (const id of [...this.notes.keys()]) if (!present.has(id)) this.notes.delete(id);
  }

  /** A próxima ida da Iris a um quadro: salas com card entrando ou saindo, depois notas, depois a recepção. */
  nextJob(): BoardJob | null {
    if (!this.enabled || !this.primed) return null;
    return this.roomJob() ?? (this.reception ? { area: RECEPTION_ID, why: 'tidy' } : null);
  }

  /** A próxima ida ao quadro de uma sala (as que ainda estão sendo montadas esperam). */
  private roomJob(): BoardJob | null {
    const areas = new Set([...this.desired.keys(), ...this.shown.keys()]);
    for (const area of areas) {
      if (area === RECEPTION_ID || this.host.rooms.get(area)?.phase !== 'ready') continue;
      const cur = this.shown.get(area) ?? [];
      const next = reconcile(cur, this.desired.get(area) ?? []);
      if (!sameList(cur, next)) return { area, why: next.some((id) => !cur.includes(id)) ? 'pin' : 'unpin' };
    }
    for (const area of this.writes) {
      if (this.host.rooms.has(area)) return { area, why: 'note' };
      this.writes.delete(area);
    }
    return null;
  }

  /** Um lugar livre na frente do quadro da área (para `by`), ou null. */
  private boardSpot(area: string, by: Character): SpotDef | null {
    const spots = this.host.spots.ofKind(BOARD_SPOT).filter((s) => s.areaId === area && this.host.spots.isFree(s.id, by.id));
    if (!spots.length) return null;
    return spots.reduce((a, b) => (Math.abs(b.tx - by.tx) + Math.abs(b.ty - by.ty) < Math.abs(a.tx - by.tx) + Math.abs(a.ty - by.ty) ? b : a));
  }

  /**
   * A Iris vai ao quadro: reserva um lugar na frente dele, anda até lá, prega/tira/anota (o quadro muda nessa hora), dá
   * uma olhada e solta o lugar (o palco a traz de volta ao balcão). false = sem lugar livre agora.
   */
  planVisit(ch: Character, job: BoardJob, say: (why: BoardWhy) => void): boolean {
    const spot = this.boardSpot(job.area, ch);
    if (!spot || !this.host.reserveTemp(ch, spot)) return false;
    this.visit = job;
    if (ch.atSpot || ch.seated) ch.queue.push({ t: 'exit' });
    ch.queue.push({ t: 'go', tx: spot.tx, ty: spot.ty, fx: spot.x, fy: spot.y, dir: spot.dir });
    // na recepção ela espera o sync acabar (os cards novos chegam no fim dele), a menos que uma sala precise dela
    if (job.area === RECEPTION_ID) ch.queue.push({ t: 'until', cond: () => !this.syncing || !!this.roomJob(), minMs: 0, maxMs: SYNC_WAIT_MS, pose: 'stand', dir: 'up' });
    ch.queue.push(
      { t: 'do', fn: () => say(job.why) },
      { t: 'act', pose: 'use', ms: PIN_MS, dir: 'up' },
      { t: 'do', fn: () => this.apply(job) },
      { t: 'act', pose: 'stand', ms: LOOK_MS, dir: 'up' },
      {
        t: 'do',
        fn: () => {
          this.host.releaseTemp(ch);
          this.visit = null;
        },
      },
    );
    return true;
  }

  /** O quadro da área passa a mostrar o que deve (a Iris chegou). */
  private apply(job: BoardJob): void {
    const area = job.area;
    this.shown.set(area, reconcile(this.shown.get(area) ?? [], this.desired.get(area) ?? []));
    this.writes.delete(area);
    if (area === RECEPTION_ID) this.reception = false;
  }

  /** A aba voltou de um tempo em segundo plano: tudo já atualizado, sem ida pela metade. */
  settleAll(): void {
    this.visit = null;
    for (const [area, want] of this.desired) this.shown.set(area, reconcile(this.shown.get(area) ?? [], want));
    for (const area of [...this.shown.keys()]) if (!this.desired.has(area)) this.shown.set(area, []);
    this.writes.clear();
    this.reception = false;
  }

  /** O card do agente, se estiver pregado no quadro da sala dele. */
  private pinnedCard(ch: Character): string | null {
    if (ch.info.kind !== 'main') return null;
    const t = irisTaskFor(this.info, ch.info);
    const id = t?.card && irisTaskOpen(t) ? t.card.id : null;
    return id && this.shown.get(ch.info.roomId)?.includes(id) ? id : null;
  }

  /**
   * A cada frame: o agente com o card pregado vai, de tempos em tempos enquanto trabalha, ler o quadro da sala dele.
   * Só sai da mesa parado nela (`busy` = está na cena da pergunta ou noutra coisa da Iris).
   */
  updateAgents(now: number, busy: (ch: Character) => boolean): void {
    if (!this.enabled || !this.primed) return;
    for (const ch of this.host.chars.values()) {
      if (ch.gone || ch.leaving || !this.pinnedCard(ch)) {
        this.consultAt.delete(ch.id);
        continue;
      }
      const at = this.consultAt.get(ch.id);
      if (at === undefined) {
        this.consultAt.set(ch.id, now + between(ch.rng, CONSULT_FIRST_MS));
        continue;
      }
      if (now < at) continue;
      const atDesk = !!ch.homeSpot && ch.atSpot === ch.homeSpot && !ch.queue.length && !(ch.step && !this.host.interruptible(ch.step));
      const spot = ch.mode === 'work' && atDesk && !ch.replan && !busy(ch) ? this.boardSpot(ch.info.roomId, ch) : null;
      if (!spot) {
        this.consultAt.set(ch.id, now + CONSULT_RETRY_MS);
        continue;
      }
      this.host.clearPlan(ch);
      if (!this.host.reserveTemp(ch, spot)) {
        this.consultAt.set(ch.id, now + CONSULT_RETRY_MS);
        continue;
      }
      ch.queue.push(
        { t: 'exit' },
        { t: 'go', tx: spot.tx, ty: spot.ty, fx: spot.x, fy: spot.y, dir: spot.dir },
        { t: 'act', pose: 'read', held: 'papers', ms: between(ch.rng, CONSULT_READ_MS), dir: 'up' },
        { t: 'do', fn: () => this.host.releaseTemp(ch) },
      );
      this.consultAt.set(ch.id, now + between(ch.rng, CONSULT_EVERY_MS));
    }
  }
}
