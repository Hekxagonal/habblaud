// Fork (Board): a tela do quadro. Cobre o escritório inteiro abaixo da barra do topo e tem uma faixa de abas: Quadro,
// Merge requests, as abas dos plugins e Configurações. Quem manda é o endereço da página (board/url.ts): com ?board=
// a tela abre na aba pedida, ?card= abre os detalhes de um card, e o Voltar do navegador desfaz. Só com ?card= a tela
// continua fechada e a janela do card abre por cima do escritório (`solo`).
//
// Enquanto está aberta ela se anuncia como janela modal (`aria-modal`): o teclado do escritório (câmera, atalhos) não
// reage por baixo. O Esc fecha; a barra do topo continua à mostra e funcionando.
import { tr } from '../../../shared/i18n';
import type { UiComponent } from '../ui/context';
import { h, KeyedList, setAttr, setHidden, setText } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { CardModal } from './modal';
import { paletteCss } from './palette';
import type { PluginPanelInfo } from './plugins';
import { installSprites } from './sprites';
import type { BoardDeps, BoardTab } from './types';
import { closePopover, emptyBox, iconBtn, popoverOpen, tag } from './ui';
import { TAB_BOARD } from './url';

/** A aba de um plugin: o painel dele dentro da interface das abas. */
class PluginTab implements BoardTab {
  private dispose: (() => void) | void = undefined;

  constructor(private info: PluginPanelInfo) {}

  get id(): string {
    return this.info.id;
  }

  /** O plugin foi recarregado: o painel novo vale na próxima montagem. */
  refresh(info: PluginPanelInfo): void {
    this.info = info;
  }

  label(): string {
    return this.info.label;
  }

  mount(root: HTMLElement): void {
    this.dispose = this.info.mount(root);
  }

  unmount(): void {
    try {
      this.dispose?.();
    } catch (err) {
      console.warn(`[board] o painel "${this.info.id}" falhou ao desmontar`, err);
    }
    this.dispose = undefined;
  }

  render(): void {
    // O painel é do plugin: ele se redesenha sozinho (ctx.onChange).
  }
}

interface TabRefs {
  label: HTMLElement;
  badge: HTMLElement;
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}

export class BoardScreen implements UiComponent {
  /** A raiz da tela (o mesmo elemento de `deps.root`). */
  readonly el: HTMLElement;
  private readonly tablist: HTMLElement;
  private readonly tabButtons: KeyedList<BoardTab, HTMLButtonElement>;
  private readonly tabRefs = new WeakMap<HTMLElement, TabRefs>();
  private readonly readOnly: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly modal: CardModal;
  private readonly pluginTabs = new Map<string, PluginTab>();
  private tabs: BoardTab[] = [];
  private tabsRev = -1;
  private mounted: BoardTab | null = null;
  private mountedRev = -1;
  /** A aba à mostra falhou ao montar ou desenhar: fica o aviso até trocar de aba. */
  private failed = false;
  private waiting = false;
  private open = false;
  /** A tela está fechada e só a janela de um card está aberta. */
  private solo = false;
  private opener: HTMLElement | null = null;
  /** Os painéis do escritório que a tela cobre e deixou inertes enquanto está aberta. */
  private covered: HTMLElement[] = [];
  private focusPending = false;

  /**
   * `before`: as abas antes das dos plugins (Quadro, Merge requests). `after`: as depois (Configurações).
   * `onSearch`: o atalho "/" (só a aba Quadro tem busca).
   */
  constructor(
    private readonly deps: BoardDeps,
    private readonly before: readonly BoardTab[],
    private readonly after: readonly BoardTab[],
    private readonly onSearch: () => void,
  ) {
    const el = deps.root;
    this.el = el;
    el.classList.add('bd-screen');
    el.hidden = true;
    el.id = 'bd-screen';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', tr('Quadro de cards'));
    // As cores das etiquetas e do papel saem de board/palette.ts (um lugar só, com o contraste testado).
    el.append(h('style', { text: paletteCss() }));
    installSprites(el);

    this.tablist = h('div', { class: 'bd-tabs__list', role: 'tablist', attrs: { 'aria-label': tr('Abas do quadro') } });
    this.tabButtons = new KeyedList<BoardTab, HTMLButtonElement>(this.tablist, {
      key: (t) => t.id,
      create: (t) => this.createTab(t.id),
      update: (btn, t) => this.updateTab(btn, t),
      animate: false,
    });
    this.tablist.addEventListener('keydown', (ev) => this.onTabKey(ev));
    this.readOnly = tag({ text: tr('somente leitura'), color: 'gold', icon: ICONS.lock, hint: tr('Por este acesso o quadro é só para ver; dá para sincronizar.'), class: 'bd-tabs__readonly' });
    const close = iconBtn(ICONS.close, tr('Fechar o quadro (Esc)'), () => this.close(), 'bd-tabs__close');
    this.panel = h('div', { class: 'bd-tabpanel', role: 'tabpanel', tabIndex: -1, attrs: { id: 'bd-tabpanel' } });
    this.modal = new CardModal(deps);
    el.append(h('div', { class: 'bd-tabs' }, this.tablist, h('span', { class: 'bd-tabs__spacer' }), this.readOnly, close), this.panel, this.modal.el);
  }

