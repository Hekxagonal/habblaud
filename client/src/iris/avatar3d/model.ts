// Fork (Iris): regras puras do Avatar 3D, o modal com o modelo 3D da Iris ao lado do perfil dela (iris/ui/profile.ts):
// quando ele abre e fecha junto com o painel, a escolha guardada, o que ela faz no modelo (o humor, a emoção tocada
// por emotionSeq, a fala sem áudio, o voo parado) e os textos. Sem DOM nem three: testado em model.test.ts.
// O 3D em si fica em stage.ts (carregado por import dinâmico) e o DOM do modal em panel.ts.
import type { IrisAvatarMeta, IrisEmotion, IrisInfo } from '../../../../shared/iris';
import { intlLocale, tr } from '../../../../shared/i18n';
import { EMOTION_SECONDS, type RigInput } from './vendor/rig';
import type { Locomotion } from './vendor/types';

// ---------------------------------------------------------------- aberto ou fechado

/** A escolha do usuário (aberto ou fechado ao lado do perfil), no localStorage como as outras prefs (ui/prefs.ts). */
export const AVATAR3D_PREF_KEY = 'habblaud:iris-avatar3d';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

/** Sem escolha guardada, o Avatar 3D abre junto com o perfil. */
export function loadAvatar3dPref(storage: StorageLike | null): boolean {
  try {
    const raw = storage?.getItem(AVATAR3D_PREF_KEY);
    return raw ? (JSON.parse(raw) as { open?: unknown }).open !== false : true;
  } catch {
    return true;
  }
}

export function saveAvatar3dPref(storage: StorageLike | null, open: boolean): void {
  try {
    storage?.setItem(AVATAR3D_PREF_KEY, JSON.stringify({ open }));
  } catch {
    // Armazenamento cheio ou bloqueado (aba anônima): a escolha vale só nesta sessão.
  }
}

/**
 * O modal segue o painel da Iris: abre com ele (se a escolha guardada for "aberto") e sempre fecha com ele. O X fecha
 * só o modal, e o botão do perfil reabre; os dois guardam a escolha. Na tela estreita (a gaveta vira folha de baixo)
 * ele não abre sozinho: só pelo botão, como sobreposição, e aí não mexe na escolha (que é a do lado a lado).
 */
export class Avatar3dToggle {
  private irisOpen = false;
  private shown = false;
  private pref: boolean;

  constructor(
    private readonly storage: StorageLike | null,
    private sheet = false,
  ) {
    this.pref = loadAvatar3dPref(storage);
  }

  get open(): boolean {
    return this.shown;
  }

  /** Aberto ao lado da gaveta (conta na área livre do escritório); na folha de baixo é sobreposição. */
  get docked(): boolean {
    return this.shown && !this.sheet;
  }

  get remembered(): boolean {
    return this.pref;
  }

  get isSheet(): boolean {
    return this.sheet;
  }

  /** O painel da Iris abriu ou fechou. Devolve se o modal mudou. */
  irisPanel(open: boolean): boolean {
    this.irisOpen = open;
    return this.set(open && this.pref && !this.sheet);
  }

  /** O botão do perfil: abre ou fecha (só com o painel da Iris aberto). */
  toggle(): boolean {
    if (!this.irisOpen) return false;
    return this.choose(!this.shown);
  }

  /** O X do modal: fecha só ele. */
  close(): boolean {
    return this.choose(false);
  }

  /** A tela passou a ser estreita (ou deixou de ser): volta ao que a escolha guardada manda. */
  setSheet(sheet: boolean): boolean {
    if (sheet === this.sheet) return false;
    this.sheet = sheet;
    return this.set(this.irisOpen && this.pref && !sheet);
  }

  private choose(open: boolean): boolean {
    if (!this.sheet && open !== this.pref) {
      this.pref = open;
      saveAvatar3dPref(this.storage, open);
    }
    return this.set(open && this.irisOpen);
  }

  private set(open: boolean): boolean {
    if (open === this.shown) return false;
    this.shown = open;
    return true;
  }
}

// ---------------------------------------------------------------- o que ela faz no modelo

/** O voo parado (como no celular) quando o modelo tem esse clipe; senão, em pé. */
export function pickLocomotion(clips: readonly string[]): Locomotion {
  return canFly(clips) ? 'idle_flying' : 'idle';
}

const hasClip = (clips: readonly string[], name: string): boolean => clips.some((c) => c.toLowerCase() === name);

/** O modelo sabe ficar no ar (tem o clipe de voo parado). */
export const canFly = (clips: readonly string[]): boolean => hasClip(clips, 'idle_flying');

