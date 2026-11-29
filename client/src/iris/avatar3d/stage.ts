// Fork (Iris): a cena 3D do Avatar 3D. Carregada só quando o modal abre (import dinâmico em panel.ts), para o three e
// o three-vrm ficarem num pedaço separado do bundle. Luzes e câmera como no visualizador do celular da Iris
// (assistent-iris, src/mobile/avatar.ts), com o corpo inteiro enquadrado; o modelo, a holografia e os pontinhos de
// "pensando" são o código do desktop, copiado em vendor/.
//
// - Arrastar gira a câmera em volta dela (só em Y, com limites); a roda aproxima; duplo clique volta ao começo.
// - Com o mouse sobre o canvas ela olha para ele; fora, para a frente.
// - O laço vai a 30 quadros por segundo no máximo e para com a aba escondida. Fora do ar, ela fica parada.
// - dispose() solta tudo o que fica na placa de vídeo (renderer, modelo, texturas).
import * as THREE from 'three';
import type { IrisAvatarMeta } from '../../../../shared/iris';
import { lookAtPointer, ORBIT_REST, ORBIT_ZOOM_MIN, orbitDrag, orbitZoom, type Orbit } from './model';
import { setDotsFraming } from './vendor/dots';
import { applyHologram, type Hologram } from './vendor/hologram';
import { loadModel } from './vendor/model';
import { disposeRig, headHeight } from './vendor/modelStage';
import type { Rig, RigInput } from './vendor/rig';

const FPS = 30;
const FOV = 32;
/** O que precisa caber no corpo inteiro (m): a altura do modelo normalizado (1,78) com o voo, e a largura das asas. */
const FIT = { h: 2.2, w: 1.35 };
/** Altura para onde a câmera olha no corpo inteiro (a do celular, sem o chat). */
const BODY_Y = 0.98;
const DRAG_PX = 3;

export interface StageHooks {
  /** O que ela faz agora (o relógio da cena em segundos e o olhar). */
  input(elapsed: number, look: { x: number; y: number }): RigInput;
  /** Fora do ar: parada (sem atualizar o rig). */
  frozen(): boolean;
}

export interface Avatar3dStage {
  readonly canvas: HTMLCanvasElement;
  /** Veste o modelo (troca o anterior, se houver). */
  wear(files: { model: Uint8Array; clips: { name: string; data: Uint8Array }[] }, meta: IrisAvatarMeta): Promise<void>;
  setHologram(on: boolean, opacity: number): void;
  dispose(): void;
}

