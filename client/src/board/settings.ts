// Fork (Board): a aba "Configurações" do quadro (sync automático, mapa de status, status locais, pastas de código,
// plugins e armazenamento). POR ENQUANTO É SÓ O ESQUELETO: o conteúdo entra aqui depois, implementando a mesma
// interface `BoardTab` (board/types.ts).
import { tr } from '../../../shared/i18n';
import type { BoardDeps, BoardTab } from './types';
import { emptyBox } from './ui';
import { TAB_SETTINGS } from './url';

export class SettingsTab implements BoardTab {
  readonly id = TAB_SETTINGS;
  private el: HTMLElement | null = null;

  // `deps` fica guardado para a aba de verdade (api.settings(), api.saveSettings(), canWrite()...).
  constructor(protected readonly deps: BoardDeps) {}

  label(): string {
    return tr('Configurações');
  }

  mount(root: HTMLElement): void {
    this.el = emptyBox(tr('As configurações do quadro estão em construção. Por enquanto, edite o arquivo ~/.habblaud/board.json.'));
    this.el.classList.add('bd-wip');
    root.append(this.el);
  }

  unmount(): void {
    this.el?.remove();
    this.el = null;
  }

  render(): void {
    // Nada a redesenhar ainda.
  }
}
