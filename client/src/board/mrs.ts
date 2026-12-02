// Fork (Board): a aba "Merge requests" (os MRs/PRs em que estou). POR ENQUANTO É SÓ O ESQUELETO: a lista, os filtros e
// os detalhes (?mr=<id>) entram aqui depois, implementando a mesma interface `BoardTab` (board/types.ts).
import { tr } from '../../../shared/i18n';
import type { BoardDeps, BoardTab } from './types';
import { emptyBox } from './ui';
import { TAB_MRS } from './url';

export class MrsTab implements BoardTab {
  readonly id = TAB_MRS;
  private el: HTMLElement | null = null;

  // `deps` fica guardado para a aba de verdade (store, api.mergeRequests(), plugins.mrStatus()...).
  constructor(protected readonly deps: BoardDeps) {}

  label(): string {
    return tr('Merge requests');
  }

  mount(root: HTMLElement): void {
    this.el = emptyBox(tr('A lista de merge requests está em construção.'));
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