  get isOpen(): boolean {
    return this.open;
  }

  /** Fecha a tela (o endereço perde os parâmetros do quadro; os filtros ficam para a próxima vez). */
  close(): void {
    this.deps.url.update({ tab: null });
  }

  /** Abre na aba Quadro, ou fecha se já está aberta. `opener`: quem recebe o foco de volta ao fechar. */
  toggle(opener?: HTMLElement): void {
    if (this.deps.url.state.tab) return this.close();
    this.opener = opener ?? null;
    this.deps.openTab(TAB_BOARD);
  }

  /**
   * O teclado da página enquanto a tela está aberta (chamado por ui/index.ts antes dos atalhos do escritório).
   * Devolve true quando a tecla é da tela (os atalhos do escritório não rodam).
   */
  handleKey(e: KeyboardEvent): boolean {
    if (!this.open) return false;
    if (e.key === '?') return false; // a ajuda do Habblaud continua valendo
    if (e.key === 'Escape') {
      // Menus, listas e janelas tratam o próprio Esc.
      if (popoverOpen() || document.querySelector('dialog[open]')) return true;
      // Num campo de texto o primeiro Esc é do campo (a busca se limpa sozinha): só sai dele, sem fechar a tela.
      if (isTyping(e.target) && this.el.contains(e.target as Node)) {
        const field = e.target as HTMLInputElement;
        if (!(field.type === 'search' && field.value)) this.panel.focus({ preventScroll: true });
        return true;
      }
      e.preventDefault();
      this.close();
      return true;
    }
    if (e.key === '/' && !isTyping(e.target) && this.mounted?.id === TAB_BOARD) {
      e.preventDefault();
      this.onSearch();
    }
    return true;
  }

  render(): void {
    const { store, url, plugins } = this.deps;
    const want = url.state.tab;
    // O endereço pode pedir o quadro antes de o primeiro snapshot dizer se ele existe: a tela espera.
    const open = want !== null && store.available;
    const card = store.available ? url.state.card : null;
    const solo = want === null && card !== null;
    if (solo && !this.solo) this.deps.store.activate();
    this.solo = solo;
    this.el.classList.toggle('is-solo', solo);
    if (open !== this.open) {
      if (open) this.show();
      else this.hide();
    }
    if (!open || !want) {
      // A janela mora dentro da tela: sem a tela, só ela aparece (board.css `.is-solo`).
      if (solo) this.el.hidden = false;
      this.syncCard(card);
      this.el.hidden = !solo;
      return;
    }

    this.syncTabs();
    let active = this.tabs.find((t) => t.id === want) ?? null;
    // Aba de plugin no endereço e os plugins ainda carregando: espera em vez de trocar de aba.
    const waiting = !active && want.startsWith('p.') && !plugins.ready;
    if (!active && !waiting) {
      url.update({ tab: TAB_BOARD }, { push: false });
      active = this.tabs.find((t) => t.id === TAB_BOARD) ?? this.tabs[0] ?? null;
    }
    if (active !== this.mounted || waiting !== this.waiting || (active instanceof PluginTab && this.mountedRev !== plugins.loadedRev)) this.mount(active, waiting);
    this.tabButtons.sync(this.tabs);
    setHidden(this.readOnly, this.deps.canWrite());

    if (this.mounted && !this.failed) {
      try {
        this.mounted.render();
      } catch (err) {
        this.fail(this.mounted, err);
      }
    }

    this.syncCard(card);

    if (this.focusPending) {
      this.focusPending = false;
      if (!this.el.contains(document.activeElement)) (this.tablist.querySelector<HTMLElement>('[aria-selected="true"]') ?? this.panel).focus({ preventScroll: true });
    }
  }

  /** A janela de detalhes acompanha o card do endereço. */
  private syncCard(card: string | null): void {
    if (card !== this.modal.openId) {
      if (card) this.modal.open(card);
      else this.modal.close();
    }
    this.modal.render();
  }

  // ---------------------------------------------------------------- abrir e fechar

  private show(): void {
    this.open = true;
    this.el.hidden = false;
    this.el.setAttribute('aria-modal', 'true');
    this.coverOffice(true);
    this.deps.store.activate();
    // O foco entra na tela (na aba escolhida) no fim deste desenho, quando as abas já existem.
    this.focusPending = true;
  }

  private hide(): void {
    const hadFocus = this.el.contains(document.activeElement);
    this.open = false;
    closePopover();
    for (const d of this.el.querySelectorAll<HTMLDialogElement>('dialog[open]')) d.close();
    this.unmountCurrent();
    this.el.hidden = true;
    this.el.removeAttribute('aria-modal');
    this.coverOffice(false);
    if (hadFocus && this.opener?.isConnected && !this.opener.hidden) this.opener.focus({ preventScroll: true });
    this.opener = null;
  }

