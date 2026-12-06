// Fork (Board): as peças pequenas da tela do quadro, no estilo dela (board.css): etiqueta, botão, menu, lista de
// escolha (o "select"), seletor de segmentos, caixa de marcar, janela (<dialog>) e os textos de tempo. As abas e o
// modal usam estas peças em vez de criar as próprias, para tudo ficar com a mesma cara.
//
// Menus e listas abrem como popover (a camada de cima do navegador): fecham no Esc e no clique fora, e funcionam
// dentro de um <dialog> modal (entram no próprio diálogo, senão ficariam inertes).
import { intlLocale, tr } from '../../../shared/i18n';
import type { BoardCard, BoardColor } from '../../../shared/board';
import type { PluginTag } from '../../../shared/board-plugin';
import { h, iconButton, setAttr, setText } from '../ui/dom';
import { formatDuration, normalizeSearch, relativeTime } from '../ui/format';
import { ICONS } from '../ui/icons';
import { boardColor } from './palette';
import { BOARD_ICONS } from './sprites';

// ---------------------------------------------------------------- etiqueta e botão

export interface TagOptions {
  text: string;
  /** Uma das BOARD_COLORS (o tom muda sozinho entre o painel escuro e o papel). Padrão: cinza. */
  color?: BoardColor | string | null;
  /** Tracejada: a camada local (só existe aqui, nunca na fonte). */
  dashed?: boolean;
  /** Texto a mais para o `title` e para leitores de tela. */
  hint?: string;
  /** Ícone em pixels (SVG) antes do texto. */
  icon?: string;
  /** Classes a mais. */
  class?: string;
}

function tagParts(el: HTMLElement, opts: TagOptions): void {
  el.className = `bd-tag bd-tag--${boardColor(opts.color)}${opts.dashed ? ' is-dashed' : ''}${opts.class ? ` ${opts.class}` : ''}`;
  if (opts.icon) {
    const icon = h('span', { class: 'bd-tag__icon', attrs: { 'aria-hidden': 'true' } });
    icon.innerHTML = opts.icon;
    el.append(icon);
  }
  el.append(h('span', { class: 'bd-tag__text', text: opts.text }));
  if (opts.hint) {
    el.title = opts.hint;
    el.append(h('span', { class: 'ui-sr', text: `: ${opts.hint}` }));
  }
}

/** Uma etiqueta pequena. Sobre o papel de um card (`.bd-paper`) os tons mudam para os de papel. */
export function tag(opts: TagOptions): HTMLSpanElement {
  const el = h('span');
  tagParts(el, opts);
  return el;
}

/** A mesma etiqueta, mas clicável (um <button>). */
export function tagButton(opts: TagOptions, onClick: (ev: MouseEvent) => void): HTMLButtonElement {
  const el = h('button', { type: 'button', on: { click: onClick } });
  tagParts(el, opts);
  el.classList.add('bd-tag--btn');
  return el;
}

/**
 * As etiquetas `Função:Projeto` de um card do Jira ("Desenvolvimento · forseti") ou, sem nenhuma, o aviso. Vazio nos
 * cards das outras fontes.
 */
export function workTags(card: Pick<BoardCard, 'work' | 'workMissing'>, cls?: string): HTMLSpanElement[] {
  if (card.workMissing) {
    return [tag({ text: tr('sem Função:Projeto'), color: 'orange', icon: ICONS.warn, class: cls, hint: tr('Card do Jira sem a etiqueta Função:Projeto (ex.: Desenvolvimento:forseti)') })];
  }
  return (card.work ?? []).map((w) => tag({ text: `${w.fn} · ${w.project}`, color: 'purple', class: cls, hint: tr('Função e projeto (etiqueta {0})', [w.label]) }));
}

/** A etiqueta de um plugin (shared/board-plugin.ts `PluginTag`). */
export function pluginTag(t: PluginTag): HTMLSpanElement {
  return tag({ text: t.text, color: t.color, dashed: t.dashed, hint: t.hint });
}

