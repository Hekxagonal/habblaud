// Fork (Board): a aba "Merge requests": os meus MRs do GitLab e PRs do Azure DevOps (autor, revisor ou atribuído) com
// atividade na janela de dias do board.json, lidos de GET /api/board/merge-requests. Em cima ficam a busca, o filtro
// de status, os filtros dos plugins (com contador), fonte, repositório, papel, o "Agrupar por" e o sync dos MRs;
// embaixo, a ardósia com um grupo por coluna (por fonte, por repositório ou por status) e uma folha por MR. O clique
// numa folha abre os detalhes (?mr=<id>, board/mrs-detail.ts).
//
// A aba só conhece aberto / mergeado / fechado. O que um time acompanha além disso (a entrega de um PR mergeado, por
// exemplo) chega pelos pontos de plugin: `mrStatus` troca o status e decide se o MR ainda é pendente, `mrFilters`
// acrescenta filtros, `mrTags`, `mrFields` e `mrActions` acrescentam etiquetas, linhas e botões.
//
// Em tela estreita os grupos ficam um embaixo do outro e a aba inteira rola.
import './mrs.css';
import { tr } from '../../../shared/i18n';
import { h, KeyedList, setAttr, setHidden, setText } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { failedSources } from './api';
import { pixelFontSafe } from './labels';
import { MrCardView } from './mrs-card';
import { MrDetail } from './mrs-detail';
import {
  activeMrFilterCount,
  attentionCount,
  buildEntries,
  buildMrGroups,
  clearMrFilters,
  defaultMrFilters,
  failedSyncs,
  filterMrs,
  mrFilterOptions,
  pluginFilterCounts,
  repoKey,
  type MrEntry,
  type MrFilterOptions,
  type MrFilters,
  type MrGroup,
  type MrGroupBy,
  type MrStatusFilter,
} from './mrs-model';
import { MrsStore } from './mrs-store';
import { boardColor } from './palette';
import type { PluginMrFilterInfo } from './plugins';
import { BOARD_ICONS } from './sprites';
import { SyncControls } from './sync';
import type { BoardDeps, BoardTab } from './types';
import { button, emptyBox, openPicker, relTime, segmented, setButtonLabel, textInput, type PickGroup, type PickOption, type Segmented } from './ui';
import { TAB_MRS, TAB_SETTINGS } from './url';

/** De quanto em quanto tempo os textos de tempo ("há 2 h") são refeitos. */
const TIME_BUCKET_MS = 15_000;

type PickKey = 'source' | 'repo' | 'role';

interface PickRefs {
  btn: HTMLButtonElement;
  badge: HTMLElement;
}

interface GroupRefs {
  plate: HTMLElement;
  plateText: HTMLElement;
  count: HTMLElement;
  note: HTMLElement;
  hidden: HTMLButtonElement;
  sync: HTMLElement;
  empty: HTMLElement;
  cards: KeyedList<MrEntry>;
}

interface PluginFilterRefs {
  label: HTMLElement;
  count: HTMLElement;
}

interface EntriesCache {
  sig: string;
  entries: MrEntry[];
  byId: Map<string, MrEntry>;
}

