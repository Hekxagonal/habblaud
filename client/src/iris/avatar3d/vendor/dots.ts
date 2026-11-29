// Fork (Iris): copiado do repositório assistent-iris (src/renderer/avatar/dots.ts), sem mudar a lógica: o Avatar 3D é
// a mesma Iris do desktop. Ajustes: nenhum.
// Para atualizar, copie de novo e refaça só esses ajustes.

// The three bouncing dots shown above the head while Iris is thinking.

import * as THREE from "three";

// 0 = full body, 1 = close-up; set every frame by the avatar window.
let framing = 0;
export function setDotsFraming(value: number): void {
  framing = value;
}

export function createThinkingDots() {
  const group = new THREE.Group();
  group.position.set(0.34, 1.97, 0);
  const meshes = [0, 1, 2].map((i) => {
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.035, 12, 10), new THREE.MeshBasicMaterial({ color: 0xc4b5fd }));
    dot.position.x = (i - 1) * 0.11;
    group.add(dot);
    return dot;
  });

  /** `amount` goes from 0 (hidden) to 1 (fully shown). */
  function update(t: number, amount: number): void {
    group.visible = amount > 0.02;
    // Above the head in the full view; closer in and smaller when the camera is near.
    group.position.set(0.34 - 0.16 * framing, 1.97 - 0.14 * framing, 0.1 * framing);
    group.scale.setScalar(1 - 0.45 * framing);
    meshes.forEach((dot, i) => {
      const wave = Math.max(0, Math.sin(t * 5 - i * 0.9));
      dot.position.y = wave * 0.06;
      dot.scale.setScalar(amount * (0.7 + wave * 0.5));
    });
  }

  return { group, update };
}
