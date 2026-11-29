// Fork (Iris): copiado do repositório assistent-iris (src/renderer/avatar/model.ts), sem mudar a lógica: o Avatar 3D é
// a mesma Iris do desktop. Ajustes: os tipos vêm de ./types, e o aviso de clipe ilegível vai ao console (no desktop,
// window.iris.log).
// Para atualizar, copie de novo e refaça só esses ajustes.

// Loads a character file (GLB or VRM) and drives it with the same states as
// the placeholder. Two kinds of model are handled:
//
//   - A rigged model with an animation clip in the file (what Meshy exports,
//     as GLB or converted to VRM). It has no face rig: speech and mood show in
//     the head and body, and the clip is played as the "wave" emotion. When
//     the file is a VRM, its spring bones give the hair and clothes physics.
//   - A standard VRM with facial expressions and no clip: blinking, mouth and
//     mood through the VRM expressions.

import { VRMLoaderPlugin, VRMUtils, type VRM } from "@pixiv/three-vrm";
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { createThinkingDots } from "./dots";
import type { Locomotion } from "./types";
import { pulse, smooth, type Rig, type RigInput } from "./rig";

/** The placeholder's height, so one camera fits every rig. */
const TARGET_HEIGHT = 1.78;

/** Bones a spring moves must not also be moved by the clip. */
const SPRING_BONE = /^(roupa|cabelo)_/i;

/** Puts the model at the placeholder's height, feet on the floor, centered. */
function normalize(model: THREE.Object3D): void {
  const box = new THREE.Box3().setFromObject(model);
  const scale = TARGET_HEIGHT / Math.max(0.01, box.max.y - box.min.y);
  model.scale.setScalar(scale);
  model.position.set(-((box.min.x + box.max.x) / 2) * scale, -box.min.y * scale, 0);
  model.traverse((object) => {
    // Skinned meshes are culled by their bind-pose bounds, which animation leaves behind.
    object.frustumCulled = false;
  });
}

export async function loadModel(data: Uint8Array, format: "vrm" | "glb", extra: { name: string; data: Uint8Array }[] = []): Promise<Rig> {
  const loader = new GLTFLoader();
  if (format === "vrm") loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.parseAsync(toBuffer(data), "");
  const vrm = (gltf.userData.vrm as VRM | undefined) ?? null;
  if (format === "vrm" && !vrm) throw new Error("O arquivo não é um modelo VRM válido.");

  // Clips come from the model file and from separate files named after the clip.
  const clips = new Map<string, THREE.AnimationClip>();
  for (const clip of gltf.animations) clips.set(clip.name.toLowerCase(), clip);
  for (const file of extra) {
    try {
      const clip = (await new GLTFLoader().parseAsync(toBuffer(file.data), "")).animations[0];
      if (clip) clips.set(file.name.toLowerCase(), clip);
    } catch (error) {
      console.warn(`[iris-3d] Animação "${file.name}" ilegível: ${String(error)}`);
    }
  }

  // Clips mean a Meshy-style model; without any, a VRM is driven by its expressions.
  return clips.size > 0 || !vrm ? clipRig(gltf, vrm, clips) : expressionRig(vrm);
}

const toBuffer = (data: Uint8Array) => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;

// ── Model with clips (and, in a VRM, spring bones) ────────────────────────

const LOCOMOTIONS: Locomotion[] = ["idle", "idle_flying", "start_flying", "flying_vertical", "flying_horizontal", "landing"];
const AIRBORNE = new Set<Locomotion>(["idle_flying", "flying_vertical", "flying_horizontal"]);
/** While one of these plays she turns to face the way she is going. */
const TURNS = new Set<Locomotion>(["flying_horizontal"]);
/** What stands in for a clip that the model does not have (yet). */
const STAND_IN: Record<Locomotion, Locomotion[]> = {
  idle: [],
  idle_flying: ["idle"],
  start_flying: ["idle_flying"],
  flying_vertical: ["idle_flying", "idle"],
  flying_horizontal: ["idle_flying", "idle"],
  landing: ["idle"],
};
/** Changes from one resting pose to the other: played once, not looped. */
const ONE_SHOT = new Set<Locomotion>(["start_flying", "landing"]);
/**
 * The flights: from the hover pose into the flying one, held, and back at the
 * end. Played once per trip, stretched to last exactly as long as the trip.
 */
