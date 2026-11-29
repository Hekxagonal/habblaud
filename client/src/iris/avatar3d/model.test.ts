import { describe, expect, it } from 'vitest';
import type { IrisInfo } from '../../../../shared/iris';
import {
  AVATAR3D_PREF_KEY,
  Avatar3dLife,
  Avatar3dToggle,
  breezeOf,
  fakeSpeech,
  Avatar3dPose,
  footText,
  POSE_SWITCH_MS,
  loadAvatar3dPref,
  lookAtPointer,
  ORBIT_REST,
  ORBIT_YAW_MAX,
  ORBIT_ZOOM_MAX,
  ORBIT_ZOOM_MIN,
  orbitDrag,
  orbitZoom,
  pickLocomotion,
  problemFromStatus,
  progressText,
} from './model';
import { EMOTION_SECONDS } from './vendor/rig';

function storage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

function iris(extra: Partial<IrisInfo> = {}): IrisInfo {
  return { online: true, name: 'Iris', mood: 'idle', emotion: 'neutral', canChat: true, tasks: [], lines: [], lastSeenAt: 0, mode: 'work', profileRev: 0, spawnedCount: 0, emotionSeq: 0, ...extra };
}

const LOOK = { look: { x: 0, y: 0 }, breeze: 0.5, locomotion: 'idle_flying' as const };

describe('Avatar 3D: abrir e fechar junto com o painel da Iris', () => {
  it('abre com o painel (sem escolha guardada) e fecha com ele', () => {
    const t = new Avatar3dToggle(storage());
    expect(t.open).toBe(false);
    expect(t.irisPanel(true)).toBe(true);
    expect(t.open).toBe(true);
    expect(t.docked).toBe(true);
    expect(t.irisPanel(false)).toBe(true);
    expect(t.open).toBe(false);
  });

  it('o X fecha só o 3D e guarda a escolha; o painel reabre sem ele; o botão reabre e guarda de novo', () => {
    const s = storage();
    const t = new Avatar3dToggle(s);
    t.irisPanel(true);
    expect(t.close()).toBe(true);
    expect(t.open).toBe(false);
    expect(JSON.parse(s.data.get(AVATAR3D_PREF_KEY)!)).toEqual({ open: false });
    t.irisPanel(false);
    t.irisPanel(true);
    expect(t.open).toBe(false);
    expect(t.toggle()).toBe(true);
    expect(t.open).toBe(true);
    expect(JSON.parse(s.data.get(AVATAR3D_PREF_KEY)!)).toEqual({ open: true });
    // a escolha vale numa página nova
    expect(new Avatar3dToggle(s).remembered).toBe(true);
  });

  it('lê a escolha guardada (corrompida ou ausente: aberto)', () => {
    expect(loadAvatar3dPref(storage({ [AVATAR3D_PREF_KEY]: '{"open":false}' }))).toBe(false);
    expect(loadAvatar3dPref(storage({ [AVATAR3D_PREF_KEY]: '{lixo' }))).toBe(true);
    expect(loadAvatar3dPref(null)).toBe(true);
    const t = new Avatar3dToggle(storage({ [AVATAR3D_PREF_KEY]: '{"open":false}' }));
    t.irisPanel(true);
    expect(t.open).toBe(false);
  });

  it('o botão não abre sem o painel da Iris', () => {
    const t = new Avatar3dToggle(storage());
    expect(t.toggle()).toBe(false);
    expect(t.open).toBe(false);
  });

  it('na tela estreita não abre sozinho; o botão abre por cima, sem mexer na escolha', () => {
    const s = storage();
    const t = new Avatar3dToggle(s, true);
    t.irisPanel(true);
    expect(t.open).toBe(false);
    t.toggle();
    expect(t.open).toBe(true);
    expect(t.docked).toBe(false);
    t.close();
    expect(s.data.has(AVATAR3D_PREF_KEY)).toBe(false);
    expect(t.remembered).toBe(true);
  });

  it('a tela mudando de largura segue a escolha guardada', () => {
    const t = new Avatar3dToggle(storage());
    t.irisPanel(true);
    expect(t.setSheet(true)).toBe(true);
    expect(t.open).toBe(false);
    expect(t.setSheet(false)).toBe(true);
    expect(t.open).toBe(true);
    expect(t.setSheet(false)).toBe(false);
  });
});

