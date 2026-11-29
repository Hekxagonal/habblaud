// Fork (Iris): a cena "pergunta à Iris". Quando um agente do escritório pergunta algo à Iris (mcp__iris__iris_ask, visto
// ao vivo pelo servidor e entregue em `IrisInfo.asks`; server/iris/asks.ts), ele se levanta e vai até ela, onde ela
// estiver (balcão, copa, lounge, banheiros, hall), os dois conversam e ele volta para o lugar dele.
//
// Como funciona, com os mecanismos do `Sim` (os mesmos dos passeios dos ociosos):
// - A Iris para o que está fazendo e espera onde está (o palco a segura enquanto há cena: iris/stage.ts).
// - O agente recebe uma fila de passos: levantar, andar até um tile livre ao lado dela (no balcão, o da frente do
//   balcão), virar para ela e um passo 'until' que dura a conversa. Quando a fila acaba, o planejador do `Sim` o leva
//   de volta à mesa e ele retoma o que o status manda.
// - Ao chegar, o balão da pergunta (curto, como as falas das rodas) por 4–6 s; enquanto a resposta não chega, a Iris
//   mostra "…"; depois ela mostra a resposta (5–10 s, pelo tamanho) ou, recusada/falha, o motivo com 🙅. A resposta
//   costuma chegar antes de ele terminar de andar: fica guardada na pergunta até a hora.
// - Uma fala de verdade da Iris (IrisLine) tem prioridade: a cena espera e mostra a resposta depois.
// - Uma pergunta de cada vez: os outros agentes que perguntaram esperam na mesa e vão em seguida (fila), desistindo
//   depois de QUEUE_WAIT_MS. Uma segunda pergunta de quem já está na cena só troca os textos.
// - Cancela (cada um volta ao normal, sem reserva sobrando): o agente passa a 'waiting', sai do escritório, entrega
//   (subagente) ou perde a fila por outro motivo do `Sim`; a Iris sai do ar; ou passou SCENE_MAX_MS.
// - Nunca na Visita nem no timelapse (os dois não têm Iris no snapshot), nem para agentes do modo demonstração.
// O status real do agente no snapshot não muda: longe da mesa, ele só não aparece digitando nela.
import type { IrisAsk, IrisInfo } from '../../../shared/iris';
import { tr } from '../../../shared/i18n';
import { isDemoId } from '../../../shared/timeline';
import { FOOT_DX, FOOT_DY, TILE } from '../world/constants';
import { BLOCKED, SEAT } from '../world/path/grid';
import type { Mode } from '../world/sim/behavior';
import { facing, type Character } from '../world/sim/character';
import type { Step } from '../world/sim/steps';
import { bubbleText } from './model';

/** Teto da cena inteira (da decisão de ir até o fim da resposta). */
export const SCENE_MAX_MS = 45_000;
/** Quem espera a vez na fila desiste depois disto. */
export const QUEUE_WAIT_MS = 60_000;
/** O balão da pergunta: 4–6 s, pelo tamanho. */
export const QUESTION_MIN_MS = 4_000;
export const QUESTION_MAX_MS = 6_000;
/** O balão da resposta: 5–10 s, pelo tamanho. */
export const REPLY_MIN_MS = 5_000;
export const REPLY_MAX_MS = 10_000;
/** A pergunta no balão (o desenho ainda corta na largura do balão). */
const QUESTION_BUBBLE_MAX = 90;
/** Emoji da recusa (e da falha). */
export const REFUSAL_ICON = '🙅';
/** O "…" da Iris esperando a resposta (renovado a cada frame, como o de quem pensa). */
export const WAITING_TEXT = '…';
const WAITING_RENEW_MS = 600;

const clamp = (v: number, a: number, b: number): number => Math.round(Math.min(b, Math.max(a, v)));

export function questionMs(text: string): number {
  return clamp(3_000 + text.trim().length * 40, QUESTION_MIN_MS, QUESTION_MAX_MS);
}

export function replyMs(text: string): number {
  return clamp(2_500 + text.trim().length * 65, REPLY_MIN_MS, REPLY_MAX_MS);
}