export class MrsTab implements BoardTab {
  readonly id = TAB_MRS;
  private readonly el: HTMLElement;
  private readonly mrs: MrsStore;
  private readonly sync: SyncControls;
  private readonly detail: MrDetail;
  private readonly cardView: MrCardView;
  private readonly search: HTMLInputElement;
  private readonly status: Segmented<MrStatusFilter>;
  private readonly group: Segmented<MrGroupBy>;
  private readonly pluginFilters: KeyedList<PluginMrFilterInfo, HTMLButtonElement>;
  private readonly pluginFiltersEl: HTMLElement;
  private readonly pluginRefs = new WeakMap<HTMLElement, PluginFilterRefs>();
  private readonly picks: Record<PickKey, PickRefs>;
  private readonly count: HTMLElement;
  private readonly clearBtn: HTMLButtonElement;
  private readonly summary: HTMLElement;
  private readonly alerts: HTMLElement;
  private readonly notice: HTMLElement;
  private readonly wall: HTMLElement;
  private readonly groups: KeyedList<MrGroup>;
  private readonly groupRefs = new WeakMap<HTMLElement, GroupRefs>();
  /** Os filtros da aba (ficam na memória da página: valem enquanto ela estiver aberta). */
  private filters: MrFilters = defaultMrFilters();
  private mounted = false;
  private stamp = '';
  private noticeSig = '';
  private alertsSig = '';
  private entriesCache: EntriesCache | null = null;
  private options: { version: number; value: MrFilterOptions } | null = null;
  private counts: Record<string, number> = {};

  constructor(private readonly deps: BoardDeps) {
    this.mrs = new MrsStore(deps.store, () => deps.invalidate());
    this.sync = new SyncControls(deps, ['mrs']);
    this.detail = new MrDetail(deps, this.mrs, (id) => this.entries().byId.get(id));
    this.cardView = new MrCardView(deps, {
      open: (entry) => deps.openMr(entry.mr.id),
      filterByRepo: (entry) => {
        const key = repoKey(entry.mr);
        const only = this.filters.repo.length === 1 && this.filters.repo[0] === key;
        this.setFilters({ repo: only ? [] : [key] });
        deps.ui.announce(only ? tr('Filtro de repositório removido') : tr('Filtrando por {0}', [entry.mr.repo]));
      },
    });

    // --- busca, status e filtros dos plugins
    this.search = textInput({ type: 'search', placeholder: tr('Buscar título, ref, repositório, branch, pessoa…'), label: tr('Buscar merge requests') });
    this.search.classList.add('bd-filter__search-input');
    this.search.addEventListener('input', () => this.setFilters({ q: this.search.value }));
    const searchIcon = h('span', { class: 'bd-filter__search-icon', attrs: { 'aria-hidden': 'true' } });
    searchIcon.innerHTML = ICONS.search;

    this.status = segmented<MrStatusFilter>(
      tr('Status'),
      [
        { value: 'pending', label: tr('Pendentes') },
        { value: 'open', label: tr('Abertos') },
        { value: 'merged', label: tr('Mergeados') },
        { value: 'closed', label: tr('Fechados') },
        { value: 'all', label: tr('Todos') },
      ],
      (status) => this.setFilters({ status }),
    );
    this.status.el.classList.add('bd-mrs__status');

    this.pluginFiltersEl = h('div', { class: 'bd-mrs__plugin-filters', role: 'group', hidden: true, attrs: { 'aria-label': tr('Filtros dos plugins') } });
    this.pluginFilters = new KeyedList<PluginMrFilterInfo, HTMLButtonElement>(this.pluginFiltersEl, {
      key: (f) => f.id,
      create: (f) => this.createPluginFilter(f.id),
      update: (el, f) => this.updatePluginFilter(el, f),
      animate: false,
    });

    // --- fonte, repositório e papel
    this.picks = {
      source: this.createPick('source', tr('Fonte')),
      repo: this.createPick('repo', tr('Repositório')),
      role: this.createPick('role', tr('Meu papel')),
    };

    this.group = segmented<MrGroupBy>(
      tr('Agrupar por'),
      [
        { value: 'source', label: tr('Fonte') },
        { value: 'repo', label: tr('Repositório') },
        { value: 'status', label: tr('Status') },
      ],
      (group) => this.setFilters({ group }),
    );
    this.count = h('span', { class: 'bd-filter__count', role: 'status' });
    this.clearBtn = button(tr('Limpar'), () => this.setFilters(clearMrFilters(this.filters)), { small: true, icon: ICONS.close });

    const filters = h(
      'div',
      { class: 'bd-filter bd-mrs__filter' },
      h('div', { class: 'bd-filter__row' }, h('label', { class: 'bd-filter__search' }, searchIcon, this.search), this.status.el, this.pluginFiltersEl),
      h(
        'div',
        { class: 'bd-filter__row bd-filter__row--view' },
        this.picks.source.btn,
        this.picks.repo.btn,
        this.picks.role.btn,
        h('div', { class: 'bd-filter__group' }, h('span', { class: 'bd-filter__label', text: tr('Agrupar por'), attrs: { 'aria-hidden': 'true' } }), this.group.el),
        h('span', { class: 'bd-filter__spacer' }),
        this.count,
        this.clearBtn,
      ),
    );

    this.summary = h('p', { class: 'bd-mrs__summary', hidden: true });
    this.alerts = h('div', { class: 'bd-mrs__alerts', hidden: true });
    this.notice = h('div', { class: 'bd-quadro__notice', hidden: true });

    const columns = h('div', { class: 'bd-columns bd-mrs__groups' });
    this.groups = new KeyedList<MrGroup>(columns, {
      key: (g) => g.key,
      create: () => this.createGroup(),
      update: (el, g) => this.updateGroup(el, g),
      animate: false,
    });
    this.wall = h('div', { class: 'bd-wall bd-mrs__wall', hidden: true }, columns);

    this.el = h('div', { class: 'bd-mrs' }, h('div', { class: 'bd-quadro__head bd-mrs__head' }, filters, this.sync.el), this.summary, this.alerts, this.notice, this.wall);
  }