describe('Avatar 3D: o voo parado pelos clipes', () => {
  it('idle_flying quando o modelo tem o clipe (sem diferença de maiúsculas); senão, em pé', () => {
    expect(pickLocomotion(['idle_flying', 'landing'])).toBe('idle_flying');
    expect(pickLocomotion(['Idle_Flying'])).toBe('idle_flying');
    expect(pickLocomotion(['start_flying', 'landing'])).toBe('idle');
    expect(pickLocomotion([])).toBe('idle');
  });
});

describe('Avatar 3D: emoção pelo emotionSeq', () => {
  it('o primeiro emotionSeq só marca; a mudança toca a emoção de 0 até EMOTION_SECONDS', () => {
    const life = new Avatar3dLife();
    expect(life.see(iris({ emotionSeq: 5, emotion: 'joy' }), 0)).toBe(false);
    expect(life.input(iris(), 0.5, LOOK).emotionT).toBe(Infinity);
    expect(life.see(iris({ emotionSeq: 5, emotion: 'joy' }), 1)).toBe(false);
    expect(life.see(iris({ emotionSeq: 6, emotion: 'wave' }), 2)).toBe(true);
    const at = life.input(iris({ emotion: 'neutral' }), 2.5, LOOK);
    expect(at.emotion).toBe('wave'); // a emoção do disparo, mesmo que o snapshot já tenha mudado
    expect(at.emotionT).toBeCloseTo(0.5);
    const end = life.input(iris(), 2.01 + EMOTION_SECONDS, LOOK);
    expect(end.emotionT).toBe(Infinity);
    expect(end.emotion).toBe('neutral');
  });

  it('a mesma emoção toca de novo quando o emotionSeq sobe', () => {
    const life = new Avatar3dLife();
    life.see(iris({ emotionSeq: 1, emotion: 'joy' }), 0);
    expect(life.see(iris({ emotionSeq: 2, emotion: 'joy' }), 1)).toBe(true);
    expect(life.see(iris({ emotionSeq: 3, emotion: 'joy' }), 1.2)).toBe(true);
    expect(life.emotionT(1.3)).toBeCloseTo(0.1);
  });

  it('fora do ar não toca (só acompanha o número)', () => {
    const life = new Avatar3dLife();
    life.see(iris({ emotionSeq: 1 }), 0);
    expect(life.see(iris({ online: false, emotionSeq: 2, emotion: 'joy' }), 1)).toBe(false);
    expect(life.see(iris({ emotionSeq: 2, emotion: 'joy' }), 2)).toBe(false);
  });

  it('modo pelo humor; falando ganha a voz sem áudio; fora do ar fica parada', () => {
    const life = new Avatar3dLife();
    expect(life.input(iris({ mood: 'thinking' }), 1, LOOK).mode).toBe('thinking');
    const talk = life.input(iris({ mood: 'speaking' }), 1, LOOK);
    expect(talk.speech).toBeGreaterThanOrEqual(0);
    expect(life.input(iris({ mood: 'idle' }), 1, LOOK).speech).toBeUndefined();
    expect(life.input(iris({ online: false, mood: 'speaking' }), 1, LOOK).mode).toBe('idle');
    expect(life.input(iris(), 1, LOOK).motion).toEqual({ locomotion: 'idle_flying', heading: 0 });
  });
});