/** O que a Iris diz no fim: a resposta; recusada, o motivo com 🙅; a chamada falhou, um "não deu" com 🙅. */
export function replyText(ask: IrisAsk): string {
  if (ask.outcome === 'answered' && ask.reply) return ask.reply;
  if (ask.outcome === 'refused') return `${REFUSAL_ICON} ${ask.reply ?? tr('Não posso responder isso agora.')}`;
  return `${REFUSAL_ICON} ${tr('Não consegui responder agora.')}`;
}

/** Os modos em que o agente pode ir até a Iris (precisando do usuário, indo embora ou entregando, não). */
export const sceneMode = (m: Mode): boolean => m === 'work' || m === 'idle' || m === 'shell';

/** O que a cena usa do `Sim` (o próprio `Sim` serve). */
export interface SceneHost {
  readonly chars: ReadonlyMap<string, Character>;
  readonly building: { readonly grid: { readonly w: number; get(x: number, y: number): number } };
  busyTiles(a: string, b?: string): Set<number>;
  interrupt(ch: Character): void;
  interruptible(s: Step): boolean;
  clearPlan(ch: Character): void;
}

/** Em que pé está a conversa (depois de ele chegar). */
type Talk = 'question' | 'waiting' | 'reply';

export interface AskScene {
  ask: IrisAsk;
  agentId: string;
  /** 'pending' = esperando o agente poder largar o passo (sentar, sair do elevador); 'going' = a caminho. */
  phase: 'pending' | 'going' | 'talking';
  startedAt: number;
  /** Os passos do agente (para saber se a fila ainda é da cena). */
  steps: Step[];
  /** O passo da conversa (a pose muda: falando a pergunta, depois ouvindo). */
  talk: Extract<Step, { t: 'until' }> | null;
  /** null = a pergunta ainda não apareceu no balão (chegou agora, ou veio uma pergunta nova). */
  stage: Talk | null;
  /** Fim do balão da pergunta e da resposta. */
  until: number;
  /** Acabou: o passo da conversa termina e o agente volta. */
  done: boolean;
}

export class IrisAskScenes {
  scene: AskScene | null = null;
  private queue: Array<{ ask: IrisAsk; seenAt: number }> = [];
  private seen = new Set<string>();
  private primed = false;

  constructor(private readonly host: SceneHost) {}

  /** Há cena (a Iris fica parada esperando o agente). */
  get active(): boolean {
    return !!this.scene;
  }

  /** O agente da cena (o painel diz "Conversando com ..."), ou null. */
  agent(): Character | null {
    return this.scene ? (this.host.chars.get(this.scene.agentId) ?? null) : null;
  }

  /** Quantos esperam a vez (testes e depuração). */
  get waiting(): number {
    return this.queue.length;
  }

  /**
   * Novo snapshot. A primeira vez (a página acabou de abrir) só marca como vistas as perguntas que já estavam lá: quem
   * abre o escritório não vê a cena de antes. Sem a Iris no ar, cancela tudo.
   */
  sync(iris: IrisInfo | undefined, now: number): void {
    if (!iris?.online) {
      this.cancel();
      this.queue = [];
      return;
    }
    const asks = iris.asks ?? [];
    if (!this.primed) {
      this.primed = true;
      this.seen = new Set(asks.map((a) => a.id));
      return;
    }
    for (const a of asks) {
      if (this.scene?.ask.id === a.id) {
        this.scene.ask = a; // a resposta chegou
        continue;
      }
      const q = this.queue.find((x) => x.ask.id === a.id);
      if (q) {
        q.ask = a;
        continue;
      }
      if (this.seen.has(a.id)) continue;
      this.seen.add(a.id);
      this.add(a, now);
    }
    // o servidor guarda poucas (e por pouco tempo): uma que saiu da lista não volta
    const listed = new Set(asks.map((a) => a.id));
    for (const id of this.seen) if (!listed.has(id)) this.seen.delete(id);
  }