export interface ButtonOptions {
  primary?: boolean;
  small?: boolean;
  danger?: boolean;
  /** Ícone em pixels (SVG) antes do rótulo. */
  icon?: string;
  title?: string;
  class?: string;
}

/** Um botão com rótulo. */
export function button(label: string, onClick: (ev: MouseEvent) => void, opts: ButtonOptions = {}): HTMLButtonElement {
  const cls = ['bd-btn', opts.primary ? 'bd-btn--primary' : '', opts.small ? 'bd-btn--sm' : '', opts.danger ? 'bd-btn--danger' : '', opts.class ?? ''].filter(Boolean).join(' ');
  const el = h('button', { class: cls, type: 'button', title: opts.title, on: { click: onClick } });
  if (opts.icon) {
    const icon = h('span', { class: 'bd-btn__icon', attrs: { 'aria-hidden': 'true' } });
    icon.innerHTML = opts.icon;
    el.append(icon);
  }
  el.append(h('span', { class: 'bd-btn__label', text: label }));
  return el;
}

/** Troca o rótulo de um botão criado por `button()`. */
export function setButtonLabel(btn: HTMLButtonElement, label: string): void {
  const el = btn.querySelector('.bd-btn__label');
  if (el) setText(el, label);
}

/** Um botão só com ícone (o rótulo vai no `title` e no `aria-label`). */
export function iconBtn(icon: string, label: string, onClick: (ev: MouseEvent) => void, cls = ''): HTMLButtonElement {
  return iconButton(icon, label, onClick, `bd-icon-btn ${cls}`.trim());
}

/** Um link com cara de botão (abre em outra aba). */
export function linkButton(label: string, href: string, opts: ButtonOptions = {}): HTMLAnchorElement {
  const cls = ['bd-btn', opts.small ? 'bd-btn--sm' : '', opts.primary ? 'bd-btn--primary' : '', opts.class ?? ''].filter(Boolean).join(' ');
  const el = h('a', { class: cls, title: opts.title, attrs: { href, target: '_blank', rel: 'noopener noreferrer' } });
  if (opts.icon) {
    const icon = h('span', { class: 'bd-btn__icon', attrs: { 'aria-hidden': 'true' } });
    icon.innerHTML = opts.icon;
    el.append(icon);
  }
  el.append(h('span', { class: 'bd-btn__label', text: label }));
  return el;
}

// ---------------------------------------------------------------- popover (base do menu e da lista de escolha)

interface OpenPopover {
  el: HTMLElement;
  anchor: HTMLElement;
  close(): void;
}

let current: OpenPopover | null = null;
/** O clique que fecha um popover (no próprio botão) não pode abri-lo de novo logo em seguida. */
let lastClosed: { anchor: HTMLElement; at: number } | null = null;

const supportsPopover = (el: HTMLElement): boolean => typeof el.showPopover === 'function';

/** Fecha o menu ou a lista que estiver aberta. */
export function closePopover(): void {
  current?.close();
}

/** Há um menu ou lista aberta agora. */
export function popoverOpen(): boolean {
  return current !== null;
}

interface PopoverOptions {
  class?: string;
  /** Lado do botão em que o popover encosta. */
  align?: 'start' | 'end';
  onClose?(): void;
}

/** Posiciona o popover logo abaixo do botão (ou acima, sem espaço), sem sair da janela. */
function place(el: HTMLElement, anchor: HTMLElement, align: 'start' | 'end'): void {
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth;
  const hgt = el.offsetHeight;
  const margin = 8;
  let left = align === 'end' ? r.right - w : r.left;
  left = Math.max(margin, Math.min(left, innerWidth - w - margin));
  let top = r.bottom + 4;
  if (top + hgt > innerHeight - margin) top = r.top - hgt - 4 >= margin ? r.top - hgt - 4 : Math.max(margin, innerHeight - hgt - margin);
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
}