  /**
   * Os painéis do escritório que ficam debaixo da tela (lista lateral, feed, gaveta, terminal...) não podem receber o
   * foco do Tab enquanto ela os cobre: ficam inertes até a tela fechar. Vale para os irmãos fixos com z-index menor;
   * a barra do topo, os avisos e as janelas (que abrem por cima) continuam funcionando.
   */
  private coverOffice(on: boolean): void {
    for (const el of this.covered) el.inert = false;
    this.covered = [];
    if (!on) return;
    const mine = Number(getComputedStyle(this.el).zIndex);
    for (const el of this.el.parentElement?.children ?? []) {
      if (!(el instanceof HTMLElement) || el === this.el || el.inert) continue;
      const style = getComputedStyle(el);
      const z = Number(style.zIndex);
      if (style.position === 'fixed' && Number.isFinite(z) && z < mine) {
        el.inert = true;
        this.covered.push(el);
      }
    }
  }

  // ---------------------------------------------------------------- abas

  /** A lista de abas de agora: as fixas e, no meio, as dos plugins carregados. */
  private syncTabs(): void {
    const { plugins } = this.deps;
    if (this.tabsRev === plugins.loadedRev) return;
    this.tabsRev = plugins.loadedRev;
    const fromPlugins: PluginTab[] = [];
    const seen = new Set<string>();
    for (const info of plugins.panels()) {
      if (seen.has(info.id)) continue;
      seen.add(info.id);
      let tab = this.pluginTabs.get(info.id);
      if (tab) tab.refresh(info);
      else this.pluginTabs.set(info.id, (tab = new PluginTab(info)));
      fromPlugins.push(tab);
    }
    for (const id of [...this.pluginTabs.keys()]) if (!seen.has(id)) this.pluginTabs.delete(id);
    this.tabs = [...this.before, ...fromPlugins, ...this.after];
  }

  private unmountCurrent(): void {
    if (this.mounted) {
      try {
        this.mounted.unmount();
      } catch (err) {
        console.error('[board] a aba falhou ao desmontar', this.mounted.id, err);
      }
    }
    this.mounted = null;
    this.failed = false;
    this.waiting = false;
    this.panel.replaceChildren();
  }

  private mount(tab: BoardTab | null, waiting: boolean): void {
    closePopover();
    this.unmountCurrent();
    this.waiting = waiting;
    this.mountedRev = this.deps.plugins.loadedRev;
    this.panel.scrollTop = 0;
    if (!tab) {
      this.panel.removeAttribute('aria-labelledby');
      if (waiting) this.panel.append(h('p', { class: 'bd-quadro__loading', role: 'status', text: tr('Carregando os plugins…') }));
      return;
    }
    this.mounted = tab;
    setAttr(this.panel, 'aria-labelledby', tabDomId(tab.id));
    this.panel.dataset.tab = tab.id;
    try {
      tab.mount(this.panel);
    } catch (err) {
      this.fail(tab, err);
    }
  }

  /** Uma aba que lança não derruba a tela: fica um aviso no lugar dela. */
  private fail(tab: BoardTab, err: unknown): void {
    console.error('[board] a aba falhou', tab.id, err);
    this.failed = true;
    this.panel.replaceChildren(emptyBox(tr('Esta aba falhou ao abrir: {0}', [err instanceof Error ? err.message : String(err)])));
  }

  private createTab(id: string): HTMLButtonElement {
    const label = h('span', { class: 'bd-tab__label' });
    const badge = h('span', { class: 'bd-count', hidden: true });
    const btn = h('button', { class: 'bd-tab', type: 'button', role: 'tab', attrs: { id: tabDomId(id), 'aria-controls': 'bd-tabpanel', 'aria-selected': 'false' }, tabIndex: -1 }, label, badge);
    btn.addEventListener('click', () => this.deps.openTab(id));
    this.tabRefs.set(btn, { label, badge });
    return btn;
  }

  private updateTab(btn: HTMLButtonElement, tab: BoardTab): void {
    const refs = this.tabRefs.get(btn)!;
    const on = this.mounted === tab;
    setText(refs.label, tab.label());
    setAttr(btn, 'aria-selected', String(on));
    btn.tabIndex = on ? 0 : -1;
    btn.classList.toggle('is-on', on);
    let badge: number | null = null;
    try {
      badge = tab.badge?.() ?? null;
    } catch {
      badge = null;
    }
    setText(refs.badge, badge ? String(badge) : '');
    setHidden(refs.badge, !badge);
  }

  /** Setas, Home e End andam pelas abas (e já trocam, como nas abas do sistema). */
  private onTabKey(ev: KeyboardEvent): void {
    const dir = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
    if (!dir && ev.key !== 'Home' && ev.key !== 'End') return;
    const n = this.tabs.length;
    if (!n) return;
    const i = Math.max(0, this.tabs.indexOf(this.mounted as BoardTab));
    const next = ev.key === 'Home' ? 0 : ev.key === 'End' ? n - 1 : (i + dir + n) % n;
    ev.preventDefault();
    ev.stopPropagation();
    const tab = this.tabs[next];
    this.deps.openTab(tab.id);
    // O foco acompanha a aba escolhida (o botão dela já existe).
    this.tabButtons.get(tab.id)?.focus();
  }
}

const tabDomId = (id: string): string => `bd-tab-${id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