/** Onde fica a escolha no ar / no chão do switch do rodapé. */
export const POSE_KEY = 'habblaud:iris-avatar3d-chao';
/** Quanto tempo a decolagem e o pouso tocam antes da pose parada (o mesmo do desktop, assistent-iris/src/main/mover.ts). */
export const POSE_SWITCH_MS = 1200;

/**
 * O switch "No ar / No chão" do Avatar 3D. Padrão: no ar (como no celular), lembrado no localStorage. Trocar toca a
 * transição do modelo (start_flying ou landing, quando ele tem o clipe) e depois a pose parada. Sem o clipe de voo,
 * ela fica sempre no chão.
 */
export class Avatar3dPose {
  private grounded: boolean;
  private switchedAt = -Infinity;

  constructor(private readonly store: Pick<Storage, 'getItem' | 'setItem'> | null) {
    let saved: string | null = null;
    try {
      saved = store?.getItem(POSE_KEY) ?? null;
    } catch {
      saved = null;
    }
    this.grounded = saved === '1';
  }

  /** No chão de fato (a escolha, ou o modelo que não voa). */
  isGrounded(clips: readonly string[]): boolean {
    return this.grounded || !canFly(clips);
  }

  /** Muda a pose; false quando já era essa. */
  set(grounded: boolean, now: number): boolean {
    if (grounded === this.grounded) return false;
    this.grounded = grounded;
    this.switchedAt = now;
    try {
      this.store?.setItem(POSE_KEY, grounded ? '1' : '0');
    } catch {
      // sem localStorage: vale só nesta página
    }
    return true;
  }

  /** O que o rig toca agora: a transição logo depois da troca, depois a pose parada. */
  locomotion(clips: readonly string[], now: number): Locomotion {
    if (!canFly(clips)) return 'idle';
    if (now - this.switchedAt < POSE_SWITCH_MS) {
      const move = this.grounded ? 'landing' : 'start_flying';
      if (hasClip(clips, move)) return move;
    }
    return this.grounded ? 'idle' : 'idle_flying';
  }
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

export function breezeOf(meta: Pick<IrisAvatarMeta, 'breeze'> | null | undefined): number {
  const b = meta?.breeze;
  return typeof b === 'number' && Number.isFinite(b) ? clamp01(b) : 0.5;
}

/**
 * A "voz" sem áudio: uma oscilação suave de 0 a 1, com sílabas, palavras e frases, para a boca e a cabeça se mexerem
 * como se ela falasse (no desktop, é o volume da voz que toca).
 */
export function fakeSpeech(t: number): number {
  const tau = Math.PI * 2;
  const syllable = 0.5 + 0.5 * Math.sin(t * tau * 4.2);
  const word = 0.6 + 0.4 * Math.sin(t * tau * 1.1 + 0.7);
  const phrase = 0.75 + 0.25 * Math.sin(t * tau * 0.23 + 1.3);
  return clamp01(0.08 + 0.72 * syllable * word * phrase);
}

/**
 * Liga o snapshot ao RigInput: o humor vira o modo; a emoção toca uma vez (emotionT de 0 até EMOTION_SECONDS) quando o
 * emotionSeq muda, como a janela do avatar no desktop (assistent-iris, src/renderer/avatar/main.ts). O primeiro
 * emotionSeq visto só marca onde está (abrir o modal não repete a última emoção).
 */
export class Avatar3dLife {
  private seq: number | null = null;
  private startedAt = -Infinity;
  private emotion: IrisEmotion = 'neutral';

  /** Olha o snapshot de agora (`elapsed` em segundos, o relógio da cena). Devolve se uma emoção começou. */
  see(info: IrisInfo | undefined, elapsed: number): boolean {
    if (!info) return false;
    const seq = typeof info.emotionSeq === 'number' ? info.emotionSeq : 0;
    const first = this.seq === null;
    const changed = seq !== this.seq;
    this.seq = seq;
    if (first || !changed || !info.online) return false;
    this.startedAt = elapsed;
    this.emotion = info.emotion;
    return true;
  }

  /** Segundos desde que a emoção começou; Infinity quando nenhuma está tocando. */
  emotionT(elapsed: number): number {
    const t = elapsed - this.startedAt;
    return t >= 0 && t < EMOTION_SECONDS ? t : Infinity;
  }

