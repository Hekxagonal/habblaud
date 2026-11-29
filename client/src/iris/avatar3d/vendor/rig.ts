// Fork (Iris): copiado do repositório assistent-iris (src/renderer/avatar/rig.ts), sem mudar a lógica: o Avatar 3D é
// a mesma Iris do desktop. Ajustes: os tipos vêm de ./types.
// Para atualizar, copie de novo e refaça só esses ajustes.

import type { Object3D } from "three";
import type { AvatarEmotion, AvatarMode, AvatarMotion } from "./types";

export interface RigInput {
  mode: AvatarMode;
  /** Where to look, roughly -1..1 on each axis (x right, y down). */
  look: { x: number; y: number };
  emotion: AvatarEmotion;
  /** Seconds since the emotion started; Infinity when none is playing. */
  emotionT: number;
  /** Loudness of the voice being played, 0 to 1; undefined when it cannot be measured. */
  speech?: number;
  /** How hard the breeze blows on hair and clothes, 0 to 1. */
  breeze?: number;
  /** Standing, hovering, walking, flying, landing, and which way. */
  motion?: AvatarMotion;
}

/** How long a one-shot emotion plays. */
export const EMOTION_SECONDS = 1.8;

export interface Rig {
  kind: "placeholder" | "vrm" | "gltf";
  /** Everything that counts as "the model" for clicks. */
  root: Object3D;
  update(dt: number, t: number, input: RigInput): void;
}

/** Frame-rate independent smoothing factor. */
export const smooth = (dt: number, speed: number): number => 1 - Math.exp(-dt * speed);

/** 0 → 1 → 0 over the emotion's duration. */
export function pulse(emotionT: number): number {
  if (emotionT >= EMOTION_SECONDS) return 0;
  return Math.sin((emotionT / EMOTION_SECONDS) * Math.PI);
}
