// Fork (Board): os quadros de cards dentro do `Sim` (client/src/world/sim/sim.ts tem um `BoardWorld`). A cada snapshot
// ele guarda o resumo do quadro (`OfficeSnapshot.board`; no ?mock=1, o do quadro de mentira) e decide os cards de cada
// sala e da recepção (as regras estão em board/world.ts). O renderer pede o desenho dos papéis na ardósia de cada
// `blackboard_stand` (draw), e o que foi desenhado fica guardado para o clique e a dica (pick, target).
//
// Sem resumo (quadro desligado, servidor antigo, Visita, timelapse) `active` é falso e nada daqui aparece: os quadros
// seguem com as tarefas da Iris (client/src/iris/boards.ts), como antes.
import { BOARD_ROOM_MAX, type BoardRoomCard, type BoardSummary } from '../../../shared/board';
import type { OfficeSnapshot } from '../../../shared/types';
import { RECEPTION_ID } from '../world/layout/core';
import { irisNote, mergeNotes, MockRoomAlias, roomCards, type WorldNote } from './world';
import { boardOffice, type BoardTarget } from './world-bus';
import { drawCounts, drawNotes, drawSyncCue, type Rect } from './world-draw';

/** Um quadro do escritório sob o clique: a área dele e, se foi num papel, o card (o `Hit` de world/input.ts). */
export interface BoardHit {
  type: 'board';
  area: string;
  card: string | null;
}

/** Depois deste tempo sem ser desenhado, o quadro não está mais na tela (não recebe clique). */
const HIT_FRESH_MS = 500;
/** A moldura em volta da ardósia e a bandeja de giz embaixo também são o quadro (px do mundo). */
const FRAME = 2;
const TRAY = 4;

const EMPTY: readonly WorldNote[] = [];

interface DrawnBoard {
  slate: Rect;
  notes: { rect: Rect; id: string }[];
  at: number;
}