  private add(a: IrisAsk, now: number): void {
    if (isDemoId(a.agentId)) return;
    const sc = this.scene;
    if (sc && sc.agentId === a.agentId) {
      // segunda pergunta de quem já está na cena: só troca os textos (e a conversa recomeça pela pergunta)
      sc.ask = a;
      if (sc.phase === 'talking') sc.stage = null;
      return;
    }
    const q = this.queue.find((x) => x.ask.agentId === a.agentId);
    if (q) q.ask = a;
    else this.queue.push({ ask: a, seenAt: now });
  }

  /**
   * A cada frame, depois das falas da Iris. `free` = ela não está dizendo uma fala de verdade (o balão é da cena);
   * `atDesk` = ela está no balcão (o agente para na frente dele). Mexe no balão e na pose da Iris só quando `free`.
   */
  update(now: number, iris: Character, o: { free: boolean; atDesk: boolean }): void {
    const sc = this.scene;
    if (!sc) return;
    const ch = this.host.chars.get(sc.agentId);
    if (!ch || ch.gone || ch.leaving || !sceneMode(ch.mode) || now - sc.startedAt > SCENE_MAX_MS) return this.cancel();
    if (sc.phase === 'pending') {
      // um passo que não pode parar no meio (sentar, sair do elevador, a cabine) termina antes
      if (ch.replan || (ch.step && !this.host.interruptible(ch.step))) return;
      this.start(sc, ch, iris, o.atDesk);
      return;
    }
    // a fila do agente não é mais da cena (mudou de sala, o prédio mudou...): cada um volta ao normal
    if (!this.owns(sc, ch)) {
      this.scene = null;
      return;
    }
    if (sc.phase === 'going') {
      if (ch.step !== sc.talk) return;
      sc.phase = 'talking';
    }
    this.converse(sc, ch, iris, now, o.free);
  }

  /** A conversa: os dois virados um para o outro, a pergunta, o "…" e a resposta. */
  private converse(sc: AskScene, ch: Character, iris: Character, now: number, free: boolean): void {
    ch.dir = facing(ch.x, ch.y, iris.x, iris.y);
    const irisStill = free && !iris.step && !iris.queue.length && !iris.seated;
    if (irisStill) iris.dir = facing(iris.x, iris.y, ch.x, ch.y);
    if (sc.stage === null) {
      const text = sc.ask.question || tr('Uma pergunta rápida…');
      ch.sayText = bubbleText(text, QUESTION_BUBBLE_MAX);
      ch.sayAt = now;
      ch.sayUntil = now + questionMs(text);
      sc.until = ch.sayUntil;
      sc.stage = 'question';
      if (sc.talk) sc.talk.pose = 'talk';
      return;
    }
    if (sc.stage === 'question') {
      if (now < sc.until) return;
      sc.stage = 'waiting';
      if (sc.talk) sc.talk.pose = 'stand';
    }
    if (sc.stage === 'reply') {
      // uma fala de verdade dela cobriu a resposta: volta a esperar e mostra de novo depois
      if (!free) sc.stage = 'waiting';
      else {
        if (irisStill) iris.setPose('talk');
        if (now >= sc.until) this.finish(sc, iris);
        return;
      }
    }
    // esperando a resposta
    if (!free) return;
    if (!sc.ask.outcome) {
      if (iris.sayText !== WAITING_TEXT || now >= iris.sayUntil) iris.sayAt = now;
      iris.sayText = WAITING_TEXT;
      iris.sayUntil = now + WAITING_RENEW_MS;
      if (irisStill) iris.setPose('stand');
      return;
    }
    const text = replyText(sc.ask);
    iris.sayText = bubbleText(text);
    iris.sayAt = now;
    iris.sayUntil = now + replyMs(text);
    sc.until = iris.sayUntil;
    sc.stage = 'reply';
    if (irisStill) iris.setPose('talk');
  }

  private finish(sc: AskScene, iris: Character): void {
    sc.done = true;
    this.scene = null;
    if (!iris.seated && !iris.step) iris.setPose('stand');
  }

