// Fork (Board): a barra de filtros do quadro. Na barra ficam a busca, o botão "Filtros" (com o número dos ligados), o
// "Agrupar por" e o modo de ver; os outros filtros ficam numa janela pequena que aplica na hora. Tudo mora no
// endereço da página (board/url.ts), então dá para linkar um quadro já filtrado.
import { tr } from '../../../shared/i18n';
import { h, setHidden, setText } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { activeFilterCount, clearDialogFilters, clearFilters, dialogFilterCount, filterOptions, type BoardFilters, type FilterOptions, type GroupBy } from './filters';
import { BOARD_ICONS } from './sprites';
import type { BoardDeps } from './types';
import { button, checkbox, dialog, segmented, selectField, setButtonLabel, textInput, type Checkbox, type DialogHandle, type Segmented, type SelectField } from './ui';

/** Os filtros de vários valores que a janela mostra, na ordem dos campos. */
type ListField = 'source' | 'project' | 'repo' | 'fn' | 'state' | 'local' | 'type' | 'priority' | 'role';

export class FilterBar {
  readonly el: HTMLElement;
  private readonly search: HTMLInputElement;
  private readonly filtersBtn: HTMLButtonElement;
  private readonly badge: HTMLElement;
  private readonly group: Segmented<GroupBy>;
  private readonly underStory: Checkbox;
  private readonly count: HTMLElement;
  private readonly clearBtn: HTMLButtonElement;
  private dialog: { handle: DialogHandle; fields: SelectField[]; pinned: Checkbox; clear: HTMLButtonElement; done: HTMLButtonElement } | null = null;
  private options: { version: number; value: FilterOptions } | null = null;
  private shown = 0;

  /** `extra`: botões a mais na barra (ex.: "+ Card local"). */
  constructor(
    private readonly deps: BoardDeps,
    extra: HTMLElement[] = [],
  ) {
    const { url } = deps;
    this.search = textInput({ type: 'search', placeholder: tr('Buscar título, ref, projeto, tag…'), label: tr('Buscar cards') });
    this.search.classList.add('bd-filter__search-input');
    this.search.addEventListener('input', () => url.setFilters({ q: this.search.value }));
    const searchIcon = h('span', { class: 'bd-filter__search-icon', attrs: { 'aria-hidden': 'true' } });
    searchIcon.innerHTML = ICONS.search;

    this.badge = h('span', { class: 'bd-count', hidden: true });
    this.filtersBtn = button(tr('Filtros'), () => this.openDialog(), { icon: BOARD_ICONS.filter, class: 'bd-filter__btn' });
    this.filtersBtn.setAttribute('aria-haspopup', 'dialog');
    this.filtersBtn.append(this.badge);

    this.group = segmented<GroupBy>(
      tr('Agrupar por'),
      [
        { value: 'source', label: tr('Status na fonte') },
        { value: 'local', label: tr('Status local') },
      ],
      (group) => url.setFilters({ group }),
    );
    this.underStory = checkbox(tr('Ocultar cards que já estão numa história'), (checked) => url.setFilters({ hideUnderStory: checked }));
    this.count = h('span', { class: 'bd-filter__count', role: 'status' });
    this.clearBtn = button(tr('Limpar'), () => url.setFilters(clearFilters({ ...url.filters })), { small: true, icon: ICONS.close });

    this.el = h(
      'div',
      { class: 'bd-filter' },
      h('div', { class: 'bd-filter__row' }, h('label', { class: 'bd-filter__search' }, searchIcon, this.search), this.filtersBtn, ...extra),
      h(
        'div',
        { class: 'bd-filter__row bd-filter__row--view' },
        h('div', { class: 'bd-filter__group' }, h('span', { class: 'bd-filter__label', text: tr('Agrupar por'), attrs: { 'aria-hidden': 'true' } }), this.group.el),
        this.underStory.el,
        h('span', { class: 'bd-filter__spacer' }),
        this.count,
        this.clearBtn,
      ),
    );
  }