function openPopover(anchor: HTMLElement, content: HTMLElement, opts: PopoverOptions = {}): OpenPopover | null {
  // O aviso vale para um clique só: o seguinte abre de novo.
  const justClosed = lastClosed && lastClosed.anchor === anchor && performance.now() - lastClosed.at < 250;
  lastClosed = null;
  if (justClosed) return null;
  if (current) {
    const same = current.anchor === anchor;
    current.close();
    lastClosed = null;
    if (same) return null;
  }
  const el = h('div', { class: `bd-pop ${opts.class ?? ''}`.trim() }, content);
  const native = supportsPopover(el);
  if (native) el.setAttribute('popover', 'auto');
  // Dentro de um <dialog> modal o resto da página fica inerte: o popover entra no diálogo.
  const host = anchor.closest<HTMLElement>('dialog[open]') ?? anchor.closest<HTMLElement>('.bd-screen') ?? document.body;
  host.append(el);

  let closed = false;
  // Só o clique no próprio botão impede a reabertura: fechar com Esc e clicar logo em seguida abre de novo.
  let viaAnchor = false;
  const onAnchorDown = (ev: Event) => {
    viaAnchor = ev.target instanceof Node && anchor.contains(ev.target);
  };
  const onOutside = (ev: Event) => {
    if (!(ev.target instanceof Node) || el.contains(ev.target) || anchor.contains(ev.target)) return;
    handle.close();
  };
  const onReflow = () => handle.close();
  const handle: OpenPopover = {
    el,
    anchor,
    close() {
      if (closed) return;
      closed = true;
      const hadFocus = el.contains(document.activeElement);
      if (current === handle) current = null;
      lastClosed = viaAnchor ? { anchor, at: performance.now() } : null;
      removeEventListener('resize', onReflow);
      document.removeEventListener('pointerdown', onAnchorDown, true);
      document.removeEventListener('pointerdown', onOutside, true);
      try {
        if (native && el.matches(':popover-open')) el.hidePopover();
      } catch {
        // já fechado pelo navegador
      }
      el.remove();
      anchor.setAttribute('aria-expanded', 'false');
      if (hadFocus && anchor.isConnected) anchor.focus({ preventScroll: true });
      opts.onClose?.();
    },
  };
  if (native) {
    el.addEventListener('toggle', (ev) => {
      if ((ev as ToggleEvent).newState === 'closed') handle.close();
    });
    el.showPopover();
  } else {
    el.classList.add('is-open');
    document.addEventListener('pointerdown', onOutside, true);
  }
  el.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      handle.close();
    } else if (ev.key === 'Tab') {
      handle.close();
    }
  });
  addEventListener('resize', onReflow);
  document.addEventListener('pointerdown', onAnchorDown, true);
  place(el, anchor, opts.align ?? 'start');
  anchor.setAttribute('aria-expanded', 'true');
  current = handle;
  return handle;
}

export interface PanelHandle {
  close(): void;
}

/**
 * Abre um painel pequeno preso ao botão, com o conteúdo que vier (ex.: os detalhes de uma fonte do sync). Fecha no
 * Esc, no clique fora e no clique de novo no botão. Devolve null se o clique foi o que acabou de fechá-lo.
 */
export function openPanel(anchor: HTMLElement, content: HTMLElement, opts: { label: string; align?: 'start' | 'end'; onClose?(): void }): PanelHandle | null {
  const box = h('div', { class: 'bd-panel', role: 'dialog', tabIndex: -1, attrs: { 'aria-label': opts.label } }, content);
  const handle = openPopover(anchor, box, { align: opts.align, onClose: opts.onClose });
  if (handle) (box.querySelector<HTMLElement>('button:not(:disabled), a[href], input, [tabindex="0"]') ?? box).focus({ preventScroll: true });
  return handle;
}