  label(): string {
    return tr('Merge requests');
  }

  /** MRs que pedem atenção: os que um plugin marcou como pendentes (ex.: falta aprovar a entrega). */
  badge(): number | null {
    // A lista começa a ser lida quando a tela do quadro abre (o selo aparece mesmo com outra aba à mostra).
    this.mrs.track();
    return attentionCount(this.entries().entries) || null;
  }

  mount(root: HTMLElement): void {
    this.stamp = '';
    this.mounted = true;
    root.append(this.el);
    // A janela dos detalhes mora na raiz da tela, como as outras janelas.
    if (!this.detail.el.isConnected) this.deps.root.append(this.detail.el);
  }

  unmount(): void {
    this.mounted = false;
    this.detail.close();
    this.el.remove();
  }

  render(): void {
    if (!this.mounted) return;
    const { store, plugins, ui, url } = this.deps;
    const { mrs } = this;
    mrs.track();
    const now = ui.now();
    const stamp = [mrs.version, store.version, plugins.version, JSON.stringify(this.filters), ui.isNarrow(), this.deps.canWrite(), Math.floor(now / TIME_BUCKET_MS)].join('|');
    if (stamp !== this.stamp) {
      this.stamp = stamp;
      this.draw();
    }

    // Os detalhes seguem o endereço (?mr=<id>): um link direto abre, o Voltar fecha.
    const want = url.state.mr;
    if (want !== this.detail.openId) {
      if (want) this.detail.open(want);
      else this.detail.close();
    }
    this.detail.render();
  }

  // ---------------------------------------------------------------- dados

  /** A lista classificada (status do núcleo ou do plugin) e em ordem; refeita só quando os dados ou os plugins mudam. */
  private entries(): EntriesCache {
    const { plugins } = this.deps;
    const sig = `${this.mrs.version}|${plugins.version}`;
    if (!this.entriesCache || this.entriesCache.sig !== sig) {
      const entries = buildEntries(this.mrs.data?.mergeRequests ?? [], (mr) => plugins.mrStatus(mr));
      this.entriesCache = { sig, entries, byId: new Map(entries.map((e) => [e.mr.id, e])) };
    }
    return this.entriesCache;
  }

  private currentOptions(): MrFilterOptions {
    if (!this.options || this.options.version !== this.mrs.version) {
      this.options = { version: this.mrs.version, value: mrFilterOptions(this.mrs.data?.mergeRequests ?? []) };
    }
    return this.options.value;
  }

