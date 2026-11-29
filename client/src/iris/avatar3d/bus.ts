// Fork (Iris): o estado aberto/fechado do Avatar 3D, que segue o painel da Iris (iris/bus.ts). As regras ficam em
// model.ts (Avatar3dToggle); aqui só a ligação com o localStorage, a media query da folha de baixo e quem escuta: o
// modal (panel.ts), o botão no perfil dela (iris/ui/profile.ts) e o layout (ui/index.ts, que conta a largura extra na
// área livre do escritório).
import { safeLocalStorage } from '../../ui/prefs';
import { onIrisPanelChange, isIrisPanelOpen } from '../bus';
import { Avatar3dToggle } from './model';

/** Onde a gaveta da direita vira folha de baixo (ui/styles.css): ali o Avatar 3D não abre sozinho. */
export const AVATAR3D_SHEET_QUERY = '(max-width: 600px)';

const sheetMq = typeof matchMedia === 'function' ? matchMedia(AVATAR3D_SHEET_QUERY) : null;
const state = new Avatar3dToggle(safeLocalStorage(), !!sheetMq?.matches);
const listeners = new Set<() => void>();

function changed(did: boolean): void {
  if (did) for (const cb of listeners) cb();
}

state.irisPanel(isIrisPanelOpen());
onIrisPanelChange((open) => changed(state.irisPanel(open)));
sheetMq?.addEventListener('change', (e) => changed(state.setSheet(e.matches)));

export const isAvatar3dOpen = (): boolean => state.open;
/** Aberto ao lado da gaveta (não na folha de baixo): ocupa largura do escritório. */
export const isAvatar3dDocked = (): boolean => state.docked;
export const isAvatar3dSheet = (): boolean => state.isSheet;

/** O botão no cabeçalho do perfil da Iris. */
export function toggleAvatar3d(): void {
  changed(state.toggle());
}

/** O X do modal. */
export function closeAvatar3d(): void {
  changed(state.close());
}

/** Avisa quando o Avatar 3D abre ou fecha. */
export function onAvatar3dChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}