/** Leva o foco entre os itens com as setas (menus e listas). */
function arrowNavigation(root: HTMLElement, selector: string): void {
  root.addEventListener('keydown', (ev) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(ev.key)) return;
    const items = [...root.querySelectorAll<HTMLElement>(selector)].filter((el) => !el.hidden && !(el as HTMLButtonElement).disabled);
    if (!items.length) return;
    const i = items.indexOf(document.activeElement as HTMLElement);
    let next = i;
    if (ev.key === 'ArrowDown') next = i < 0 ? 0 : (i + 1) % items.length;
    else if (ev.key === 'ArrowUp') next = i <= 0 ? items.length - 1 : i - 1;
    else if (ev.key === 'Home') next = 0;
    else next = items.length - 1;
    ev.preventDefault();
    items[next].focus();
  });
}

// ---------------------------------------------------------------- menu

export type MenuEntry =
  | 'separator'
  | { heading: string }
  | {
      label: string;
      /** Ícone em pixels (SVG). */
      icon?: string;
      /** Com valor, o item vira uma opção marcável (mostra o "visto" quando true). */
      checked?: boolean;
      danger?: boolean;
      disabled?: boolean;
      /** Em vez de `onSelect`: um link que abre em outra aba. */
      href?: string;
      onSelect?(anchor: HTMLElement): void;
    };

/** Abre um menu preso ao botão. Clicar de novo no botão fecha. */
export function openMenu(anchor: HTMLElement, entries: readonly MenuEntry[], opts: { align?: 'start' | 'end'; label?: string } = {}): void {
  const list = h('div', { class: 'bd-menu', role: 'menu', attrs: { 'aria-label': opts.label } });
  let handle: OpenPopover | null = null;
  for (const entry of entries) {
    if (entry === 'separator') {
      list.append(h('div', { class: 'bd-menu__sep', role: 'separator' }));
      continue;
    }
    if ('heading' in entry) {
      list.append(h('div', { class: 'bd-menu__heading', text: entry.heading, role: 'presentation' }));
      continue;
    }
    const mark = h('span', { class: 'bd-menu__mark', attrs: { 'aria-hidden': 'true' } });
    mark.innerHTML = entry.checked ? BOARD_ICONS.check : (entry.icon ?? '');
    const role = entry.checked === undefined ? 'menuitem' : 'menuitemradio';
    const cls = `bd-menu__item${entry.danger ? ' is-danger' : ''}`;
    const label = h('span', { class: 'bd-menu__label', text: entry.label });
    let item: HTMLElement;
    if (entry.href) {
      item = h('a', { class: cls, role, attrs: { href: entry.href, target: '_blank', rel: 'noopener noreferrer' }, on: { click: () => handle?.close() } }, mark, label);
    } else {
      const btn = h('button', { class: cls, type: 'button', role }, mark, label);
      btn.disabled = !!entry.disabled;
      btn.addEventListener('click', () => {
        handle?.close();
        // O item pode abrir outra lista presa ao mesmo botão (ex.: "Pasta do código…").
        lastClosed = null;
        entry.onSelect?.(anchor);
      });
      item = btn;
    }
    if (entry.checked !== undefined) item.setAttribute('aria-checked', String(entry.checked));
    list.append(item);
  }
  arrowNavigation(list, '.bd-menu__item');
  handle = openPopover(anchor, list, { align: opts.align ?? 'end' });
  if (handle) list.querySelector<HTMLElement>('.bd-menu__item:not(:disabled)')?.focus({ preventScroll: true });
}

// ---------------------------------------------------------------- lista de escolha (select)

export interface PickOption {
  value: string;
  label: string;
}
export interface PickGroup {
  label: string;
  options: PickOption[];
}

export interface PickerOptions {
  /** Opções soltas e/ou em grupos. */
  options?: readonly PickOption[];
  groups?: readonly PickGroup[];
  selected: readonly string[];
  /** Vários valores: cada clique marca ou desmarca e a lista fica aberta. Um só: escolher fecha. */
  multiple?: boolean;
  /** Campo de busca: ligado, desligado ou só com mais de 8 opções ("auto", o padrão). */
  search?: boolean | 'auto';
  /** Nome da lista para leitores de tela. */
  label: string;
  /** Com um valor escolhido: o item que limpa a escolha (ex.: "Voltar para a automática"). */
  clearLabel?: string;
  /** Texto quando não há opções. */
  emptyText?: string;
  align?: 'start' | 'end';
  onChange(selected: string[]): void;
  onClose?(): void;
}

