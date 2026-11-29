// Fork (Iris): o passeio da Iris quando está à toa, no molde do passeio dos agentes ociosos (Sim.planOuting): copa
// (café, água, lanche), lounge (sofá, fliperama, estante), espelho dos banheiros, janela e as rodas (world/social/).
// Só nas áreas comuns (recepção, copa, lounge, banheiros e o hall do corredor): nunca numa sala de projeto, nunca numa
// mesa. Os lugares são reservados como os dos ociosos (Sim.reserveTemp) e soltos no fim (passo 'do').
import { hash32 } from '../../../shared/hash';
import { personaFor, soloWeights, type Persona } from '../world/social/persona';
import type { Character } from '../world/sim/character';
import type { Step } from '../world/sim/steps';
import type { SpotDef, SpotKind } from '../world/layout/types';
import type { IdleActivity } from '../world/sim/behavior';
import { CAFE_ID, LOUNGE_ID, RECEPTION_ID, RESTROOM_ID } from '../world/layout/core';
import { CORRIDOR_ID } from '../world/layout/corridor';
import type { IrisSolo } from './lines';

/** As áreas por onde a Iris passeia. */
export const IRIS_AREAS: ReadonlySet<string> = new Set([RECEPTION_ID, CAFE_ID, LOUNGE_ID, RESTROOM_ID, CORRIDOR_ID]);

/** O que a Iris faz sozinha (os pesos vêm da persona dela, como os dos agentes). */
const SOLO_FROM: Record<IrisSolo, IdleActivity> = {
  coffee: 'coffee',
  water: 'water',
  snack: 'snack',
  lounge: 'lounge',
  mirror: 'mirror',
  window: 'window',
  shelf: 'shelf',
  arcade: 'arcade',
};
const SOLO_SPOTS: Record<IrisSolo, SpotKind[]> = {
  coffee: ['coffee'],
  water: ['water'],
  snack: ['snack', 'fridge'],
  lounge: ['sofa', 'armchair', 'beanbag'],
  mirror: ['sink'],
  window: ['window'],
  shelf: ['shelf'],
  arcade: ['arcade'],
};
/** Áreas próprias de um passeio (o espelho é o dos banheiros; a pia da copa não serve). */
const SOLO_AREA: Partial<Record<IrisSolo, string>> = { mirror: RESTROOM_ID };
/** O espelho vale mais para ela (ajeitar o headset); o fliperama, menos (ela está trabalhando, afinal). */
const SOLO_K: Partial<Record<IrisSolo, number>> = { mirror: 2.5, arcade: 0.5 };

/** Os traços que a Iris não tem: apostar, cochilar no sofá, timidez (entra pouco nas rodas), competir, pão-durismo. */
const NOT_IRIS = new Set(['apostas', 'sonecas', 'timidez', 'competicao', 'economia']);

let seedCache: number | null = null;

/**
 * Semente fixa da Iris: a primeira de "iris:habblaud:N" cuja persona (world/social/persona.ts) é sociável (≥ 0,6) e sem
 * os traços de NOT_IRIS. Determinística: a mesma Iris em qualquer navegador.
 */
export function irisSeed(): number {
  if (seedCache !== null) return seedCache;
  let fallback = hash32('iris:habblaud:0');
  for (let i = 0; i < 500; i++) {
    const seed = hash32(`iris:habblaud:${i}`);
    const p = personaFor(seed);
    if (i === 0) fallback = seed;
    if (p.sociability >= 0.6 && !p.traits.some((t) => NOT_IRIS.has(t))) return (seedCache = seed);
  }
  return (seedCache = fallback);
}

export function irisPersona(): Persona {
  return personaFor(irisSeed());
}

/** O que o planejador precisa do `Sim` (e o teste consegue imitar). */
export interface RoutineHost {
  readonly spots: {
    ofKind(kind: SpotKind): readonly SpotDef[];
    isFree(id: string, by?: string): boolean;
  };
  reserveTemp(ch: Character, spot: SpotDef): boolean;
  releaseTemp(ch: Character): void;
  readonly social: { hasCompany(ch: Character, now: number): boolean; tryInitiate(ch: Character, now: number, groupOnly: boolean): boolean };
}

function between(rng: () => number, a: number, b: number): number {
  return a + rng() * (b - a);
}

/** Um lugar livre do tipo nas áreas da Iris (o mais perto, com um pouco de sorteio). */
export function freeSpot(host: RoutineHost, kinds: readonly SpotKind[], ch: Character, rng: () => number, area?: string): SpotDef | null {
  const cands: SpotDef[] = [];
  for (const k of kinds) {
    for (const s of host.spots.ofKind(k)) if ((area ? s.areaId === area : IRIS_AREAS.has(s.areaId)) && host.spots.isFree(s.id, ch.id)) cands.push(s);
  }
  if (!cands.length) return null;
  cands.sort((a, b) => Math.abs(a.tx - ch.tx) + Math.abs(a.ty - ch.ty) - (Math.abs(b.tx - ch.tx) + Math.abs(b.ty - ch.ty)));
  return cands[Math.min(cands.length - 1, Math.floor(rng() * Math.min(3, cands.length)))];
}