/** Cria o renderer na hora: sem WebGL, lança (quem chama mostra o aviso). */
export function createStage(host: HTMLElement, hooks: StageHooks): Avatar3dStage {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const canvas = renderer.domElement;
  canvas.className = 'iris-a3d__canvas';
  host.replaceChildren(canvas);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 50);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x6b5a8f, 1.9));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(1.5, 3, 4);
  scene.add(sun);

  let rig: Rig | null = null;
  let hologram: Hologram | null = null;
  let headBone: THREE.Object3D | null = null;
  let headY = 1.6;
  let wearing = 0;
  let disposed = false;
  let orbit: Orbit = { ...ORBIT_REST };
  let look = { x: 0, y: 0 };
  let pointer: { x: number; y: number } | null = null;
  let dirty = true;
  const v = new THREE.Vector3();

  // ---- câmera: corpo inteiro no zoom 1; aproximando, o alvo sobe até o rosto
  function place(): void {
    const aspect = camera.aspect || 1;
    const tan = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const full = Math.max(FIT.h / 2 / tan, FIT.w / 2 / (tan * aspect));
    const dist = full * orbit.zoom;
    // 0 = rosto (zoom mínimo), 1 = corpo inteiro
    const body = THREE.MathUtils.clamp((orbit.zoom - ORBIT_ZOOM_MIN) / (1 - ORBIT_ZOOM_MIN), 0, 1);
    const eased = body * body * (3 - 2 * body);
    const y = headY - 0.08 + (BODY_Y - (headY - 0.08)) * eased;
    camera.position.set(Math.sin(orbit.yaw) * dist, y, Math.cos(orbit.yaw) * dist);
    camera.lookAt(0, y, 0);
    setDotsFraming(1 - eased);
  }

  const resize = () => {
    const { clientWidth: width, clientHeight: height } = host;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    dirty = true;
  };
  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();

  // ---- olhar: o mouse em relação à cabeça dela na tela
  function updateLook(): void {
    if (!pointer || !headBone) {
      look = { x: 0, y: 0 };
      return;
    }
    headBone.getWorldPosition(v).project(camera);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    look = lookAtPointer(pointer.x, pointer.y, { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h }, { w, h });
  }

  // ---- arrastar (órbita), roda (zoom), duplo clique (volta)
  let drag: { id: number; x: number; moved: boolean } | null = null;
  const local = (e: PointerEvent | MouseEvent) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, moved: false };
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('is-dragging');
  };
  const onMove = (e: PointerEvent) => {
    if (drag && drag.id === e.pointerId) {
      const dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) < DRAG_PX) return;
      drag.moved = true;
      drag.x = e.clientX;
      orbit = orbitDrag(orbit, dx, canvas.clientWidth);
      dirty = true;
      return;
    }
    if (e.pointerType === 'mouse') pointer = local(e);
  };
  const onUp = (e: PointerEvent) => {
    if (!drag || drag.id !== e.pointerId) return;
    drag = null;
    canvas.classList.remove('is-dragging');
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  };
  const onLeave = () => {
    if (!drag) pointer = null;
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    orbit = orbitZoom(orbit, e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY);
    dirty = true;
  };
  const onDbl = () => {
    orbit = { ...ORBIT_REST };
    dirty = true;
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('dblclick', onDbl);

  // ---- laço: no máximo 30 quadros por segundo, parado com a aba escondida
  let raf = 0;
  let last = 0;
  let elapsed = 0;
  const frame = (now: number) => {
    raf = 0;
    if (disposed || document.hidden) return;
    raf = requestAnimationFrame(frame);
    if (last && now - last < 1000 / FPS - 1) return;
    const dt = last ? Math.min((now - last) / 1000, 0.1) : 1 / FPS;
    last = now;
    // Modal escondido (ex.: na cidade): nada para desenhar.
    if (!host.clientWidth || !host.clientHeight) return;
    if (rig && !hooks.frozen()) {
      elapsed += dt;
      updateLook();
      const input = hooks.input(elapsed, look);
      rig.update(dt, elapsed, input);
      hologram?.update(elapsed, input.mode === 'speaking' ? (input.speech ?? 0.3) : 0);
      dirty = true;
    }
    if (!dirty) return;
    dirty = false;
    place();
    renderer.render(scene, camera);
  };
  const wake = () => {
    if (disposed || document.hidden || raf) return;
    last = 0;
    raf = requestAnimationFrame(frame);
  };
  document.addEventListener('visibilitychange', wake);
  wake();

  const findHead = (root: THREE.Object3D): THREE.Object3D | null => {
    let found: THREE.Object3D | null = null;
    root.traverse((o) => {
      if (!found && (o as THREE.Bone).isBone && /head$/i.test(o.name)) found = o;
    });
    return found;
  };

  return {
    canvas,
    async wear(files, meta) {
      const ticket = ++wearing;
      const loaded = await loadModel(files.model, meta.format, files.clips);
      if (ticket !== wearing || disposed) return disposeRig(loaded.root); // outro foi pedido no meio (ou fechou)
      if (rig) {
        scene.remove(rig.root);
        disposeRig(rig.root);
      }
      rig = loaded;
      scene.add(rig.root);
      hologram = applyHologram(rig.root);
      hologram.set(meta.hologram, meta.hologramOpacity);
      // Uns quadros para ela sair da pose de ligação (braços abertos) e o cabelo assentar: fora do ar ela fica parada
      // nessa pose, e não em T.
      for (let i = 0; i < 20; i++) {
        elapsed += 1 / FPS;
        rig.update(1 / FPS, elapsed, hooks.input(elapsed, { x: 0, y: 0 }));
      }
      headY = headHeight(rig);
      headBone = findHead(rig.root);
      dirty = true;
      wake();
    },
    setHologram(on, opacity) {
      hologram?.set(on, opacity);
      dirty = true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      wearing++;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      ro.disconnect();
      document.removeEventListener('visibilitychange', wake);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('dblclick', onDbl);
      if (rig) {
        scene.remove(rig.root);
        disposeRig(rig.root);
        rig = null;
      }
      hologram = null;
      headBone = null;
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