const TRIP = new Set<Locomotion>(["flying_horizontal", "flying_vertical"]);
const FADE = 0.35;

function clipRig(gltf: GLTF, vrm: VRM | null, clips: Map<string, THREE.AnimationClip>): Rig {
  const model = gltf.scene;
  if (vrm) {
    VRMUtils.rotateVRM0(vrm);
    // The clips animate the real bones; the VRM's own "normalized" skeleton must not overwrite them.
    if (vrm.humanoid) vrm.humanoid.autoUpdateHumanBones = false;
  }
  normalize(model);

  const root = new THREE.Group();
  const body = new THREE.Group();
  body.add(model);
  root.add(body);
  const dots = createThinkingDots();
  root.add(dots.group);

  // "mixamorig:Head" arrives as "mixamorigHead" (the loader strips the colon).
  const bones = new Map<string, THREE.Object3D>();
  model.traverse((object) => {
    if ((object as THREE.Bone).isBone) bones.set(object.name.replace(/^mixamorig:?/i, "").toLowerCase(), object);
  });
  const head = vrm?.humanoid?.getRawBoneNode("head") ?? bones.get("head");
  const neck = vrm?.humanoid?.getRawBoneNode("neck") ?? bones.get("neck");
  const spine = vrm?.humanoid?.getRawBoneNode("chest") ?? bones.get("spine1") ?? bones.get("spine");
  const hips = vrm?.humanoid?.getRawBoneNode("hips") ?? bones.get("hips");

  /**
   * A clip made ready for this rig: the spring bones are left to the springs,
   * and the hips stay where they are sideways and in depth. Travel across the
   * screen is the app's job (it moves the window), so clips play in place.
   */
  const prepare = (clip: THREE.AnimationClip, name: string): THREE.AnimationClip => {
    const ready = clip.clone();
    ready.name = name;
    ready.tracks = ready.tracks.filter((track) => !SPRING_BONE.test(track.name));
    for (const track of ready.tracks) {
      if (!hips || track.name !== `${hips.name}.position`) continue;
      const values = track.values;
      for (let i = 0; i < values.length; i += 3) {
        values[i] = values[0];
        values[i + 2] = values[2];
      }
    }
    return ready;
  };

  const mixer = new THREE.AnimationMixer(model);

  // The shipped wave serves twice: its first frame, held, is the resting pose
  // (arms down, instead of the bind pose with arms out), and the whole clip is
  // the "wave" emotion.
  const waveSource = [...clips].find(([name]) => /wave/.test(name))?.[1] ?? null;
  const rest = waveSource ? mixer.clipAction(prepare(waveSource, "rest")) : null;
  const waveEmote = waveSource ? mixer.clipAction(prepare(waveSource, "emote_wave")) : null;
  if (waveEmote) {
    waveEmote.setLoop(THREE.LoopOnce, 1);
    waveEmote.clampWhenFinished = true;
  }

  // One action per locomotion the model has a clip for.
  const actions = new Map<Locomotion, THREE.AnimationAction>();
  for (const name of LOCOMOTIONS) {
    const clip = clips.get(name);
    if (!clip) continue;
    const action = mixer.clipAction(prepare(clip, name));
    // The changes of pose and the flights play once and hold their last frame.
    if (ONE_SHOT.has(name) || TRIP.has(name)) {
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
    }
    actions.set(name, action);
  }
  const hasClip = (name: Locomotion) => actions.has(name);
  /** The action for a locomotion: its own clip, a stand-in, or the held resting pose. */
  const actionFor = (name: Locomotion): THREE.AnimationAction | null =>
    actions.get(name) ?? STAND_IN[name].map((other) => actions.get(other)).find((a) => a) ?? rest;

  const start = (action: THREE.AnimationAction, fade: number) => {
    action.reset();
    // The resting pose is a clip that never advances.
    action.paused = action === rest;
    if (fade > 0) action.fadeIn(fade);
    action.play();
  };

  let locomotion: Locomotion = "idle";
  let base = actionFor("idle");
  if (base) start(base, 0);
  let emoting = false;
  mixer.addEventListener("finished", (event) => {
    if (event.action !== waveEmote) return;
    // The wave is over: back to whatever she was doing.
    emoting = false;
    waveEmote.fadeOut(FADE);
    if (base) start(base, FADE);
  });

  const v = { yaw: 0, pitch: 0, roll: 0, hop: 0, lean: 0, dots: 0, turn: 0, bank: 0, lift: 0 };
  const euler = new THREE.Euler();
  const quat = new THREE.Quaternion();
  let lastEmotionT = Infinity;
  let settled = false;

  // A light breeze. Each spring joint is pulled by "gravity"; the wind is added
  // to that pull as a sideways push that swells and fades, a little out of step
  // from one strand to the next so they don't all swing together.
  const windy = [...(vrm?.springBoneManager?.joints ?? [])].map((joint, i) => ({
    settings: joint.settings,
    pull: joint.settings.gravityDir.clone().multiplyScalar(joint.settings.gravityPower),
    phase: i * 0.61,
  }));
  const push = new THREE.Vector3();

  /** `drift` is the air she moves through: hair and clothes trail behind her. */
  function blow(t: number, strength: number, drift: number): void {
    // Gusts: the wind is never steady, and now and then nearly dies down.
    const gust = 0.55 + 0.45 * Math.sin(t * 0.31) * Math.sin(t * 0.13 + 1.7);
    for (const joint of windy) {
      const sway = Math.sin(t * 0.9 + joint.phase) + 0.5 * Math.sin(t * 2.3 + joint.phase * 1.7);
      push.set(sway * gust, 0, 0.35 * Math.sin(t * 0.7 + joint.phase * 0.5) * gust).multiplyScalar(0.11 * strength);
      push.x += drift;
      push.add(joint.pull);
      joint.settings.gravityPower = push.length();
      if (joint.settings.gravityPower > 1e-6) joint.settings.gravityDir.copy(push).normalize();
    }
  }

  // The mixer only writes a bone when its animated value changes, so with a
  // held pose the procedural turn would pile up frame after frame. Each bone's
  // animated rotation is kept here and put back before the next update.
  const overlaid = [neck, head, spine].filter((bone): bone is THREE.Object3D => !!bone);
  const animated = new Map(overlaid.map((bone) => [bone, bone.quaternion.clone()]));

  const turn = (bone: THREE.Object3D | null | undefined, x: number, y: number, z: number) => {
    if (!bone) return;
    bone.quaternion.multiply(quat.setFromEuler(euler.set(x, y, z)));
  };

  function update(dt: number, t: number, input: RigInput): void {
    const k = smooth(dt, 9);
    const p = pulse(input.emotionT);
    const emo = p > 0 ? input.emotion : "neutral";
    const motion = input.motion ?? { locomotion: "idle" as Locomotion, heading: 0 };
    const travelling = motion.locomotion !== "idle" && motion.locomotion !== "idle_flying";
    const airborne = AIRBORNE.has(motion.locomotion);

    // A different thing to do with her body: cross-fade to its clip.
    if (motion.locomotion !== locomotion) {
      locomotion = motion.locomotion;
      const next = actionFor(locomotion);
      if (next && next !== base) {
        base?.fadeOut(FADE);
        base = next;
        if (!emoting) start(next, FADE);
        next.timeScale = TRIP.has(locomotion) && hasClip(locomotion) && motion.duration ? next.getClip().duration / motion.duration : 1;
      } else if (next && ONE_SHOT.has(locomotion) && hasClip(locomotion)) {
        start(next, 0);
      }
    }

    // A wave just started: it takes over, then hands back.
    if (input.emotionT < lastEmotionT && input.emotion === "wave" && waveEmote && !travelling) {
      emoting = true;
      base?.fadeOut(0.2);
      start(waveEmote, 0.2);
    }
    lastEmotionT = input.emotionT;

    // While she travels she looks where she is going, not at the pointer.
    let yaw = travelling ? 0 : THREE.MathUtils.clamp(input.look.x, -1, 1) * 0.45;
    let pitch = travelling ? 0 : THREE.MathUtils.clamp(input.look.y, -1, 1) * 0.3;
    let roll = Math.sin(t * 0.7) * 0.025;
    let hop = 0;
    let lean = 0;
    let dotsT = 0;

    if (input.mode === "listening") {
      roll = 0.14;
    } else if (input.mode === "thinking") {
      yaw = 0.28;
      pitch = -0.2;
      roll = 0.08;
      dotsT = 1;
    } else if (input.mode === "speaking") {
      // No mouth to move: the nod carries the speech. With real audio it
      // follows its loudness; without it, a steady rhythm.
      pitch += input.speech === undefined ? Math.sin(t * 9) * Math.sin(t * 2.3 + 1) * 0.07 : (input.speech - 0.25) * 0.22;
      roll = Math.sin(t * 2.2) * 0.06;
      hop = Math.abs(Math.sin(t * 4.5)) * 0.008;
    }

    if (emo === "joy") {
      hop = Math.abs(Math.sin(input.emotionT * 9)) * 0.1 * p;
      pitch -= 0.15 * p;
    } else if (emo === "surprise") {
      hop = 0.06 * p;
      lean = -0.1 * p;
      pitch -= 0.15 * p;
    } else if (emo === "worry") {
      pitch += 0.3 * p;
      roll += 0.1 * p;
      lean = 0.06 * p;
    }

    // Until the model has a clip for something, a little of it is acted out here:
    // a hover when she is in the air, a lean into a turn.
    let lift = 0;
    let bank = 0;
    if (!hasClip(motion.locomotion)) {
      if (airborne) {
        lift = 0.03 + Math.sin(t * 2.1) * 0.022;
        bank = -motion.heading * 0.14;
        lean += motion.locomotion === "flying_horizontal" ? 0.1 : 0;
      }
    }

    v.yaw += (yaw - v.yaw) * k;
    v.pitch += (pitch - v.pitch) * k;
    v.roll += (roll - v.roll) * k;
    v.hop += (hop - v.hop) * smooth(dt, 18);
    v.lean += (lean - v.lean) * k;
    v.dots += (dotsT - v.dots) * k;
    v.lift += (lift - v.lift) * smooth(dt, 6);
    v.bank += (bank - v.bank) * smooth(dt, 6);
    // Facing the way she goes: most of a quarter turn, so her face still shows.
    v.turn += ((TURNS.has(motion.locomotion) ? motion.heading * 1.15 : 0) - v.turn) * smooth(dt, 5);

    // The mixer rewrites the animated bones; the procedural motion is added on top.
    for (const bone of overlaid) bone.quaternion.copy(animated.get(bone)!);
    mixer.update(dt);
    for (const bone of overlaid) animated.get(bone)!.copy(bone.quaternion);
    turn(neck, v.pitch * 0.4, v.yaw * 0.4, v.roll * 0.4);
    turn(head, v.pitch * 0.6, v.yaw * 0.6, v.roll * 0.6);
    turn(spine, Math.sin(t * 1.6) * 0.012 + v.lean, v.yaw * 0.12, 0);

    body.position.y = v.hop + v.lift;
    body.rotation.set(0, v.turn, Math.sin(t * 0.55) * 0.012 + v.bank);
    dots.update(t, v.dots);

    if (vrm) {
      // Hair and clothes: the springs react to how the head and hips just moved.
      if (!settled) {
        // They were set up in the bind pose; start them from the resting one.
        model.updateMatrixWorld(true);
        vrm.springBoneManager?.setInitState();
        vrm.springBoneManager?.reset();
        settled = true;
      }
      // Moving through the air is a wind of its own, from ahead.
      blow(t, (input.breeze ?? 0) * (airborne ? 1.4 : 1), travelling ? -motion.heading * 0.12 : 0);
      vrm.update(dt);
    }
  }

  return { kind: vrm ? "vrm" : "gltf", root, update };
}