/** Abre uma lista de opções presa ao botão: uma escolha ou várias, com busca quando a lista é longa. */
export function openPicker(anchor: HTMLElement, opts: PickerOptions): void {
  const all = [...(opts.options ?? []), ...(opts.groups ?? []).flatMap((g) => g.options)];
  let selected = [...opts.selected];
  const list = h('div', { class: 'bd-pick__list', role: 'listbox', attrs: { 'aria-label': opts.label, 'aria-multiselectable': opts.multiple ? 'true' : undefined } });
  const empty = h('p', { class: 'bd-pick__empty', text: opts.emptyText ?? tr('Nada para escolher'), hidden: all.length > 0 });
  const rows: { el: HTMLButtonElement; option: PickOption; group?: HTMLElement }[] = [];
  let handle: OpenPopover | null = null;

  const paint = () => {
    for (const row of rows) {
      const on = selected.includes(row.option.value);
      setAttr(row.el, 'aria-selected', String(on));
      row.el.classList.toggle('is-on', on);
    }
  };
  const addOption = (option: PickOption, group?: HTMLElement) => {
    const mark = h('span', { class: 'bd-pick__mark', attrs: { 'aria-hidden': 'true' } });
    mark.innerHTML = BOARD_ICONS.check;
    const el = h('button', { class: 'bd-pick__item', type: 'button', role: 'option' }, mark, h('span', { class: 'bd-pick__label', text: option.label }));
    el.addEventListener('click', () => {
      if (opts.multiple) {
        selected = selected.includes(option.value) ? selected.filter((v) => v !== option.value) : [...selected, option.value];
        paint();
        opts.onChange([...selected]);
      } else {
        handle?.close();
        opts.onChange([option.value]);
      }
    });
    rows.push({ el, option, group });
    list.append(el);
  };
  for (const o of opts.options ?? []) addOption(o);
  for (const g of opts.groups ?? []) {
    if (!g.options.length) continue;
    const heading = h('div', { class: 'bd-pick__heading', text: g.label, role: 'presentation' });
    list.append(heading);
    for (const o of g.options) addOption(o, heading);
  }
  paint();

  const withSearch = opts.search === true || (opts.search !== false && all.length > 8);
  const input = h('input', { class: 'bd-input bd-pick__search', type: 'search', attrs: { placeholder: tr('Buscar…'), 'aria-label': tr('Buscar na lista'), autocomplete: 'off', spellcheck: 'false' } });
  input.addEventListener('input', () => {
    const q = normalizeSearch(input.value);
    let shown = 0;
    const groupsShown = new Set<HTMLElement>();
    for (const row of rows) {
      const hit = !q || normalizeSearch(row.option.label).includes(q);
      row.el.hidden = !hit;
      if (hit) {
        shown++;
        if (row.group) groupsShown.add(row.group);
      }
    }
    for (const row of rows) if (row.group) row.group.hidden = !groupsShown.has(row.group);
    empty.hidden = shown > 0;
    if (shown === 0) setText(empty, tr('Nada encontrado'));
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    ev.preventDefault();
    rows.find((r) => !r.el.hidden)?.el.click();
  });

  const footer = h('div', { class: 'bd-pick__foot' });
  if (opts.clearLabel && opts.selected.length > 0) {
    footer.append(
      button(
        opts.clearLabel,
        () => {
          selected = [];
          if (opts.multiple) {
            paint();
            opts.onChange([]);
          } else {
            handle?.close();
            opts.onChange([]);
          }
        },
        { small: true },
      ),
    );
  }
  const box = h('div', { class: 'bd-pick' }, withSearch ? input : null, list, empty, footer.childElementCount ? footer : null);
  arrowNavigation(box, '.bd-pick__item, .bd-pick__search');
  handle = openPopover(anchor, box, { align: opts.align, onClose: opts.onClose });
  if (!handle) return;
  if (withSearch) input.focus({ preventScroll: true });
  else (rows.find((r) => selected.includes(r.option.value)) ?? rows[0])?.el.focus({ preventScroll: true });
}