/** Sorteia o passeio sozinha entre os que têm lugar livre agora. */
export function pickSolo(host: RoutineHost, ch: Character, persona: Persona, rng: () => number): IrisSolo | null {
  const w = soloWeights(persona);
  const opts: [IrisSolo, number][] = [];
  for (const k of Object.keys(SOLO_SPOTS) as IrisSolo[]) {
    if (!freeSpot(host, SOLO_SPOTS[k], ch, () => 0, SOLO_AREA[k])) continue;
    opts.push([k, w[SOLO_FROM[k]] * (SOLO_K[k] ?? 1)]);
  }
  const total = opts.reduce((a, [, v]) => a + v, 0);
  if (total <= 0) return null;
  let r = rng() * total;
  for (const [k, v] of opts) {
    r -= v;
    if (r < 0) return k;
  }
  return opts[opts.length - 1][0];
}

/**
 * Passos de um passeio sozinha (sem a volta ao balcão: o palco cuida disso quando a fila acaba). `say` é chamado ao
 * chegar (a fala do passeio, às vezes). null = não deu para reservar o lugar.
 */
export function soloSteps(host: RoutineHost, ch: Character, what: IrisSolo, rng: () => number, say: () => void): Step[] | null {
  const spot = freeSpot(host, SOLO_SPOTS[what], ch, rng, SOLO_AREA[what]);
  if (!spot || !host.reserveTemp(ch, spot)) return null;
  const steps: Step[] = [];
  if (ch.atSpot) steps.push({ t: 'exit' });
  const goUse = (): void => void steps.push({ t: 'go', tx: spot.tx, ty: spot.ty, fx: spot.x, fy: spot.y, dir: spot.dir });
  const sayStep: Step = { t: 'do', fn: say };
  switch (what) {
    case 'coffee':
      goUse();
      steps.push(sayStep, { t: 'act', pose: 'use', ms: 1900, machine: spot.furnitureId, icon: 'coffee' }, { t: 'act', pose: 'drink', held: 'coffee', ms: 2600 });
      break;
    case 'water':
      goUse();
      steps.push({ t: 'act', pose: 'use', ms: 1000 }, sayStep, { t: 'act', pose: 'drink', held: 'water', ms: 2500 });
      break;
    case 'snack':
      goUse();
      steps.push({ t: 'act', pose: 'use', ms: 1600 }, sayStep, { t: 'act', pose: 'stand', ms: 1200 });
      break;
    case 'lounge':
      steps.push({ t: 'go', tx: spot.tx, ty: spot.ty }, { t: 'enter', spot: spot.id }, sayStep, { t: 'act', pose: 'sit', ms: between(rng, 8000, 16000), icon: rng() < 0.3 ? 'music' : undefined }, { t: 'exit' });
      break;
    case 'mirror':
      goUse();
      steps.push({ t: 'act', pose: 'groom', held: rng() < 0.5 ? 'comb' : 'none', ms: between(rng, 3500, 6000) }, sayStep);
      break;
    case 'window':
      goUse();
      steps.push(sayStep, { t: 'act', pose: 'stand', ms: between(rng, 5000, 9000), icon: rng() < 0.3 ? 'idea' : undefined });
      break;
    case 'shelf':
      goUse();
      steps.push({ t: 'act', pose: 'read', held: 'book', ms: between(rng, 5000, 8000) }, sayStep);
      break;
    case 'arcade':
      goUse();
      steps.push(sayStep, { t: 'act', pose: 'use', ms: between(rng, 5000, 9000), icon: rng() < 0.4 ? 'star' : undefined });
      break;
  }
  steps.push({ t: 'do', fn: () => host.releaseTemp(ch) });
  return steps;
}

/**
 * O próximo passeio da Iris: uma roda (puxa papo com quem está à toa, entra na TV ou no café da copa) ou um passeio
 * sozinha. Devolve true se planejou algo (as rodas põem os passos na fila dela pela própria Social). `onSolo` diz qual
 * passeio sozinha entrou na fila (o painel mostra onde ela está; iris/stage.ts).
 */
export function planIrisOuting(
  host: RoutineHost,
  ch: Character,
  now: number,
  rng: () => number,
  say: (what: IrisSolo) => void,
  onSolo?: (what: IrisSolo) => void,
): boolean {
  const persona = irisPersona();
  if (host.social.hasCompany(ch, now) && rng() < 0.35 + persona.sociability * 0.4 && host.social.tryInitiate(ch, now, false)) return true;
  const what = pickSolo(host, ch, persona, rng);
  if (!what) return false;
  const steps = soloSteps(host, ch, what, rng, () => say(what));
  if (!steps) return false;
  ch.queue.push(...steps);
  onSolo?.(what);
  return true;
}
