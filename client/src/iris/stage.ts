// Fork (Iris): a personagem da Iris. Fica no balcão da recepção e, à toa (humor 'idle', sem fala), sai para os passeios
// dos ociosos (iris/routine.ts) e entra nas rodas (world/social/), voltando ao balcão no fim.
//
// Escolha de arquitetura: ela fica FORA de `Sim.chars`, como o visitante da Visita (world/sim/visitor.ts). Em `chars`
// ela viraria agente para tudo o que conta agentes: ocupantes e luz das salas, a marcação de "sumiu do snapshot" (que a
// mandaria embora pelo elevador), o encolher do prédio, o fast-forward dos agentes, a carteira de moedinhas, os sons do
// teclado, o feed e o painel social. Fora dele, o `Sim` só a desenha (people()/person()), roda a fila de passos dela com
// os mesmos passos dos agentes (Sim.runQueue) e empresta as reservas temporárias de lugar (Sim.reserveTemp/releaseTemp);
// a Social a acha por `sim.person` e a aceita como companhia (Social.canJoin pergunta `available`).
//
// Prioridades: uma fala nova da Iris (from='iris') ou o humor 'thinking'/'speaking' interrompem o passeio e a roda; ela
// fala onde estiver (o balão vai junto) e depois volta ao balcão. Fora do ar, some (soltando o que tinha reservado). O
// `Sim` da Visita nunca a recebe.
import type { IrisInfo, IrisLine } from '../../../shared/iris';
import type { AgentInfo } from '../../../shared/types';
import { tr } from '../../../shared/i18n';
import type { Appearance, ArtModule, Pose } from '../art/api';
import type { WorldOptions } from '../world/api';
import { coreAreas } from '../world/layout/building';
import { RECEPTION_ID } from '../world/layout/core';
import { idleSitMs } from '../world/sim/behavior';
import { Character } from '../world/sim/character';
import type { Step } from '../world/sim/steps';
import { active, type GatherKind, type Gathering, type Program } from '../world/social/gathering';
import type { AppearanceParts } from '../../../shared/appearance';
import { IRIS_LINES, irisVoice, pickLine, type IrisSolo } from './lines';
import { bubbleText, IRIS_ID, IRIS_LANYARD, IrisLineTracker, SAY_QUEUE_MAX, sayDurationMs } from './model';
import { irisSeed, planIrisOuting, type RoutineHost } from './routine';

/** Balão de quem está pensando (mood 'thinking', sem fala em curso). */
export const THINKING_TEXT = '…';
const FADE_IN_MS = 400;
/** Aceno ou risada no começo da fala, depois a pose de conversa. */
const GESTURE_MS = 1_600;
/** Depois de falar (ou pensar), um tempo no balcão antes de sair de novo. */
export const RESUME_MS = 6_000;
/** Fala curta dos passeios (como as das rodas). */
const CHIRP_MS = 2_600;
const CHIRP_CHANCE = 0.5;

/** Rodas recentes guardadas para o painel (as mais novas primeiro). */
export const ROUNDS_KEPT = 8;

/** O que o palco usa do `Sim` (além do que o planejador usa). */
export interface StageHost extends RoutineHost {
  readonly layoutVersion: number;
  runQueue(ch: Character, dt: number, now: number): boolean;
  interrupt(ch: Character): void;
  interruptible(s: Step): boolean;
  clearPlan(ch: Character): void;
  /** Um personagem pelo id (os nomes de quem está na roda com ela). */
  person(id: string): Character | undefined;
}

/** Uma roda de que a Iris participou (ou participa agora). */
export interface IrisRound {
  id: number;
  kind: GatherKind;
  program: Program | null;
  /** Os outros da roda (nomes), na ordem em que apareceram. */
  with: string[];
  /** Epoch ms de quando ela entrou. */
  at: number;
}

/** Onde a Iris está e o que faz agora no escritório (o painel põe em palavras; iris/profile.ts, whereText). */
export type IrisWhere =
  | { kind: 'speaking' }
  | { kind: 'thinking' }
  | { kind: 'round'; round: GatherKind; program: Program | null; with: string[]; going: boolean }
  | { kind: 'solo'; what: IrisSolo }
  | { kind: 'desk' }
  | { kind: 'returning' };

/** A vida social da Iris que o painel mostra (iris/bus.ts, irisSocialState). */
export interface IrisSocialState {
  where: IrisWhere;
  rounds: IrisRound[];
}

/** A Iris como "agente" do `Sim` só para desenhar (etiqueta, balão, hit-test) e para a persona das rodas. */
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
    seed: irisSeed(),
  };
}