  private setFilters(patch: Partial<MrFilters>): void {
    this.filters = { ...this.filters, ...patch };
    this.deps.invalidate();
  }

  // ---------------------------------------------------------------- desenho

  private draw(): void {
    const { plugins } = this.deps;
    const { mrs } = this;
    const data = mrs.data;
    const { entries } = this.entries();

    // Um filtro de plugin que saiu (plugin desligado) não pode continuar filtrando escondido.
    const pluginFilters = plugins.mrFilters();
    const known = new Set(pluginFilters.map((p) => p.id));
    if (plugins.ready && this.filters.plugin.some((id) => !known.has(id))) this.filters = { ...this.filters, plugin: this.filters.plugin.filter((id) => known.has(id)) };
    const f = this.filters;

    const shown = filterMrs(entries, f, pluginFilters);
    const candidates = filterMrs(entries, f, pluginFilters, { status: true });
    this.counts = pluginFilterCounts(entries, f, pluginFilters);

    // --- cabeçalho
    this.sync.render();
    if (this.search.value !== f.q && document.activeElement !== this.search) this.search.value = f.q;
    this.status.set(f.status);
    this.group.set(f.group);
    this.pluginFilters.sync(pluginFilters);
    setHidden(this.pluginFiltersEl, pluginFilters.length === 0);
    const options = this.currentOptions();
    this.updatePick('source', options.source.length > 1);
    this.updatePick('repo', options.repo.reduce((n, g) => n + g.options.length, 0) > 1);
    this.updatePick('role', options.role.length > 1);
    const total = entries.length;
    setText(this.count, !data ? '' : shown.length === total ? (total === 1 ? tr('1 MR') : tr('{0} MRs', [total])) : tr('{0} de {1} MRs', [shown.length, total]));
    const active = activeMrFilterCount(f);
    setHidden(this.clearBtn, active === 0);
    setButtonLabel(this.clearBtn, tr('Limpar ({0})', [active]));

    // --- resumo: a janela de dias, quantos abertos e quantos esperam algo depois do merge
    const open = entries.filter((e) => e.mr.status === 'open').length;
    const waiting = entries.filter((e) => e.bucket === 'waiting').length;
    const parts = data
      ? [
          tr('Meus MRs e PRs (autor, revisor ou atribuído) com atividade nos últimos {0} dias', [data.days]),
          open === 1 ? tr('1 aberto') : tr('{0} abertos', [open]),
          ...(waiting ? [waiting === 1 ? tr('1 pendente depois do merge') : tr('{0} pendentes depois do merge', [waiting])] : []),
        ]
      : [];
    setText(this.summary, parts.join(' · '));
    setHidden(this.summary, parts.length === 0);

    this.renderAlerts();
    const groups = data ? buildMrGroups(shown, candidates, f.group, data.syncs) : [];
    const kind = this.renderNotice(shown.length, total, groups.length);

    // --- a ardósia
    setHidden(this.wall, kind !== '');
    this.groups.sync(kind === '' ? groups : []);
  }

  /** O que não pode passar batido: a lista desatualizada e as origens cujo sync de MRs falhou. */
  private renderAlerts(): void {
    const { mrs } = this;
    const failed = failedSyncs(mrs.data?.syncs ?? []);
    const stale = mrs.data && mrs.error ? mrs.error : '';
    const sig = JSON.stringify([failed, stale]);
    if (sig === this.alertsSig) return;
    this.alertsSig = sig;
    const hadFocus = this.alerts.contains(document.activeElement);
    const banners: HTMLElement[] = [];
    if (stale) {
      const retry = button(tr('Tentar de novo'), () => void mrs.refresh(), { small: true, icon: BOARD_ICONS.sync });
      banners.push(h('div', { class: 'bd-banner', role: 'alert' }, h('span', { text: tr('Não deu para atualizar os merge requests ({0}). Mostrando os últimos lidos.', [stale]) }), retry));
    }
    for (const s of failed) {
      banners.push(h('div', { class: 'bd-banner', role: 'alert' }, h('span', { text: tr('O sync dos MRs falhou em {0}: {1}', [s.label, s.error || tr('erro desconhecido')]) })));
    }
    this.alerts.replaceChildren(...banners);
    setHidden(this.alerts, banners.length === 0);
    if (hadFocus) (this.alerts.querySelector<HTMLElement>('button') ?? this.search).focus({ preventScroll: true });
  }

