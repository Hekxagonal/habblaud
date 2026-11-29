// Fork (Iris): copiado do repositório assistent-iris (src/renderer/common/modelStage.ts), sem mudar a lógica: o Avatar 3D é
// a mesma Iris do desktop. Ajustes: o rig vem de ./rig.
// Para atualizar, copie de novo e refaça só esses ajustes.

// Things done with a loaded character outside the avatar window: letting go of
// one that is being replaced, and photographing its face for a thumbnail.

import * as THREE from "three";
import type { Rig, RigInput } from "./rig";

/** Standing still, looking ahead. */
export const AT_REST: RigInput = { mode: "idle", look: { x: 0, y: 0 }, emotion: "neutral", emotionT: Infinity, breeze: 0, motion: { locomotion: "idle", heading: 0 } };

/** Frees what a character holds on the graphics card. Models are tens of megabytes; switching must not pile them up. */
export function disposeRig(root: THREE.Object3D): void {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    mesh.geometry?.dispose();
    for (const material of mesh.material ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : []) {
      for (const value of Object.values(material)) if ((value as THREE.Texture | null)?.isTexture) (value as THREE.Texture).dispose();
      material.dispose();
    }
  });
}

/** Where the character's head is, once it stands in its resting pose. */
export function headHeight(rig: Rig): number {
  let y = 1.6;
  rig.root.updateMatrixWorld(true);
  rig.root.traverse((object) => {
    if ((object as THREE.Bone).isBone && /head$/i.test(object.name)) y = object.getWorldPosition(new THREE.Vector3()).y;
  });
  return y;
}

const THUMB = 256;
let camera_: THREE.PerspectiveCamera | null = null;
let renderer_: THREE.WebGLRenderer | null = null;

/** A square PNG of the character's face, as it really looks (no hologram). */
export async function faceThumbnail(rig: Rig): Promise<Uint8Array> {
  renderer_ ??= new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  camera_ ??= new THREE.PerspectiveCamera(26, 1, 0.05, 20);
  const renderer = renderer_;
  const camera = camera_;
  renderer.setSize(THUMB, THUMB, false);
  renderer.setClearColor(0x241c3d, 1);

  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x6b5a8f, 2.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.position.set(1, 2.5, 4);
  scene.add(sun);
  scene.add(rig.root);
  // A moment for her to settle into the resting pose and for the hair to fall.
  for (let i = 0; i < 45; i++) rig.update(1 / 30, i / 30, AT_REST);

  const y = headHeight(rig) + 0.05;
  camera.position.set(0, y, 0.78);
  camera.lookAt(0, y, 0);
  renderer.render(scene, camera);
  scene.remove(rig.root);

  const blob = await new Promise<Blob | null>((resolve) => renderer.domElement.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("não consegui gerar a miniatura");
  return new Uint8Array(await blob.arrayBuffer());
}