  /** Sem cena: começa a próxima da fila (pulando quem cansou de esperar ou não pode ir agora). */
  next(now: number): void {
    if (this.scene) return;
    while (this.queue.length) {
      const { ask, seenAt } = this.queue.shift()!;
      if (now - seenAt > QUEUE_WAIT_MS) continue;
      const ch = this.host.chars.get(ask.agentId);
      if (!ch || ch.gone || ch.leaving || !sceneMode(ch.mode)) continue;
      this.scene = { ask, agentId: ask.agentId, phase: 'pending', startedAt: now, steps: [], talk: null, stage: null, until: 0, done: false };
      return;
    }
  }

  /** Levanta e vai: sai da roda e solta os lugares do passeio (clearPlan), anda até ela e conversa. */
  private start(sc: AskScene, ch: Character, iris: Character, atDesk: boolean): void {
    this.host.clearPlan(ch);
    const t = this.besideIris(iris, ch, atDesk);
    const steps: Step[] = [];
    if (ch.atSpot) steps.push({ t: 'exit' });
    const talk: Extract<Step, { t: 'until' }> = { t: 'until', cond: () => sc.done, minMs: 0, maxMs: SCENE_MAX_MS, pose: 'stand' };
    steps.push(
      { t: 'go', tx: t.x, ty: t.y },
      { t: 'do', fn: () => (ch.dir = facing(ch.x, ch.y, iris.x, iris.y)) },
      talk,
    );
    ch.queue.push(...steps);
    sc.steps = steps;
    sc.talk = talk;
    sc.phase = 'going';
  }

  /** A fila do agente ainda tem passos da cena. */
  private owns(sc: AskScene, ch: Character): boolean {
    return (!!ch.step && sc.steps.includes(ch.step)) || ch.queue.some((s) => sc.steps.includes(s));
  }

  /**
   * Tile livre ao lado da Iris, o mais perto de quem vem (sem assento nem tile de outra pessoa). No balcão da recepção,
   * o da frente do balcão vale mais: o agente fala com ela por cima do balcão, não entra atrás dele.
   */
  besideIris(iris: Character, from: Character, atDesk: boolean): { x: number; y: number } {
    const grid = this.host.building.grid;
    const busy = this.host.busyTiles(from.id);
    const cands: Array<[number, number, number]> = [
      [-1, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [-1, 1, 3],
      [1, 1, 3],
      [-1, -1, 3],
      [1, -1, 3],
    ];
    if (atDesk) cands.push([0, 2, -30]);
    let best: { x: number; y: number } | null = null;
    let bestD = Infinity;
    for (const [dx, dy, k] of cands) {
      const x = iris.tx + dx;
      const y = iris.ty + dy;
      const cell = grid.get(x, y);
      if (cell === BLOCKED) continue;
      const d = Math.abs(x - from.tx) + Math.abs(y - from.ty) + k + (cell === SEAT ? 20 : 0) + (busy.has(y * grid.w + x) ? 40 : 0);
      if (d < bestD) {
        bestD = d;
        best = { x, y };
      }
    }
    return best ?? { x: iris.tx, y: iris.ty + 1 };
  }

  /**
   * O `Sim` ia replanejar o agente porque o modo mudou (refreshMode). true = a cena segue (o plano fica); false = o
   * `Sim` interrompe como sempre (e a cena, se era dele, foi cancelada: precisa do usuário, vai embora ou entrega).
   */
  keepsPlan(ch: Character, mode: Mode): boolean {
    const sc = this.scene;
    if (!sc || sc.agentId !== ch.id || sc.phase === 'pending') return false;
    if (sceneMode(mode)) return true;
    this.scene = null;
    return false;
  }

  /** Cancela a cena em curso: o agente larga os passos dela (o planejador o leva de volta) e a Iris fica livre. */
  cancel(): void {
    const sc = this.scene;
    this.scene = null;
    if (!sc) return;
    const ch = this.host.chars.get(sc.agentId);
    if (ch && !ch.gone && this.owns(sc, ch)) this.host.interrupt(ch);
  }

  /** A posição fina do tile (os pés), para a Iris terminar de chegar a ele quando para no meio do caminho. */
  static tileFoot(tx: number, ty: number): { x: number; y: number } {
    return { x: tx * TILE + FOOT_DX, y: ty * TILE + FOOT_DY };
  }
}