export interface SelectField {
  /** O rótulo e o botão, já montados (uma linha de formulário). */
  el: HTMLElement;
  /** O botão que abre a lista. */
  button: HTMLButtonElement;
  /** Atualiza o texto do botão (chame quando o valor ou as opções mudarem). */
  render(): void;
}

export interface SelectOptions {
  label: string;
  /** Texto do botão sem nada escolhido (ex.: "Todos"). */
  placeholder: string;
  multiple?: boolean;
  search?: boolean | 'auto';
  clearLabel?: string;
  emptyText?: string;
  /** As opções de agora (lidas a cada abertura). */
  source(): { options?: readonly PickOption[]; groups?: readonly PickGroup[] };
  /** O valor de agora. */
  value(): readonly string[];
  onChange(selected: string[]): void;
}

/** Um campo de escolha: rótulo em cima e um botão que mostra o valor e abre a lista. */
export function selectField(opts: SelectOptions): SelectField {
  const text = h('span', { class: 'bd-select__text' });
  const chevron = h('span', { class: 'bd-select__chevron', attrs: { 'aria-hidden': 'true' } });
  chevron.innerHTML = ICONS.chevronDown;
  const btn = h('button', { class: 'bd-select', type: 'button', attrs: { 'aria-haspopup': 'listbox', 'aria-expanded': 'false' } }, text, chevron);
  const label = h('span', { class: 'bd-field__label', text: opts.label });
  const render = () => {
    const value = opts.value();
    const { options = [], groups = [] } = opts.source();
    const labels = new Map([...options, ...groups.flatMap((g) => g.options)].map((o) => [o.value, o.label]));
    const names = value.map((v) => labels.get(v) ?? v);
    const summary = names.length === 0 ? opts.placeholder : names.length <= 2 ? names.join(', ') : tr('{0} escolhidos', [names.length]);
    setText(text, summary);
    btn.classList.toggle('is-empty', names.length === 0);
    setAttr(btn, 'aria-label', `${opts.label}: ${names.length ? names.join(', ') : opts.placeholder}`);
  };
  btn.addEventListener('click', () => {
    const { options, groups } = opts.source();
    openPicker(btn, {
      options,
      groups,
      selected: opts.value(),
      multiple: opts.multiple,
      search: opts.search,
      label: opts.label,
      clearLabel: opts.clearLabel,
      emptyText: opts.emptyText,
      onChange: (next) => {
        opts.onChange(next);
        render();
      },
    });
  });
  render();
  return { el: h('div', { class: 'bd-field' }, label, btn), button: btn, render };
}

// ---------------------------------------------------------------- seletor de segmentos e caixa de marcar

export interface Segmented<T extends string> {
  el: HTMLElement;
  set(value: T): void;
}

/** Dois ou três botões lado a lado, um ligado (ex.: "Agrupar por"). Setas trocam a escolha. */
export function segmented<T extends string>(label: string, options: readonly { value: T; label: string }[], onChange: (value: T) => void): Segmented<T> {
  const el = h('div', { class: 'bd-seg', role: 'radiogroup', attrs: { 'aria-label': label } });
  const buttons = options.map((o) => {
    const b = h('button', { class: 'bd-seg__btn', type: 'button', role: 'radio', text: o.label, attrs: { 'aria-checked': 'false' }, tabIndex: -1 });
    b.addEventListener('click', () => onChange(o.value));
    el.append(b);
    return b;
  });
  el.addEventListener('keydown', (ev) => {
    const dir = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? -1 : 0;
    if (!dir) return;
    ev.preventDefault();
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = (i + dir + buttons.length) % buttons.length;
    buttons[next].focus();
    onChange(options[next].value);
  });
  return {
    el,
    set(value) {
      options.forEach((o, i) => {
        const on = o.value === value;
        setAttr(buttons[i], 'aria-checked', String(on));
        buttons[i].tabIndex = on ? 0 : -1;
      });
    },
  };
}

