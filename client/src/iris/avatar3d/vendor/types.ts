// Fork (Iris): os tipos de assistent-iris (src/shared/types.ts) de que o código copiado em vendor/ precisa, iguais aos
// de lá. Os valores casam com IrisMood e IrisEmotion (shared/iris.ts), que vêm da mesma Iris.

export type AvatarMode = "idle" | "listening" | "thinking" | "speaking";
export type AvatarEmotion = "neutral" | "joy" | "surprise" | "worry" | "wave";

export type Locomotion = "idle" | "idle_flying" | "start_flying" | "flying_vertical" | "flying_horizontal" | "landing";

export interface AvatarMotion {
  locomotion: Locomotion;
  /** Which way she is travelling: -1 left, 1 right, 0 neither (up, down or still). */
  heading: number;
  /** For a flight: how long the trip takes, in seconds. Its clip is played once, stretched over it. */
  duration?: number;
}