  /**
   * O aviso no lugar da lista: carregando, erro, nada configurado ou nunca sincronizado ("setup"), nada na janela de
   * dias ("none"), nada com os filtros ("filtered") ou só finalizados ("quiet"). Devolve o tipo ("" = há lista).
   */
  private renderNotice(shown: number, total: number, groups: number): string {
    const { store } = this.deps;
    const { mrs } = this;
    const data = mrs.data;
    const mrsSource = store.syncStatus?.sources.find((s) => s.id === 'mrs');
    // O servidor diz "não configurado" quando o board.json não tem Azure nem GitLab.
    const notConfigured = /não configurado/i.test(mrsSource?.last?.note ?? '');
    const neverSynced = !!data && data.syncs.length === 0;
    const filters = activeMrFilterCount(this.filters);
    const kind = !data ? (mrs.error ? 'error' : 'loading') : total === 0 ? (neverSynced ? 'setup' : 'none') : shown === 0 && filters > 0 ? 'filtered' : shown === 0 && groups === 0 ? 'quiet' : '';
    const busy = mrs.syncing || store.syncing;
    const sig = [kind, mrs.error ?? '', notConfigured, busy, data?.days ?? '', this.deps.canWrite()].join('|');
    if (sig === this.noticeSig) return kind;
    this.noticeSig = sig;
    const hadFocus = this.notice.contains(document.activeElement);
    const syncNow = (): HTMLButtonElement => {
      const btn = button(busy ? tr('Sincronizando…') : tr('Sincronizar os MRs'), () => void this.syncNow(), { icon: BOARD_ICONS.sync });
      btn.disabled = busy;
      return btn;
    };
    let content: HTMLElement | null = null;
    switch (kind) {
      case 'loading':
        content = h('p', { class: 'bd-quadro__loading', role: 'status', text: tr('Carregando os merge requests…') });
        break;
      case 'error':
        content = emptyBox(tr('Não deu para ler os merge requests: {0}', [mrs.error ?? '']), button(tr('Tentar de novo'), () => void mrs.refresh(), { icon: BOARD_ICONS.sync }));
        break;
      case 'setup':
        content = notConfigured
          ? emptyBox(
              tr('Nenhuma fonte configurada. Os merge requests vêm do GitLab e os pull requests do Azure DevOps, pelas fontes do arquivo ~/.habblaud/board.json.'),
              button(tr('Abrir Configurações'), () => this.deps.openTab(TAB_SETTINGS), { primary: true }),
            )
          : emptyBox(
              tr('Os merge requests ainda não foram sincronizados. Eles vêm do GitLab e do Azure DevOps, pelas fontes do arquivo ~/.habblaud/board.json.'),
              syncNow(),
              button(tr('Abrir Configurações'), () => this.deps.openTab(TAB_SETTINGS)),
            );
        break;
      case 'none':
        content = emptyBox(tr('Nenhum MR ou PR seu com atividade nos últimos {0} dias.', [data?.days ?? 0]), syncNow());
        break;
      case 'filtered':
        content = emptyBox(tr('Nenhum merge request com esses filtros.'), button(tr('Limpar filtros'), () => this.setFilters(clearMrFilters(this.filters)), { icon: ICONS.close }));
        break;
      case 'quiet':
        content = emptyBox(tr('Nada aberto ou pendente.'), button(tr('Mostrar os finalizados'), () => this.setFilters({ status: 'all' })));
        break;
    }
    this.notice.replaceChildren(...(content ? [content] : []));
    setHidden(this.notice, !content);
    // O botão que tinha o foco saiu com o aviso: o foco fica na aba, não perdido na página.
    if (hadFocus) (this.notice.querySelector<HTMLElement>('button:not(:disabled)') ?? this.search).focus({ preventScroll: true });
    return kind;
  }