export interface Checkbox {
  el: HTMLLabelElement;
  input: HTMLInputElement;
  set(checked: boolean): void;
}

/** Uma caixa de marcar com o rótulo ao lado. */
export function checkbox(label: string, onChange: (checked: boolean) => void): Checkbox {
  const input = h('input', { class: 'bd-check__box', type: 'checkbox' });
  input.addEventListener('change', () => onChange(input.checked));
  const el = h('label', { class: 'bd-check' }, input, h('span', { class: 'bd-check__label', text: label }));
  return {
    el,
    input,
    set(checked) {
      if (input.checked !== checked) input.checked = checked;
    },
  };
}

// ---------------------------------------------------------------- formulário

let fieldSeq = 0;

/** Uma linha de formulário: rótulo em cima do controle (input, textarea...), com o `for` ligado. */
export function field(label: string, control: HTMLElement, opts: { hint?: string } = {}): HTMLElement {
  if (!control.id) control.id = `bd-f-${++fieldSeq}`;
  return h('div', { class: 'bd-field' }, h('label', { class: 'bd-field__label', text: label, attrs: { for: control.id } }), control, opts.hint ? h('p', { class: 'bd-field__hint', text: opts.hint }) : null);
}

/** Um campo de texto de uma linha. */
export function textInput(opts: { placeholder?: string; maxLength?: number; type?: 'text' | 'search'; label?: string } = {}): HTMLInputElement {
  return h('input', { class: 'bd-input', type: opts.type ?? 'text', attrs: { placeholder: opts.placeholder, maxlength: opts.maxLength, 'aria-label': opts.label, autocomplete: 'off', spellcheck: 'false' } });
}

/** Um bloco de "nada aqui" com texto e, se quiser, botões. */
export function emptyBox(text: string, ...actions: (HTMLElement | null)[]): HTMLElement {
  return h('div', { class: 'bd-empty' }, h('p', { class: 'bd-empty__text', text }), actions.some(Boolean) ? h('div', { class: 'bd-empty__actions' }, ...actions) : null);
}

// ---------------------------------------------------------------- janela (<dialog>)

export interface DialogHandle {
  /** O <dialog>: quem cria acrescenta em `deps.root`. */
  readonly el: HTMLDialogElement;
  /** O miolo (rola quando não cabe). */
  readonly body: HTMLElement;
  /** O rodapé com os botões (some enquanto estiver vazio). */
  readonly footer: HTMLElement;
  readonly isOpen: boolean;
  setTitle(title: string): void;
  open(): void;
  close(): void;
}

export interface DialogOptions {
  title: string;
  /** "sm" (confirmações e formulários curtos), "md" (padrão) ou "lg" (detalhes). */
  size?: 'sm' | 'md' | 'lg';
  class?: string;
  /** Chamado depois de fechar (pelo X, pelo Esc, pelo clique fora ou por `close()`). */
  onClose?(): void;
}

let dialogSeq = 0;

/**
 * Uma janela modal no estilo das outras do Habblaud (fundo escuro, borda fina, cabeçalho com o título e o X). O Esc
 * e o clique fora fecham; o foco volta para onde estava.
 */