// ── Standard VRM with facial expressions ──────────────────────────────────

function expressionRig(vrm: VRM): Rig {
  VRMUtils.rotateVRM0(vrm); // VRM 0.x models face away from the camera
  const root = new THREE.Group();
  root.add(vrm.scene);
  normalize(vrm.scene);

  const bone = (name: Parameters<NonNullable<VRM["humanoid"]>["getNormalizedBoneNode"]>[0]) =>
    vrm.humanoid?.getNormalizedBoneNode(name) ?? null;
  const head = bone("head");
  const neck = bone("neck");
  const chest = bone("chest") ?? bone("spine");
  const armL = bone("leftUpperArm");
  const armR = bone("rightUpperArm");
  const foreR = bone("rightLowerArm");
  const expr = vrm.expressionManager;

  const v = { yaw: 0, pitch: 0, roll: 0, mouth: 0, lift: 0, joy: 0, surprise: 0, sad: 0 };
  let nextBlink = 2;
  let blinkT = -1;

  function update(dt: number, t: number, input: RigInput): void {
    const k = smooth(dt, 9);
    const p = pulse(input.emotionT);
    const emo = p > 0 ? input.emotion : "neutral";

    let yaw = THREE.MathUtils.clamp(input.look.x, -1, 1) * 0.5;
    let pitch = THREE.MathUtils.clamp(input.look.y, -1, 1) * 0.3;
    let roll = Math.sin(t * 0.7) * 0.03;
    let mouth = 0;

    if (input.mode === "listening") roll = 0.14;
    else if (input.mode === "thinking") {
      yaw = 0.3;
      pitch = -0.22;
      roll = 0.08;
    } else if (input.mode === "speaking") {
      mouth = input.speech === undefined ? 0.25 + 0.6 * Math.abs(Math.sin(t * 11) * Math.sin(t * 3.7 + 1)) : Math.min(1, input.speech * 1.6);
    }
    if (emo === "worry") pitch += 0.25 * p;
    if (emo === "surprise") mouth = Math.max(mouth, 0.7 * p);

    v.yaw += (yaw - v.yaw) * k;
    v.pitch += (pitch - v.pitch) * k;
    v.roll += (roll - v.roll) * k;
    v.mouth += (mouth - v.mouth) * smooth(dt, 22);
    v.lift += ((emo === "wave" ? p : 0) - v.lift) * k;
    v.joy += ((emo === "joy" || emo === "wave" ? p : 0) - v.joy) * k;
    v.surprise += ((emo === "surprise" ? p : 0) - v.surprise) * k;
    v.sad += ((emo === "worry" ? p : 0) - v.sad) * k;

    // Head and neck share the turn.
    neck?.rotation.set(v.pitch * 0.4, v.yaw * 0.4, v.roll * 0.4);
    head?.rotation.set(v.pitch * 0.6, v.yaw * 0.6, v.roll * 0.6);
    if (chest) chest.rotation.x = Math.sin(t * 1.6) * 0.012;

    // Arms down from the T-pose, with a little sway; the right one waves.
    const sway = Math.sin(t * 1.3) * 0.03;
    if (armL) armL.rotation.z = -1.2 + sway;
    if (armR) armR.rotation.z = 1.2 - sway - v.lift * 2.3;
    if (foreR) foreR.rotation.z = v.lift * Math.sin(t * 12) * 0.5;

    // Blink.
    nextBlink -= dt;
    if (nextBlink <= 0) {
      blinkT = 0;
      nextBlink = 2.5 + Math.random() * 3.5;
    }
    let blink = 0;
    if (blinkT >= 0) {
      blinkT += dt;
      blink = 1 - Math.abs(blinkT - 0.07) / 0.07;
      if (blinkT > 0.14) blinkT = -1;
    }

    if (expr) {
      expr.setValue("blink", Math.max(0, blink) * (1 - v.joy));
      expr.setValue("aa", v.mouth);
      expr.setValue("happy", v.joy);
      expr.setValue("surprised", v.surprise);
      expr.setValue("sad", v.sad);
    }

    vrm.update(dt);
  }

  return { kind: "vrm", root, update };
}