  /** Sincroniza só os MRs (o botão dos avisos; o do cabeçalho é o SyncControls). */
  private async syncNow(): Promise<void> {
    const { store } = this.deps;
    if (store.syncing) return;
    try {
      const result = await store.sync(['mrs']);
      const failed = failedSources(result)[0];
      if (failed) this.deps.toast('warn', tr('O sync dos MRs falhou: {0}', [failed.error ?? tr('erro desconhecido')]));
      else this.deps.toast('success', tr('MRs sincronizados'));
    } catch (err) {
      this.deps.toast('warn', tr('Falha ao sincronizar: {0}', [(err as Error).message]));
    }
  }

  // ---------------------------------------------------------------- filtros dos plugins

  private createPluginFilter(id: string): HTMLButtonElement {
    const label = h('span', { class: 'bd-btn__label' });
    const count = h('span', { class: 'bd-count', hidden: true });
    const el = h('button', { class: 'bd-btn bd-btn--sm bd-mrs__pfilter', type: 'button', attrs: { 'aria-pressed': 'false' } }, label, count);
    el.addEventListener('click', () => {
      const on = this.filters.plugin.includes(id);
      this.setFilters({ plugin: on ? this.filters.plugin.filter((x) => x !== id) : [...this.filters.plugin, id] });
    });
    this.pluginRefs.set(el, { label, count });
    return el;
  }

  private updatePluginFilter(el: HTMLButtonElement, f: PluginMrFilterInfo): void {
    const refs = this.pluginRefs.get(el)!;
    const on = this.filters.plugin.includes(f.id);
    const n = this.counts[f.id] ?? 0;
    setText(refs.label, f.label);
    setText(refs.count, String(n));
    setHidden(refs.count, !f.count);
    refs.count.classList.toggle('is-zero', n === 0);
    setAttr(el, 'aria-pressed', String(on));
    el.classList.toggle('is-on', on);
    setAttr(el, 'aria-label', f.count ? tr('Filtro {0} ({1})', [f.label, n]) : tr('Filtro {0}', [f.label]));
  }

  // ---------------------------------------------------------------- fonte, repositório e papel

  private createPick(key: PickKey, label: string): PickRefs {
    const badge = h('span', { class: 'bd-count', hidden: true });
    const btn = button(label, () => this.openPick(key, label), { small: true, icon: BOARD_ICONS.filter, class: 'bd-mrs__pick' });
    btn.setAttribute('aria-haspopup', 'listbox');
    btn.setAttribute('aria-expanded', 'false');
    btn.append(badge);
    return { btn, badge };
  }

  private updatePick(key: PickKey, useful: boolean): void {
    const { btn, badge } = this.picks[key];
    const n = this.filters[key].length;
    // Com uma opção só (uma fonte, um repositório) o filtro não tem o que fazer: some, a não ser que esteja ligado.
    setHidden(btn, !useful && n === 0);
    setText(badge, String(n));
    setHidden(badge, n === 0);
    btn.classList.toggle('is-on', n > 0);
  }

  private openPick(key: PickKey, label: string): void {
    const o = this.currentOptions();
    const source: { options?: PickOption[]; groups?: PickGroup[] } = key === 'repo' ? { groups: o.repo } : { options: o[key] };
    openPicker(this.picks[key].btn, {
      ...source,
      selected: this.filters[key],
      multiple: true,
      label,
      clearLabel: tr('Limpar'),
      emptyText: tr('Nenhuma opção nos MRs de agora'),
      align: 'start',
      onChange: (next) => this.setFilters({ [key]: next } as Partial<MrFilters>),
    });
  }

