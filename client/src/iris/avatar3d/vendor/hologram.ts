// Fork (Iris): copiado do repositório assistent-iris (src/renderer/avatar/hologram.ts), sem mudar a lógica: o Avatar 3D é
// a mesma Iris do desktop. Ajustes: nenhum.
// Para atualizar, copie de novo e refaça só esses ajustes.

// The hologram look: the character is translucent in the middle and brighter
// and more solid at its edges, with faint moving scan lines. It is done here,
// in the engine, so it can follow what Iris is doing and be tuned live.
//
// Real glass is not an option: it would have to refract what is behind her,
// and behind her is the desktop, which the app cannot see.
//
// Each mesh is drawn twice. First only its depth, so that of all her surfaces
// just the nearest one is kept; then its color, translucent. Without the first
// pass the far side of the body and everything under the hair would show
// through, as a muddle of overlapping layers.

import * as THREE from "three";

/** How see-through each part is, relative to the body. Unnamed parts count as body. */
const PART_OPACITY: Record<string, number> = { corpo: 0, roupa: 0.1, cabelo: 0.2 };

const RIM = new THREE.Color(0xa9b8ff);

interface Part {
  mesh: THREE.Mesh;
  original: THREE.Material | THREE.Material[];
  holo: THREE.Material | THREE.Material[];
  depth: THREE.Mesh;
}

export interface Hologram {
  set(enabled: boolean, opacity: number): void;
  /** `speech` (0 to 1) brightens her while she talks. */
  update(t: number, speech: number): void;
}

export function applyHologram(root: THREE.Object3D): Hologram {
  const uniforms = {
    irisTime: { value: 0 },
    irisGlow: { value: 0.8 },
    irisRim: { value: RIM },
  };
  const opacities: { value: number }[] = [];
  const offsets: number[] = [];
  const parts: Part[] = [];

  const convert = (material: THREE.Material): THREE.Material => {
    const holo = material.clone();
    const opacity = { value: 0.5 };
    opacities.push(opacity);
    offsets.push(PART_OPACITY[material.name] ?? 0);
    holo.transparent = true;
    holo.depthWrite = false;
    holo.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms, { irisOpacity: opacity });
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float irisTime;\nuniform float irisGlow;\nuniform float irisOpacity;\nuniform vec3 irisRim;")
        .replace(
          "#include <opaque_fragment>",
          `
          // Facing the camera: see-through. Turning away from it (the outline): solid and bright.
          float irisEdge = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 2.2);
          float irisScan = 0.5 + 0.5 * sin(gl_FragCoord.y * 1.4 - irisTime * 3.0);
          outgoingLight += irisRim * irisEdge * irisGlow;
          diffuseColor.a = clamp(mix(irisOpacity, 1.0, irisEdge) * (0.93 + 0.07 * irisScan), 0.0, 1.0);
          #include <opaque_fragment>`,
        );
    };
    // One compiled program for all hologram materials of the same kind.
    holo.customProgramCacheKey = () => "iris-hologram";
    return holo;
  };

  const depthMaterial = new THREE.MeshBasicMaterial({ colorWrite: false });

  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry || mesh.userData.irisDepth) return;
    const original = mesh.material;
    const first = Array.isArray(original) ? original[0] : original;
    // Only lit surfaces; the thinking dots and the like stay as they are.
    if (!(first as THREE.MeshStandardMaterial).isMeshStandardMaterial) return;
    const holo = Array.isArray(original) ? original.map(convert) : convert(original);

    // The depth-only twin shares the geometry and, for a skinned mesh, the skeleton.
    const skinned = mesh as THREE.SkinnedMesh;
    let depth: THREE.Mesh;
    if (skinned.isSkinnedMesh) {
      const twin = new THREE.SkinnedMesh(mesh.geometry, depthMaterial);
      twin.bind(skinned.skeleton, skinned.bindMatrix);
      twin.bindMode = skinned.bindMode;
      depth = twin;
    } else {
      depth = new THREE.Mesh(mesh.geometry, depthMaterial);
    }
    depth.userData.irisDepth = true;
    depth.frustumCulled = false;
    depth.renderOrder = -1;
    depth.visible = false;
    parts.push({ mesh, original, holo, depth });
  });
  // Added after the walk, so the twins are not themselves visited.
  for (const part of parts) part.mesh.add(part.depth);

  return {
    set(enabled, opacity) {
      for (const part of parts) {
        part.mesh.material = enabled ? part.holo : part.original;
        part.mesh.renderOrder = enabled ? 1 : 0;
        part.depth.visible = enabled;
      }
      opacities.forEach((uniform, i) => (uniform.value = Math.min(1, Math.max(0.05, opacity + offsets[i]))));
    },
    update(t, speech) {
      uniforms.irisTime.value = t;
      // A slow breath of light, stronger while she speaks.
      uniforms.irisGlow.value = 0.75 + 0.1 * Math.sin(t * 1.3) + 0.6 * speech;
    },
  };
}