describe('Avatar 3D: peças puras', () => {
  it('a voz sem áudio fica entre 0 e 1 e varia suave', () => {
    let prev = fakeSpeech(0);
    for (let t = 0; t < 10; t += 1 / 30) {
      const v = fakeSpeech(t);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      expect(Math.abs(v - prev)).toBeLessThan(0.5);
      prev = v;
    }
  });

  it('órbita e zoom com limites', () => {
    expect(orbitDrag(ORBIT_REST, -100000, 300).yaw).toBe(ORBIT_YAW_MAX);
    expect(orbitDrag(ORBIT_REST, 100000, 300).yaw).toBe(-ORBIT_YAW_MAX);
    expect(orbitDrag(ORBIT_REST, -60, 300).yaw).toBeCloseTo(Math.PI / 5);
    let o = ORBIT_REST;
    for (let i = 0; i < 50; i++) o = orbitZoom(o, -120);
    expect(o.zoom).toBe(ORBIT_ZOOM_MIN);
    for (let i = 0; i < 50; i++) o = orbitZoom(o, 120);
    expect(o.zoom).toBe(ORBIT_ZOOM_MAX);
  });

  it('o olhar vai do mouse até a cabeça, de -1 a 1', () => {
    expect(lookAtPointer(150, 100, { x: 150, y: 100 }, { w: 300, h: 600 })).toEqual({ x: 0, y: 0 });
    expect(lookAtPointer(300, 700, { x: 150, y: 100 }, { w: 300, h: 600 })).toEqual({ x: 1, y: 1 });
    expect(lookAtPointer(75, 100, { x: 150, y: 100 }, { w: 300, h: 600 }).x).toBeCloseTo(-0.5);
  });

  it('brisa, status HTTP e a linha de baixo', () => {
    expect(breezeOf({ breeze: 3 })).toBe(1);
    expect(breezeOf(null)).toBe(0.5);
    expect(problemFromStatus(503)).toBe('offline');
    expect(problemFromStatus(404)).toBe('missing');
    expect(problemFromStatus(403)).toBe('local');
    expect(problemFromStatus(500)).toBe('network');
    expect(footText('azure.vrm', iris({ mood: 'thinking' }))).toBe('azure.vrm · pensando…');
    expect(footText('azure.vrm', iris({ online: false }))).toBe('azure.vrm · fora do ar');
  });
});

describe('Avatar 3D: texto do progresso', () => {
  it('porcentagem e MB com uma casa', () => {
    expect(progressText(6_900_000, 17_196_704)).toMatch(/^Baixando o modelo… 40% \(6[,.]9 de 17[,.]2 MB\)$/);
    expect(progressText(2_000_000, 0)).toMatch(/^Baixando o modelo… 2[,.]0 MB$/);
  });
});

describe('switch No ar / No chão', () => {
  const clips = ['idle_flying', 'start_flying', 'landing'];
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };

  it('começa no ar, pousa com o clipe de pouso e depois fica de pé; decola de volta', () => {
    const pose = new Avatar3dPose(mem());
    expect(pose.locomotion(clips, 0)).toBe('idle_flying');
    expect(pose.set(true, 1000)).toBe(true);
    expect(pose.set(true, 1001)).toBe(false);
    expect(pose.locomotion(clips, 1500)).toBe('landing');
    expect(pose.locomotion(clips, 1000 + POSE_SWITCH_MS)).toBe('idle');
    pose.set(false, 5000);
    expect(pose.locomotion(clips, 5100)).toBe('start_flying');
    expect(pose.locomotion(clips, 5000 + POSE_SWITCH_MS)).toBe('idle_flying');
  });

  it('lembra a escolha; sem o clipe de transição troca direto; sem o de voo fica no chão', () => {
    const store = mem();
    new Avatar3dPose(store).set(true, 0);
    const again = new Avatar3dPose(store);
    expect(again.isGrounded(clips)).toBe(true);
    expect(again.locomotion(clips, 10_000)).toBe('idle');
    const bare = new Avatar3dPose(mem());
    bare.set(true, 0);
    expect(bare.locomotion(['idle_flying'], 10)).toBe('idle');
    const noFly = new Avatar3dPose(mem());
    expect(noFly.isGrounded([])).toBe(true);
    expect(noFly.locomotion([], 0)).toBe('idle');
  });

  it('o rodapé não diz mais "no ar" com ela parada', () => {
    const info = { online: true, mood: 'idle' } as unknown as Parameters<typeof footText>[1];
    expect(footText('azure.vrm', info)).toBe('azure.vrm');
    expect(footText('azure.vrm', { ...info, mood: 'thinking' } as typeof info)).toMatch(/^azure\.vrm · /);
  });
});