/** As peças fixas da Iris (roupa e headset roxos): o personagem do canvas e o avatar dos painéis (ui/avatar.ts). */
export const IRIS_PARTS = {
  hair: '#2f2238',
  hairStyle: 'ponytail',
  top: '#6f52d9',
  topAccent: '#cbbcff',
  topStyle: 'blouse',
  accessory: 'headphones',
  accessoryColor: '#2a2340',
  facialHair: 'none',
} as const satisfies AppearanceParts;

/** Aparência fixa: a da semente, com a roupa e o headset roxos e o crachá próprio. */
export function irisAppearance(base: Appearance): Appearance {
  return { ...base, ...IRIS_PARTS, look: 'f', lanyard: IRIS_LANYARD };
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
  private now = 0;
  /** Próximo passeio (epoch ms). */
  nextOutingAt = 0;
  /** Sem passeio nem roda até aqui (acabou de falar). */
  private quietUntil = 0;
  private layoutSeen = -1;
  /** O passeio sozinha em curso (null = nenhum). */
  private solo: IrisSolo | null = null;
  /** A roda em que ela está (para guardar as rodas recentes). */
  private round: Gathering | null = null;
  private rounds: IrisRound[] = [];

  constructor(
    private readonly art: Pick<ArtModule, 'appearanceFromSeed'>,
    private readonly host: StageHost,
    private readonly options: () => Pick<WorldOptions, 'liveliness'>,
  ) {}

  /** Novo snapshot (undefined = sem Iris, ou o `Sim` da Visita). */
  sync(iris: IrisInfo | undefined, now: number): void {
    this.info = iris;
    // as falas sempre passam pelo marcador: as que chegam com ela fora do ar não aparecem depois
    const fresh = this.tracker.take(iris?.lines);
    if (!iris?.online) {
      // sai da roda e solta os lugares que tinha reservado antes de sumir
      if (this.ch) this.host.clearPlan(this.ch);
      this.ch = null;
      this.queue = [];
      this.current = null;
      this.solo = null;
      this.round = null;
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
    this.nextOutingAt = now + idleSitMs(ch.rng, this.options().liveliness);
    return ch;
  }

  /** Falando de verdade (ou pensando): nada de passeio nem de fala das rodas. */
  busy(): boolean {
    const mood = this.info?.mood;
    return !!this.current || mood === 'thinking' || mood === 'speaking';
  }

  /** No balcão, parada e livre (a Social a aceita como companhia só assim; Social.canJoin). */
  available(c: Character, now: number): boolean {
    const ch = this.ch;
    return !!ch && c === ch && !this.busy() && now >= this.quietUntil && this.atDesk(ch) && !ch.step && !ch.queue.length && !ch.gathering;
  }

  /** A fala dela numa roda (null = está falando de verdade: o balão não é coberto). */
  voice(c: Character, text: string): string | null {
    const ch = this.ch;
    if (!ch || c !== ch) return text;
    if (this.busy()) return null;
    return irisVoice(text, ch.rng);
  }

  /** Parada no tile do balcão (de pé, sem lugar). */
  atDesk(ch: Character): boolean {
    const tile = deskTile();
    return !!tile && !ch.atSpot && !ch.seated && ch.tx === tile.tx && ch.ty === tile.ty;
  }

  /** A fala curta de um passeio (às vezes), sem cobrir uma fala de verdade. */
  private chirp(what: IrisSolo | 'back'): void {
    const ch = this.ch;
    if (!ch || this.busy() || (ch.sayText && this.now < ch.sayUntil) || ch.rng() >= CHIRP_CHANCE) return;
    ch.sayText = pickLine(IRIS_LINES[what], ch.rng);
    ch.sayAt = this.now;
    ch.sayUntil = this.now + CHIRP_MS;
  }

  /** De volta ao balcão (levanta, se estiver sentada), virada para a frente. */
  private planReturn(ch: Character): void {
    const tile = deskTile();
    if (!tile) return;
    if (ch.atSpot || ch.seated) ch.queue.push({ t: 'exit' });
    ch.queue.push(
      { t: 'go', tx: tile.tx, ty: tile.ty, dir: 'down' },
      {
        t: 'do',
        fn: () => {
          this.nextOutingAt = this.now + idleSitMs(ch.rng, this.options().liveliness);
          this.solo = null;
          this.chirp('back');
        },
      },
    );
  }

  /** A cada frame: falas (uma de cada vez), "…" pensando, passeios e rodas, e a volta ao balcão. */
  update(dt: number, now: number): void {
    const ch = this.ch;
    if (!ch) return;
    this.now = now;
    ch.animT += dt * 1000;
    ch.updateLane(dt);
    if (ch.icon && now >= ch.iconUntil) ch.icon = null;
    ch.alpha = Math.min(1, Math.max(0, (now - this.spawnedAt) / FADE_IN_MS));
    // ela nunca fica "ociosa há muito tempo" (as rodas tratam os dorminhocos de outro jeito)
    ch.info.statusSince = now;
    // o prédio mudou (salas surgiram/sumiram): os caminhos em andamento são recalculados
    if (this.host.layoutVersion !== this.layoutSeen) {
      this.layoutSeen = this.host.layoutVersion;
      for (const s of ch.step ? [ch.step, ...ch.queue] : ch.queue) if (s.t === 'go') s.path = undefined;
    }
    this.trackRound(ch, now);

    if (this.current && now >= ch.sayUntil) this.current = null;
    if (!this.current && this.queue.length) {
      const line = this.queue.shift()!;
      this.current = line;
      ch.sayText = bubbleText(line.text);
      ch.sayAt = now;
      ch.sayUntil = now + sayDurationMs(line.text);
    }

    if (this.busy()) {
      this.quietUntil = now + RESUME_MS;
      // larga o passeio ou a roda; um passo que não pode parar no meio (sentar, levantar) termina antes
      if (ch.gathering || ch.queue.length || (ch.step && this.host.interruptible(ch.step))) {
        this.host.interrupt(ch);
        this.solo = null;
      }
      if (ch.step) this.host.runQueue(ch, dt, now);
      else this.speakPose(now);
      if (!this.current && this.info?.mood === 'thinking') {
        // renovado a cada frame enquanto pensa; some num instante quando o humor muda
        if (ch.sayText !== THINKING_TEXT || now >= ch.sayUntil) ch.sayAt = now;
        ch.sayText = THINKING_TEXT;
        ch.sayUntil = now + 600;
      }
      return;
    }

    if (this.host.runQueue(ch, dt, now)) return;
    // fila vazia: no balcão, espera o próximo passeio; fora dele, volta
    if (!this.atDesk(ch)) {
      this.planReturn(ch);
      return;
    }
    ch.dir = 'down';
    ch.setPose('stand');
    this.solo = null;
    if (now >= this.nextOutingAt && now >= this.quietUntil) {
      this.nextOutingAt = now + idleSitMs(ch.rng, this.options().liveliness);
      planIrisOuting(this.host, ch, now, ch.rng, (what) => this.chirp(what), (what) => (this.solo = what));
    }
  }

  /** Guarda a roda em que ela entrou (e quem mais está nela) entre as recentes. */
  private trackRound(ch: Character, now: number): void {
    const g = ch.gathering;
    if (!g || g.phase === 'ended') {
      this.round = null;
      return;
    }
    let entry = this.rounds.find((r) => r.id === g.id);
    if (g !== this.round || !entry) {
      this.round = g;
      this.solo = null;
      if (!entry) {
        entry = { id: g.id, kind: g.kind, program: g.program, with: [], at: now };
        this.rounds.unshift(entry);
        if (this.rounds.length > ROUNDS_KEPT) this.rounds.length = ROUNDS_KEPT;
      }
    }
    entry.program = g.program;
    for (const m of active(g)) {
      if (m.id === ch.id) continue;
      const name = this.host.person(m.id)?.info.name;
      if (name && !entry.with.includes(name)) entry.with.push(name);
    }
  }

  /** Onde ela está e as rodas recentes, para o painel (null = fora do ar). */
  social(): IrisSocialState | null {
    const ch = this.ch;
    if (!ch) return null;
    const rounds = this.rounds.map((r) => ({ ...r, with: [...r.with] }));
    const mood = this.info?.mood;
    const g = ch.gathering;
    let where: IrisWhere;
    if (this.current || mood === 'speaking') where = { kind: 'speaking' };
    else if (mood === 'thinking') where = { kind: 'thinking' };
    else if (g && g.phase !== 'ended') {
      const others = active(g)
        .filter((m) => m.id !== ch.id)
        .map((m) => this.host.person(m.id)?.info.name)
        .filter((n): n is string => !!n);
      where = { kind: 'round', round: g.kind, program: g.program, with: others, going: g.phase === 'gather' };
    } else if (this.solo) where = { kind: 'solo', what: this.solo };
    else if (this.atDesk(ch)) where = { kind: 'desk' };
    else where = { kind: 'returning' };
    return { where, rounds };
  }

  /** Falando onde estiver: sentada continua sentada; em pé, de frente para a câmera, gesticulando. */
  private speakPose(now: number): void {
    const ch = this.ch!;
    if (ch.seated) {
      ch.setPose('sit');
      return;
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

  /** A aba voltou de um tempo em segundo plano: sem passeio pela metade, de volta ao balcão. */
  fastForward(now: number): void {
    const ch = this.ch;
    const tile = deskTile();
    if (!ch || !tile) return;
    this.host.clearPlan(ch);
    ch.atSpot = null;
    ch.seated = false;
    ch.sortY = null;
    ch.placeAtTile(tile.tx, tile.ty);
    ch.dir = 'down';
    ch.setPose('stand');
    this.nextOutingAt = now + idleSitMs(ch.rng, this.options().liveliness);
  }
}