  // ---------------------------------------------------------------- grupos

  private createGroup(): HTMLElement {
    const plateText = h('span', { class: 'bd-plate__text' });
    const plate = h('h3', { class: 'bd-plate' }, plateText);
    const count = h('span', { class: 'bd-col__count' });
    const note = h('span', { class: 'bd-col__note', hidden: true });
    const hidden = h('button', { class: 'bd-mrs__hidden', type: 'button', hidden: true, on: { click: () => this.setFilters({ status: 'all' }) } });
    const sync = h('span', { class: 'bd-mrs__sync', hidden: true });
    const list = h('div', { class: 'bd-col__cards bd-mrs__cards' });
    const empty = h('p', { class: 'bd-col__empty', hidden: true });
    const el = h('section', { class: 'bd-col bd-mrs__group' }, h('header', { class: 'bd-col__head bd-mrs__group-head' }, plate, count, note, hidden, sync), h('div', { class: 'bd-col__body' }, list, empty));
    const cards = new KeyedList<MrEntry>(list, {
      key: (e) => e.mr.id,
      create: () => this.cardView.create(),
      update: (cardEl, e) => this.cardView.update(cardEl, e),
    });
    this.groupRefs.set(el, { plate, plateText, count, note, hidden, sync, empty, cards });
    return el;
  }

  private updateGroup(el: HTMLElement, g: MrGroup): void {
    const refs = this.groupRefs.get(el)!;
    const now = this.deps.ui.now();
    // Na fonte de pixels a placa vai em minúsculas; nome com dígito (ou "C" maiúsculo) fica na fonte comum.
    setText(refs.plateText, g.title);
    refs.plate.classList.toggle('is-plain', !pixelFontSafe(g.title.toLowerCase()));
    const n = g.entries.length;
    refs.count.className = g.color ? `bd-col__count is-colored bd-tag--${boardColor(g.color)}` : 'bd-col__count';
    setText(refs.count, String(n));
    setAttr(refs.count, 'aria-label', n === 1 ? tr('1 MR') : tr('{0} MRs', [n]));
    setAttr(el, 'aria-label', n === 1 ? tr('{0}: 1 MR', [g.title]) : tr('{0}: {1} MRs', [g.title, n]));

    // "2 abertos" só diz algo quando o grupo mistura abertos com outros.
    const openNote = g.open > 0 && g.open < n ? (g.open === 1 ? tr('1 aberto') : tr('{0} abertos', [g.open])) : '';
    setText(refs.note, openNote);
    setHidden(refs.note, !openNote);

    const hiddenText = this.filters.status === 'pending' && g.hidden > 0 ? (g.hidden === 1 ? tr('+1 finalizado oculto') : tr('+{0} finalizados ocultos', [g.hidden])) : '';
    setText(refs.hidden, hiddenText);
    setAttr(refs.hidden, 'title', hiddenText ? tr('Mostrar também os mergeados e os fechados') : null);
    setHidden(refs.hidden, !hiddenText);

    // O sync da origem (grupos por fonte): quando deu certo pela última vez, ou que falhou (o erro está no aviso).
    const failed = g.sync?.last.ok === false;
    const syncText = !g.sync ? '' : failed ? tr('sync falhou') : g.sync.lastOkAt ? tr('sync {0}', [relTime(g.sync.lastOkAt, now)]) : tr('sync: nunca');
    setText(refs.sync, syncText);
    setAttr(refs.sync, 'title', failed ? (g.sync?.last.error ?? null) : null);
    refs.sync.classList.toggle('is-failed', failed);
    setHidden(refs.sync, !syncText);

    refs.cards.sync(g.entries);
    setText(refs.empty, g.hidden > 0 ? tr('Nada aberto ou pendente') : tr('Nenhum MR'));
    setHidden(refs.empty, n > 0);
  }
}
