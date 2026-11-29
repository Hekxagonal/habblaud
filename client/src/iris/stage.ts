// Fork (Iris): a personagem da Iris atrás do balcão da recepção, virada para a frente e parada. Como o visitante da
// cena Visita (world/sim/visitor.ts), fica fora de `Sim.chars`: não vem dos agentes do snapshot, não tem rotina nem vida
// social, não reserva lugar e não usa o elevador. Aparece com `snapshot.iris.online` e some quando a Iris sai do ar; o
// `Sim` da Visita nunca a recebe. Cada fala nova da Iris vira o balão de fala ('say' de render/overlay.ts).
import type { IrisInfo, IrisLine } from '../../../shared/iris';
import type { AgentInfo } from '../../../shared/types';
import { hash32 } from '../../../shared/hash';
import { tr } from '../../../shared/i18n';
import type { Appearance, ArtModule, Pose } from '../art/api';
import { coreAreas } from '../world/layout/building';
import { RECEPTION_ID } from '../world/layout/core';
import { Character } from '../world/sim/character';
import { bubbleText, IRIS_ID, IRIS_LANYARD, IrisLineTracker, SAY_QUEUE_MAX, sayDurationMs } from './model';

/** Balão de quem está pensando (mood 'thinking', sem fala em curso). */
export const THINKING_TEXT = '…';
const FADE_IN_MS = 400;
/** Aceno ou risada no começo da fala, depois a pose de conversa. */
const GESTURE_MS = 1_600;

/** A Iris como "agente" do `Sim` só para desenhar (etiqueta, balão, hit-test). */
export function irisAgentInfo(name: string, now: number): AgentInfo {
  return {
    id: IRIS_ID,
    kind: 'main',
    provider: 'claude',
    roomId: RECEPTION_ID,
    name,
    look: 'f',
    role: tr('Assistente'),
    sessionId: IRIS_ID,
    account: '',
    status: 'idle',
    recent: [],
    tasks: [],
    startedAt: now,
    lastEventAt: now,
    statusSince: now,
    stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
    seed: hash32('iris:habblaud'),
  };
}

/** Aparência fixa: a da semente, com a roupa e o headset roxos e o crachá próprio. */
export function irisAppearance(base: Appearance): Appearance {
  return {
    ...base,
    look: 'f',
    hair: '#2f2238',
    hairStyle: 'ponytail',
    top: '#6f52d9',
    topAccent: '#cbbcff',
    topStyle: 'blouse',
    accessory: 'headphones',
    accessoryColor: '#2a2340',
    lanyard: IRIS_LANYARD,
    facialHair: 'none',
  };
}

/** Tile atrás do meio do balcão da recepção (os pés da Iris), ou null se o núcleo mudar e o balcão sumir. */
export function deskTile(): { tx: number; ty: number } | null {
  const reception = coreAreas().find((a) => a.id === RECEPTION_ID);
  const desk = reception?.furniture.find((f) => f.kind === 'reception_desk');
  return desk ? { tx: desk.tx + 1, ty: desk.ty - 1 } : null;
}

export class IrisStage {
  /** A personagem (null = fora do ar ou sem Iris). */
  ch: Character | null = null;
  /** A Iris do último snapshot (placas das salas, humor). */
  info: IrisInfo | undefined;
  private readonly tracker = new IrisLineTracker();
  private queue: IrisLine[] = [];
  private current: IrisLine | null = null;
  private spawnedAt = 0;

  constructor(private readonly art: Pick<ArtModule, 'appearanceFromSeed'>) {}

  /** Novo snapshot (undefined = sem Iris, ou o `Sim` da Visita). */
  sync(iris: IrisInfo | undefined, now: number): void {
    this.info = iris;
    // as falas sempre passam pelo marcador: as que chegam com ela fora do ar não aparecem depois
    const fresh = this.tracker.take(iris?.lines);
    if (!iris?.online) {
      this.ch = null;
      this.queue = [];
      this.current = null;
      return;
    }
    if (!this.ch) this.ch = this.spawn(iris, now);
    if (!this.ch) return;
    if (this.ch.info.name !== iris.name) this.ch.info = { ...this.ch.info, name: iris.name };
    this.queue.push(...fresh);
    if (this.queue.length > SAY_QUEUE_MAX) this.queue.splice(0, this.queue.length - SAY_QUEUE_MAX);
  }

  private spawn(iris: IrisInfo, now: number): Character | null {
    const tile = deskTile();
    if (!tile) return null;
    const info = irisAgentInfo(iris.name, now);
    let appearance: Appearance;
    try {
      appearance = irisAppearance(this.art.appearanceFromSeed(info.seed, { look: 'f', sub: false }));
    } catch {
      return null;
    }
    const ch = new Character(info, appearance);
    ch.placeAtTile(tile.tx, tile.ty);
    ch.dir = 'down';
    ch.setPose('stand');
    ch.alpha = 0;
    this.spawnedAt = now;
    return ch;
  }

  /** A cada frame: balão da fala (uma de cada vez), "…" pensando e a pose. */
  update(dt: number, now: number): void {
    const ch = this.ch;
    if (!ch) return;
    ch.animT += dt * 1000;
    ch.alpha = Math.min(1, Math.max(0, (now - this.spawnedAt) / FADE_IN_MS));
    if (this.current && now >= ch.sayUntil) this.current = null;
    if (!this.current && this.queue.length) {
      const line = this.queue.shift()!;
      this.current = line;
      ch.sayText = bubbleText(line.text);
      ch.sayAt = now;
      ch.sayUntil = now + sayDurationMs(line.text);
    }
    if (!this.current && this.info?.mood === 'thinking') {
      // renovado a cada frame enquanto pensa; some num instante quando o humor muda
      if (ch.sayText !== THINKING_TEXT || now >= ch.sayUntil) ch.sayAt = now;
      ch.sayText = THINKING_TEXT;
      ch.sayUntil = now + 600;
    }
    ch.dir = 'down';
    ch.setPose(this.pose(now));
  }

  private pose(now: number): Pose {
    const line = this.current;
    if (!line || !this.ch) return 'stand';
    const early = now - this.ch.sayAt < GESTURE_MS;
    if (early && line.emotion === 'wave') return 'raise_hand';
    if (early && line.emotion === 'joy') return 'laugh';
    return 'talk';
  }
}