  /** `shown`: quantos cards passaram nos filtros. `total`: quantos apareceriam sem filtro nenhum. */
  render(shown: number, total: number): void {
    const f = this.deps.url.filters;
    this.shown = shown;
    // O campo só é reescrito quando o endereço mudou por outro caminho (Voltar, "Limpar"): digitando, ele manda.
    if (this.search.value !== f.q && document.activeElement !== this.search) this.search.value = f.q;
    const inDialog = dialogFilterCount(f);
    setText(this.badge, String(inDialog));
    setHidden(this.badge, inDialog === 0);
    this.filtersBtn.classList.toggle('is-on', inDialog > 0);
    this.filtersBtn.setAttribute('aria-label', inDialog ? tr('Filtros ({0} ligados)', [inDialog]) : tr('Filtros'));
    this.group.set(f.group);
    this.underStory.set(f.hideUnderStory);
    setText(this.count, shown === total ? (total === 1 ? tr('1 card') : tr('{0} cards', [total])) : tr('{0} de {1} cards', [shown, total]));
    const active = activeFilterCount(f);
    setHidden(this.clearBtn, active === 0);
    setButtonLabel(this.clearBtn, tr('Limpar ({0})', [active]));
    if (this.dialog?.handle.isOpen) this.renderDialog();
  }

  /** Põe o foco na busca (atalho "/"). */
  focusSearch(): void {
    this.search.focus();
    this.search.select();
  }

  private currentOptions(): FilterOptions {
    const { store } = this.deps;
    if (!this.options || this.options.version !== store.version) {
      this.options = { version: store.version, value: filterOptions(store.board?.cards ?? [], store.board?.localStatusOptions ?? [], store.board?.roleLabels ?? {}) };
    }
    return this.options.value;
  }

  private openDialog(): void {
    if (!this.dialog) this.dialog = this.buildDialog();
    this.renderDialog();
    this.dialog.handle.open();
  }

  private buildDialog(): NonNullable<FilterBar['dialog']> {
    const { url } = this.deps;
    const handle = dialog({ title: tr('Filtros'), size: 'sm', class: 'bd-filter-dialog' });
    const all = tr('Todos');
    const list = (label: string, key: ListField, placeholder = all): SelectField =>
      selectField({
        label,
        placeholder,
        multiple: true,
        clearLabel: tr('Limpar'),
        emptyText: tr('Nenhuma opção nos cards de agora'),
        source: () => {
          const o = this.currentOptions();
          if (key === 'project' || key === 'state' || key === 'local') return { groups: o[key] };
          if (key === 'priority') return { options: o.priority.map((p) => ({ value: String(p.value), label: p.label })) };
          return { options: o[key] };
        },
        value: () => (key === 'priority' ? url.filters.priority.map(String) : url.filters[key]),
        onChange: (next) => url.setFilters(key === 'priority' ? { priority: next.map(Number) } : ({ [key]: next } as Partial<BoardFilters>)),
      });
    const fields = [
      list(tr('Fonte'), 'source', tr('Todas')),
      list(tr('Projeto'), 'project'),
      list(tr('Pasta do código'), 'repo', tr('Todas')),
      list(tr('Função'), 'fn', tr('Todas')),
      list(tr('Status na fonte'), 'state'),
      list(tr('Status local'), 'local'),
      list(tr('Tipo'), 'type'),
      list(tr('Prioridade'), 'priority', tr('Todas')),
      list(tr('Meu papel'), 'role'),
    ];
    const pinned = checkbox(tr('Só os fixados'), (checked) => url.setFilters({ pinned: checked }));
    const clear = button(tr('Limpar filtros'), () => url.setFilters(clearDialogFilters({ ...url.filters })), { icon: ICONS.close });
    const done = button('', () => handle.close(), { primary: true });
    handle.body.append(...fields.map((f) => f.el), pinned.el);
    handle.footer.append(clear, done);
    this.deps.root.append(handle.el);
    return { handle, fields, pinned, clear, done };
  }

  private renderDialog(): void {
    const d = this.dialog;
    if (!d) return;
    const f = this.deps.url.filters;
    for (const field of d.fields) field.render();
    d.pinned.set(f.pinned);
    d.clear.disabled = dialogFilterCount(f) === 0;
    setButtonLabel(d.done, this.shown === 1 ? tr('Ver 1 card') : tr('Ver {0} cards', [this.shown]));
  }
}
