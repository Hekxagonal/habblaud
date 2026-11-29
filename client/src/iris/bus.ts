// Fork (Iris): as ligações da Iris que atravessam o mundo e a interface sem mexer nos contratos originais (WorldApi,
// Selection, UiContext):
// - o painel dela (o perfil na gaveta da direita, iris/ui/profile.ts) abre pelo clique na personagem (world/index.ts),
//   pela entrada dela na barra lateral ou pelo botão da barra do topo; a gaveta (ui/drawer.ts) e o layout
//   (ui/index.ts) escutam a mudança;
// - a vida social dela vem do palco (iris/stage.ts), que o mundo registra aqui (só o escritório, nunca a Visita);
// - os avisos rápidos (ui/toasts.ts) que o painel mostra.
import type { Notice } from '../../../shared/types';
import type { IrisSocialState } from './stage';

let open = false;
const listeners = new Set<(open: boolean) => void>();

function changed(): void {
  for (const cb of listeners) cb(open);
}

/** Abre o painel da Iris (clique ou duplo clique na personagem, a entrada da barra lateral, o botão do topo). */
export function openIrisPanel(): void {
  if (open) return;
  open = true;
  changed();
}

export function closeIrisPanel(): void {
  if (!open) return;
  open = false;
  changed();
}

export function toggleIrisPanel(): void {
  if (open) closeIrisPanel();
  else openIrisPanel();
}

export function isIrisPanelOpen(): boolean {
  return open;
}

/** Avisa quando o painel abre ou fecha. */
export function onIrisPanelChange(cb: (open: boolean) => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

// ---------------------------------------------------------------- vida social (o palco do escritório)

let socialProbe: (() => IrisSocialState | null) | null = null;

/** O mundo do escritório registra o palco da Iris (null tira). */
export function setIrisSocialProbe(probe: (() => IrisSocialState | null) | null): void {
  socialProbe = probe;
}

/** Onde ela está e as rodas recentes (null = sem mundo ou ela fora do ar). */
export function irisSocialState(): IrisSocialState | null {
  try {
    return socialProbe?.() ?? null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- avisos rápidos

let toaster: ((n: Notice) => void) | null = null;

/** A interface registra os toasts (ui/toasts.ts). */
export function setIrisToaster(fn: ((n: Notice) => void) | null): void {
  toaster = fn;
}

let toastSeq = 0;

/** Um aviso rápido do painel da Iris (sem toasts registrados, nada acontece). */
export function irisToast(level: Notice['level'], text: string): void {
  toaster?.({ id: `iris-toast-${++toastSeq}`, level, text, at: Date.now() });
}