const clock = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class BoardWorld {
  /** O resumo do quadro em uso; null = sem quadro (nada daqui aparece). */
  summary: BoardSummary | null = null;
  /** Sala (área) -> nome e pasta de código (no ?mock=1, a pasta de mentira que ficou com ela). */
  private rooms = new Map<string, { name: string; path: string }>();
  private roomPaths: string[] = [];
  /** Os cards do quadro em cada área (salas e recepção). */
  private cards = new Map<string, BoardRoomCard[]>();
  /** Os cards das tarefas abertas da Iris, pelo id (para os pregos que sobram). */
  private irisNotes = new Map<string, WorldNote>();
  private merged = new Map<string, { key: string; notes: readonly WorldNote[] }>();
  private drawn = new Map<string, DrawnBoard>();
  private alias = new MockRoomAlias();
  private version = 0;

  /** `irisPinned`: os cards que a Iris tem pregados no quadro de uma área (IrisBoards.pinned), na ordem. */
  constructor(private readonly irisPinned: (areaId: string) => readonly string[] = () => []) {}

  /** Há um quadro de cards nesta página: os quadros do escritório mostram os cards dele. */
  get active(): boolean {
    return this.summary !== null;
  }

  /** O quadro está sincronizando; null = sem quadro aqui (vale o `workflowSyncing` da Iris). */
  get syncing(): boolean | null {
    return this.summary ? this.summary.syncing : null;
  }

  /** Novo snapshot (null = sem quadro: a Visita). */
  sync(snap: Pick<OfficeSnapshot, 'rooms' | 'board' | 'iris'> | null): void {
    const own = snap?.board ?? null;
    const mock = snap && !own ? boardOffice.mockSummary() : null;
    const summary = own ?? mock;
    this.summary = summary;
    this.version++;
    this.rooms.clear();
    this.cards.clear();
    this.irisNotes.clear();
    this.roomPaths = [];
    if (!snap || !summary) {
      this.drawn.clear();
      return;
    }
    let pathOf = (r: { path: string }): string => r.path;
    if (mock) {
      // ?mock=1: as salas do simulador ficam com as pastas dos cards de mentira, por ordem de chegada.
      const bySlot = [...snap.rooms].sort((a, b) => a.slot - b.slot).map((r) => r.path);
      const alias = this.alias.assign(bySlot, Object.keys(summary.rooms));
      pathOf = (r) => alias.get(r.path) ?? r.path;
    }
    this.roomPaths = snap.rooms.map(pathOf);
    for (const r of snap.rooms) {
      const path = pathOf(r);
      this.rooms.set(r.id, { name: r.name, path });
      this.cards.set(r.id, roomCards(summary.rooms, path, this.roomPaths));
    }
    this.cards.set(RECEPTION_ID, summary.lobby.slice(0, BOARD_ROOM_MAX));
    for (const t of snap.iris?.tasks ?? []) {
      const note = irisNote(t);
      if (note && !this.irisNotes.has(note.id)) this.irisNotes.set(note.id, note);
    }
  }

  /** Os papéis do quadro de uma área agora (até 3): os cards do quadro e, nos pregos que sobram, os que a Iris pregou. */
  notes(areaId: string): readonly WorldNote[] {
    const cards = this.cards.get(areaId);
    if (!this.summary || !cards) return EMPTY;
    const pinned = this.irisPinned(areaId);
    const key = `${this.version}|${pinned.join('|')}`;
    const hit = this.merged.get(areaId);
    if (hit?.key === key) return hit.notes;
    const extras = pinned.map((id) => this.irisNotes.get(id)).filter((n): n is WorldNote => !!n);
    const notes = mergeNotes(cards, extras);
    this.merged.set(areaId, { key, notes });
    return notes;
  }

  /**
   * Desenha os papéis na ardósia do quadro de uma área (`slate` em px do mundo). `clickable`: o quadro está no lugar e
   * no tamanho de verdade (fora da animação de montagem), então o que foi desenhado vale para o clique.
   */
  draw(ctx: CanvasRenderingContext2D, areaId: string, slate: Rect, now: number, clickable = true): void {
    const summary = this.summary;
    if (!summary || !this.cards.has(areaId)) return;
    const notes = this.notes(areaId);
    const rects = drawNotes(ctx, slate, notes, now);
    if (areaId === RECEPTION_ID) {
      drawCounts(ctx, slate, summary.counts);
      if (summary.syncing) drawSyncCue(ctx, slate, now);
    }
    if (!clickable) {
      this.drawn.delete(areaId);
      return;
    }
    this.drawn.set(areaId, { slate: { x: Math.round(slate.x), y: Math.round(slate.y), w: slate.w, h: slate.h }, notes: rects.map((rect, i) => ({ rect, id: notes[i].id })), at: clock() });
  }

  /** O quadro (e o papel) no ponto (px do mundo), entre os desenhados há pouco; null = nenhum. */
  pick(wx: number, wy: number): BoardHit | null {
    const t = clock();
    for (const [area, d] of this.drawn) {
      if (t - d.at > HIT_FRESH_MS) continue;
      const s = d.slate;
      if (wx < s.x - FRAME || wx >= s.x + s.w + FRAME || wy < s.y - FRAME || wy >= s.y + s.h + TRAY) continue;
      // Meio pixel de folga em volta do papel (e a tachinha em cima): o papel tem poucos pixels.
      const note = d.notes.find((n) => wx >= n.rect.x - 0.5 && wx < n.rect.x + n.rect.w + 0.5 && wy >= n.rect.y - 1.5 && wy < n.rect.y + n.rect.h + 0.5);
      return { type: 'board', area, card: note?.id ?? null };
    }
    return null;
  }

  /** O que o clique (ou a dica) num quadro abre; null = o quadro sumiu desde o clique. */
  target(hit: { area: string; card: string | null }): BoardTarget | null {
    const summary = this.summary;
    if (!summary) return null;
    const notes = this.notes(hit.area);
    const note = hit.card ? notes.find((n) => n.id === hit.card) : undefined;
    if (note) return { kind: 'card', area: hit.area, note };
    if (hit.area === RECEPTION_ID) return { kind: 'lobby', area: hit.area, notes, counts: summary.counts, syncing: summary.syncing };
    const room = this.rooms.get(hit.area);
    return room ? { kind: 'room', area: hit.area, name: room.name, path: room.path, roomPaths: this.roomPaths, notes } : null;
  }
}