  input(info: IrisInfo | undefined, elapsed: number, opts: { look: { x: number; y: number }; breeze: number; locomotion: Locomotion }): RigInput {
    const online = !!info?.online;
    const mode = online ? info!.mood : 'idle';
    const emotionT = this.emotionT(elapsed);
    return {
      mode,
      look: opts.look,
      emotion: emotionT === Infinity ? 'neutral' : this.emotion,
      emotionT,
      speech: mode === 'speaking' ? fakeSpeech(elapsed) : undefined,
      breeze: opts.breeze,
      motion: { locomotion: opts.locomotion, heading: 0 },
    };
  }
}

// ---------------------------------------------------------------- câmera e olhar

/** A câmera gira em volta dela (só em Y, com limites) e a roda aproxima; zoom 1 = corpo inteiro. */
export interface Orbit {
  yaw: number;
  zoom: number;
}

export const ORBIT_YAW_MAX = 1.25;
export const ORBIT_ZOOM_MIN = 0.4;
export const ORBIT_ZOOM_MAX = 1.6;
export const ORBIT_REST: Orbit = { yaw: 0, zoom: 1 };

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** Arrastar a largura toda do canvas dá meia volta. */
export function orbitDrag(o: Orbit, dxPx: number, widthPx: number): Orbit {
  return { ...o, yaw: clamp(o.yaw - (dxPx / Math.max(1, widthPx)) * Math.PI, -ORBIT_YAW_MAX, ORBIT_YAW_MAX) };
}

/** Roda para cima aproxima; para baixo afasta. */
export function orbitZoom(o: Orbit, deltaY: number): Orbit {
  return { ...o, zoom: clamp(o.zoom * Math.exp(clamp(deltaY, -200, 200) * 0.0015), ORBIT_ZOOM_MIN, ORBIT_ZOOM_MAX) };
}

/** Para onde ela olha (-1..1, x à direita e y para baixo): o mouse em relação à cabeça dela na tela. */
export function lookAtPointer(px: number, py: number, head: { x: number; y: number }, size: { w: number; h: number }): { x: number; y: number } {
  return { x: clamp((px - head.x) / Math.max(1, size.w / 2), -1, 1), y: clamp((py - head.y) / Math.max(1, size.h / 2), -1, 1) };
}

// ---------------------------------------------------------------- problemas e textos

export type Avatar3dProblem = 'offline' | 'missing' | 'network' | 'webgl' | 'broken' | 'local';

export class Avatar3dError extends Error {
  constructor(
    readonly problem: Avatar3dProblem,
    detail = '',
  ) {
    super(detail || problem);
  }
}

/** O status de GET /api/iris/avatar* que não deu certo. */
export function problemFromStatus(status: number): Avatar3dProblem {
  if (status === 503) return 'offline';
  if (status === 404) return 'missing';
  if (status === 403) return 'local';
  return 'network';
}

export function problemText(p: Avatar3dProblem): string {
  switch (p) {
    case 'offline':
      return tr('A Iris está fora do ar. O modelo 3D aparece quando ela voltar.');
    case 'missing':
      return tr('A Iris está sem modelo 3D. Escolha um nos modelos dela, no computador.');
    case 'webgl':
      return tr('Este navegador não tem WebGL (ou ele está desligado), e o modelo 3D precisa dele.');
    case 'broken':
      return tr('Não consegui abrir o modelo 3D da Iris.');
    case 'local':
      return tr('O Avatar 3D só abre pelo próprio computador.');
    default:
      return tr('Não consegui baixar o modelo 3D da Iris. Confira a conexão com o escritório.');
  }
}

/** Dá para tentar de novo pelo botão (os outros problemas se resolvem sozinhos com o snapshot). */
export const problemRetry = (p: Avatar3dProblem): boolean => p === 'network' || p === 'broken';

/** Megabytes com uma casa, no formato do idioma ("6,9" em português). */
const mb = (bytes: number): string => (bytes / 1_000_000).toLocaleString(intlLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function progressText(got: number, total: number): string {
  if (total > 0) return tr('Baixando o modelo… {0}% ({1} de {2} MB)', [String(Math.min(100, Math.floor((got / total) * 100))), mb(got), mb(total)]);
  return tr('Baixando o modelo… {0} MB', [mb(got)]);
}

/** O estado dela em palavras (a linha embaixo do canvas). */
export function stateWord(info: IrisInfo | undefined): string {
  if (!info?.online) return tr('fora do ar');
  switch (info.mood) {
    case 'listening':
      return tr('ouvindo');
    case 'thinking':
      return tr('pensando…');
    case 'speaking':
      return tr('falando');
    default:
      // Parada: nada a dizer (a pose fica no switch "No ar / No chão" do rodapé).
      return '';
  }
}

/** "azure.vrm · pensando…": o arquivo do modelo e o que ela está fazendo (só o arquivo quando ela está parada). */
export function footText(name: string | undefined, info: IrisInfo | undefined): string {
  return [name, stateWord(info)].filter(Boolean).join(' · ');
}