export function dialog(opts: DialogOptions): DialogHandle {
  const titleId = `bd-dialog-${++dialogSeq}`;
  const title = h('h2', { class: 'bd-dialog__title', text: opts.title, attrs: { id: titleId } });
  const body = h('div', { class: 'bd-dialog__body' });
  const footer = h('div', { class: 'bd-dialog__foot' });
  const el = h('dialog', { class: `bd-dialog bd-dialog--${opts.size ?? 'md'} ${opts.class ?? ''}`.trim(), attrs: { 'aria-labelledby': titleId } }) as HTMLDialogElement;
  let opener: HTMLElement | null = null;
  const handle: DialogHandle = {
    el,
    body,
    footer,
    get isOpen() {
      return el.open;
    },
    setTitle: (text) => setText(title, text),
    open() {
      if (el.open) return;
      closePopover();
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (typeof el.showModal === 'function') el.showModal();
      else el.setAttribute('open', '');
    },
    close() {
      if (!el.open) return;
      if (typeof el.close === 'function') el.close();
      else {
        el.removeAttribute('open');
        el.dispatchEvent(new Event('close'));
      }
    },
  };
  el.append(h('div', { class: 'bd-dialog__head' }, title, iconBtn(ICONS.close, tr('Fechar (Esc)'), () => handle.close(), 'ui-icon-btn--sm')), body, footer);
  // Clique no fundo (fora do conteúdo) fecha; só se o clique começou no fundo (arrastar uma seleção para fora não).
  let downOnBackdrop = false;
  el.addEventListener('pointerdown', (ev) => (downOnBackdrop = ev.target === el));
  el.addEventListener('click', (ev) => {
    if (ev.target === el && downOnBackdrop) handle.close();
  });
  // O teclado fica na janela: os atalhos do escritório não disparam por baixo.
  el.addEventListener('keydown', (ev) => ev.stopPropagation());
  el.addEventListener('close', () => {
    closePopover();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
    opts.onClose?.();
  });
  return handle;
}

/** Pergunta "tem certeza?" numa janela pequena. Resolve true se confirmou. */
export function confirmDialog(host: HTMLElement, opts: { title: string; text: string; ok: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    let answer = false;
    const d = dialog({
      title: opts.title,
      size: 'sm',
      onClose: () => {
        d.el.remove();
        resolve(answer);
      },
    });
    d.body.append(h('p', { class: 'bd-dialog__text', text: opts.text }));
    const ok = button(
      opts.ok,
      () => {
        answer = true;
        d.close();
      },
      { primary: !opts.danger, danger: opts.danger },
    );
    d.footer.append(button(tr('Cancelar'), () => d.close()), ok);
    host.append(d.el);
    d.open();
    ok.focus({ preventScroll: true });
  });
}

// ---------------------------------------------------------------- tempo

const dateTimeFmt = new Intl.DateTimeFormat(intlLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dateFmt = new Intl.DateTimeFormat(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' });

const parse = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : Number.NaN);

/** "há 2 h" (como no resto do Habblaud: ui/format.ts). Data inválida: "". */
export function relTime(iso: string | null | undefined, now: number): string {
  const at = parse(iso);
  return Number.isFinite(at) ? relativeTime(at, now) : '';
}

/** "02/12 14:30" */
export function dateTime(iso: string | null | undefined): string {
  const at = parse(iso);
  return Number.isFinite(at) ? dateTimeFmt.format(at) : '';
}

/** "02/12/2026" */
export function dateOnly(iso: string | null | undefined): string {
  const at = parse(iso);
  return Number.isFinite(at) ? dateFmt.format(at) : '';
}

/** "há 2 h (02/12 14:30)", ou "nunca". */
export function whenText(iso: string | null | undefined, now: number): string {
  const at = parse(iso);
  return Number.isFinite(at) ? `${relativeTime(at, now)} (${dateTimeFmt.format(at)})` : tr('nunca');
}

/** Quanto falta até um instante: "em 2 h 10 min", "em menos de 1 min", "agora". Data inválida: "". */
export function untilText(iso: string | null | undefined, now: number): string {
  const at = parse(iso);
  if (!Number.isFinite(at)) return '';
  const diff = at - now;
  if (diff <= 0) return tr('agora');
  if (diff < 60_000) return tr('em menos de 1 min');
  return tr('em {0}', [formatDuration(diff)]);
}
