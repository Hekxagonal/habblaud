// Fork (Board): a aba "Configurações" do quadro: o estado do board.json e das fontes, o sync automático e os
// intervalos (os do núcleo e os dos plugins), o mapa "estado na fonte -> coluna", as opções de status local, as
// regras de pasta do código, os cards ocultos, os plugins e o armazenamento (limpeza manual e compactação).
//
// Os dados vêm de GET /settings, /items?hidden=1, /plugins e /storage, e são relidos quando o `rev` do quadro sobe.
// Cada seção tem o próprio rascunho, e uma barra fixa embaixo salva (ou descarta) todos de uma vez: o que foi mexido
// e ainda não salvo fica na tela mesmo que os dados cheguem de novo. Digitar não refaz a seção (o cursor fica onde está): só os botões de salvar e os avisos são acertados.
// A página é longa: cada seção abre e fecha pela plaquinha dela (o que está aberto fica guardado no navegador) e a
// busca do topo mostra só as seções que têm o texto procurado, já abertas.
// Sem `canWrite()` (pelo celular) tudo aparece só para leitura. As regras puras estão em board/settings-model.ts.
import { intlLocale, tr } from '../../../shared/i18n';
import {
  BOARD_COLORS,
  CLEANUP_KINDS,
  SOURCE_STATUSES,
  type BoardCard,
  type BoardPluginInfo,
  type BoardSettingsResponse,
  type BoardSettingsUpdate,
  type BoardStorageResponse,
  type CleanupItem,
  type CleanupKind,
  type LocalStatusOption,
  type RepoRule,
  type SourceStatus,
} from '../../../shared/board';
import { h } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { idleDone } from './filters';
import { displaySourceState, pixelFontSafe, sourceLabel, statusLabel } from './labels';
import { Part, type Built } from './part';
import './settings.css';
import {
  addStatusRow,
  candidateRepos,
  draftSeconds,
  filterCandidates,
  sectionMatches,
  formatBytes,
  intervalDraft,
  intervalError,
  isRegexRule,
  LOCAL_LABEL_MAX,
  localOptionErrors,
  localOptionsPayload,
  mergeStatusRows,
  moveItem,
  nextColor,
  removeStatusRow,
  ruleError,
  RULE_MATCH_MAX,
  rulesPayload,
  sameJson,
  selectedIds,
  setStatusRow,
  statusKey,
  statusMapDirty,
  statusMapPayload,
  unmappedRows,
  type IntervalDraft,
  type IntervalUnit,
  type MapSource,
  type StatusDraft,
} from './settings-model';
import { BOARD_ICONS } from './sprites';
import type { BoardDeps, BoardTab } from './types';
import { button, checkbox, confirmDialog, dateOnly, dateTime, iconBtn, popoverOpen, selectField, setButtonLabel, tag, textInput, type PickOption } from './ui';
import { TAB_SETTINGS } from './url';

/** Espera antes de reler depois que o `rev` sobe (um sync mexe no banco várias vezes seguidas). */
const RELOAD_DEBOUNCE_MS = 600;

type Section = 'sync' | 'status' | 'options' | 'repos' | 'mrWrite' | 'hidden' | 'storage';

const msg = (err: unknown): string => (err instanceof Error && err.message ? err.message : String(err));

/** O título de uma seção: a plaquinha é o botão que abre e fecha a seção (o clique é tratado em `SettingsTab`). */
function heading(label: string, ...extra: Built[]): HTMLElement {
  const safe = pixelFontSafe(label.toLowerCase());
  const toggle = h(
    'button',
    { class: 'bd-cfg__toggle', type: 'button', attrs: { 'data-focus': 'sec-toggle', 'aria-expanded': 'true' } },
    h('span', { class: 'bd-cfg__chev', attrs: { 'aria-hidden': 'true' } }),
    h('span', { class: `bd-plate bd-cfg__plate${safe ? '' : ' is-plain'}`, text: label }),
  );
  return h('div', { class: 'bd-cfg__head' }, h('h2', { class: 'bd-cfg__h' }, toggle), ...extra.filter((n): n is Node => !!n));
}

/** Onde o navegador guarda as seções abertas. */
const OPEN_KEY = 'habblaud.board.settings.open';

function readOpen(): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]');
    return new Set(Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

const para = (text: string, cls = 'bd-cfg__muted'): HTMLElement => h('p', { class: cls, text });

function notice(kind: 'warn' | 'info', text: string, action?: Built): HTMLElement {
  const icon = h('span', { class: 'bd-cfg-note__icon', attrs: { 'aria-hidden': 'true' } });
  icon.innerHTML = kind === 'warn' ? ICONS.warn : BOARD_ICONS.note;
  return h('div', { class: `bd-cfg-note bd-cfg-note--${kind}`, role: 'note' }, icon, h('p', { class: 'bd-cfg-note__text', text }), action || null);
}

function colorLabel(color: string): string {
  switch (color) {
    case 'red':
      return tr('Vermelho');
    case 'orange':
      return tr('Laranja');
    case 'gold':
      return tr('Amarelo');
    case 'green':
      return tr('Verde');
    case 'cyan':
      return tr('Ciano');
    case 'blue':
      return tr('Azul');
    case 'purple':
      return tr('Roxo');
    case 'magenta':
      return tr('Magenta');
    default:
      return tr('Cinza');
  }
}

function unitLabel(unit: IntervalUnit): string {
  switch (unit) {
    case 'd':
      return tr('dias');
    case 'h':
      return tr('horas');
    default:
      return tr('minutos');
  }
}

/** "5 horas", "10 minutos": um intervalo em segundos, na maior unidade inteira. */
function durationText(seconds: number): string {
  const d = intervalDraft(seconds);
  const one = d.value === '1';
  const n = d.value.replace('.', ',');
  switch (d.unit) {
    case 'd':
      return one ? tr('1 dia') : tr('{0} dias', [n]);
    case 'h':
      return one ? tr('1 hora') : tr('{0} horas', [n]);
    default:
      return one ? tr('1 minuto') : tr('{0} minutos', [n]);
  }
}

function ruleSourceLabel(source: RepoRule['source']): string {
  return source === 'any' ? tr('Qualquer fonte') : sourceLabel(source);
}

function kindTitle(kind: CleanupKind): string {
  switch (kind) {
    case 'cards':
      return tr('Cards fora do sync');
    case 'mrs':
      return tr('MRs fechados antigos');
    default:
      return tr('Cards locais antigos');
  }
}

interface SaveBar {
  el: HTMLElement;
  /** Acerta os botões e o aviso com o estado de agora (chamado a cada tecla). */
  sync(): void;
}

/** O que uma seção tem para salvar. */
interface Check {
  dirty: boolean;
  problem: string | null;
  update: BoardSettingsUpdate;
}

/** As seções que a barra de baixo salva. */
const DRAFT_SECTIONS = ['sync', 'status', 'options', 'repos'] as const;

export class SettingsTab implements BoardTab {
  readonly id = TAB_SETTINGS;
  private el: HTMLElement | null = null;

  private data: BoardSettingsResponse | null = null;
  private error: string | null = null;
  private loading = false;
  private storage: { data: BoardStorageResponse | null; error: string | null } = { data: null, error: null };
  private hidden: { cards: BoardCard[] | null; error: string | null } = { cards: null, error: null };

  // Os rascunhos (null = igual ao servidor).
  private syncDraft: { autoSync: boolean; intervals: Record<string, IntervalDraft> } | null = null;
  private statusDraft: StatusDraft[] | null = null;
  private optionsDraft: LocalStatusOption[] | null = null;
  private rulesDraft: RepoRule[] | null = null;
  /** O estado novo que está sendo digitado no mapa de status. */
  private newState: { source: MapSource; state: string; status: SourceStatus } = { source: 'azure', state: '', status: 'todo' };
  private addError: string | null = null;
  /** Limpeza: os marcados e o filtro de cada tipo. */
  private selected: Record<CleanupKind, Set<string>> = { cards: new Set(), mrs: new Set(), localCards: new Set() };
  private filters: Record<CleanupKind, { source: string; repo: string }> = { cards: { source: '', repo: '' }, mrs: { source: '', repo: '' }, localCards: { source: '', repo: '' } };

  private busy = new Set<string>();
  /** Sobe quando a seção muda de forma (linha a mais, a menos, trocada de lugar): entra na assinatura dela. */
  private revs: Record<Section, number> = { sync: 0, status: 0, options: 0, repos: 0, mrWrite: 0, hidden: 0, storage: 0 };
  private bar: SaveBar | null = null;
  /** As seções abertas (as outras mostram só a plaquinha), a busca e as que foram fechadas no meio de uma busca. */
  private open = readOpen();
  private query = '';
  private closedInSearch = new Set<string>();
  private tools: { el: HTMLElement; all: HTMLButtonElement; empty: HTMLElement } | null = null;
  private lastRev: number | null = null;
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  private loadSeq = 0;

  private readonly pConfig = new Part('bd-cfg__sec');
  private readonly pSync = new Part('bd-cfg__sec');
  private readonly pStatus = new Part('bd-cfg__sec');
  private readonly pOptions = new Part('bd-cfg__sec');
  private readonly pRepos = new Part('bd-cfg__sec');
  private readonly pMrWrite = new Part('bd-cfg__sec');
  private readonly pHidden = new Part('bd-cfg__sec');
  private readonly pPlugins = new Part('bd-cfg__sec');
  private readonly pStorage = new Part('bd-cfg__sec');
  private readonly intro = new Part('bd-cfg__intro', 'div');

  /** O bloco de cada seção que tem ações. */
  private readonly parts: Record<Section, Part> = { sync: this.pSync, status: this.pStatus, options: this.pOptions, repos: this.pRepos, mrWrite: this.pMrWrite, hidden: this.pHidden, storage: this.pStorage };

  /** Todas as seções, na ordem da tela. */
  private readonly sections: Record<string, Part> = {
    config: this.pConfig,
    sync: this.pSync,
    status: this.pStatus,
    options: this.pOptions,
    repos: this.pRepos,
    mrWrite: this.pMrWrite,
    hidden: this.pHidden,
    plugins: this.pPlugins,
    storage: this.pStorage,
  };

  constructor(protected readonly deps: BoardDeps) {}

  // ---------------------------------------------------------------- busca e seções que abrem e fecham

  private buildTools(): NonNullable<SettingsTab['tools']> {
    const search = textInput({ type: 'search', placeholder: tr('Buscar nas configurações…'), label: tr('Buscar nas configurações') });
    search.classList.add('bd-cfg__search');
    search.value = this.query;
    search.addEventListener('input', () => {
      this.query = search.value;
      this.closedInSearch.clear();
      this.applyFold();
    });
    const all = button('', () => this.toggleAll(), { small: true });
    const empty = h('p', { class: 'bd-cfg__muted', role: 'status', hidden: true });
    return { el: h('div', { class: 'bd-cfg__tools' }, search, all), all, empty };
  }

  private saveOpen(): void {
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify([...this.open]));
    } catch {
      // Sem armazenamento (modo privado): vale só enquanto a página está aberta.
    }
  }

  private toggleSection(key: string): void {
    if (this.query.trim()) {
      // Na busca as seções achadas vêm abertas; fechar uma vale só para esta busca.
      if (!this.closedInSearch.delete(key)) this.closedInSearch.add(key);
    } else {
      if (!this.open.delete(key)) this.open.add(key);
      this.saveOpen();
    }
    this.applyFold();
  }

  private toggleAll(): void {
    const keys = Object.keys(this.sections);
    if (this.query.trim()) {
      if (this.closedInSearch.size) this.closedInSearch.clear();
      else for (const k of keys) this.closedInSearch.add(k);
    } else {
      this.open = keys.every((k) => this.open.has(k)) ? new Set() : new Set(keys);
      this.saveOpen();
    }
    this.applyFold();
  }

  /** Acerta o que cada seção mostra: fechada (só a plaquinha), aberta, ou fora da busca. Barato: roda a cada redesenho. */
  private applyFold(): void {
    if (!this.tools) return;
    const searching = !!this.query.trim();
    let shown = 0;
    let closed = 0;
    for (const [key, part] of Object.entries(this.sections)) {
      const el = part.el;
      let match = true;
      if (searching) {
        // O que está escrito na seção e o que está digitado nos campos dela.
        const values = [...el.querySelectorAll<HTMLInputElement>('input:not([type="checkbox"])')].map((i) => i.value);
        match = sectionMatches(`${el.textContent ?? ''} ${values.join(' ')}`, this.query);
      }
      const collapsed = searching ? this.closedInSearch.has(key) : !this.open.has(key);
      el.classList.toggle('is-filtered', !match);
      el.classList.toggle('is-collapsed', collapsed);
      el.querySelector('.bd-cfg__toggle')?.setAttribute('aria-expanded', String(!collapsed));
      if (match && !el.hidden) {
        shown++;
        if (collapsed) closed++;
      }
    }
    const label = shown > 0 && closed === 0 ? tr('Fechar todas') : tr('Abrir todas');
    if (this.tools.all.textContent !== label) setButtonLabel(this.tools.all, label);
    this.tools.all.disabled = shown === 0;
    const none = searching && shown === 0 && !!this.data;
    this.tools.empty.hidden = !none;
    if (none) this.tools.empty.textContent = tr('Nenhuma seção tem "{0}".', [this.query.trim()]);
  }

  label(): string {
    return tr('Configurações');
  }

  mount(root: HTMLElement): void {
    for (const p of [this.intro, ...Object.values(this.sections)]) p.reset();
    for (const [key, p] of Object.entries(this.sections)) p.el.dataset.sec = key;
    this.tools = this.buildTools();
    this.el = h('div', { class: 'bd-cfg' }, h('div', { class: 'bd-cfg__col' }, this.tools.el, this.intro.el, ...Object.values(this.sections).map((p) => p.el), this.tools.empty), (this.bar = this.saveBar()).el);
    // As plaquinhas são refeitas com as seções: um ouvinte só, na aba.
    this.el.addEventListener('click', (ev) => {
      const key = (ev.target as HTMLElement).closest?.('.bd-cfg__toggle')?.closest<HTMLElement>('.bd-cfg__sec')?.dataset.sec;
      if (key) this.toggleSection(key);
    });
    root.append(this.el);
    this.lastRev = this.deps.store.summary?.rev ?? null;
    void this.load();
  }

  unmount(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
    this.loadSeq++;
    this.loading = false;
    this.el?.remove();
    this.el = null;
    this.bar = null;
    this.tools = null;
  }

  // ---------------------------------------------------------------- dados

  /** Lê tudo de novo. Cada pedaço falha sozinho (ex.: pelo celular o armazenamento não é servido). */
  private async load(): Promise<void> {
    const seq = ++this.loadSeq;
    const { api } = this.deps;
    this.loading = true;
    this.deps.invalidate();
    const mine = () => seq === this.loadSeq && this.el !== null;
    const settings = api.settings().then(
      (data) => {
        if (!mine()) return;
        this.data = data;
        this.error = null;
        if (this.statusDraft) this.statusDraft = mergeStatusRows(this.statusDraft, data.statusRows);
      },
      (err: unknown) => {
        if (mine()) this.error = msg(err);
      },
    );
    const hidden = api.hiddenItems().then(
      (res) => {
        if (mine()) this.hidden = { cards: res.cards, error: null };
      },
      (err: unknown) => {
        if (mine()) this.hidden = { cards: this.hidden.cards, error: msg(err) };
      },
    );
    const storage = this.deps.canWrite()
      ? api.storage().then(
          (data) => {
            if (!mine()) return;
            this.storage = { data: data as unknown as BoardStorageResponse, error: null };
            // O que saiu da lista de candidatos sai da seleção.
            for (const kind of CLEANUP_KINDS) {
              const ids = new Set((this.storage.data?.candidates?.[kind] ?? []).map((c) => c.id));
              for (const id of [...this.selected[kind]]) if (!ids.has(id)) this.selected[kind].delete(id);
            }
          },
          (err: unknown) => {
            if (mine()) this.storage = { data: this.storage.data, error: msg(err) };
          },
        )
      : Promise.resolve();
    await Promise.all([settings, hidden, storage]);
    if (!mine()) return;
    this.loading = false;
    this.deps.invalidate();
  }

  private bump(section: Section): void {
    this.revs[section]++;
    this.deps.invalidate();
  }

  /** Roda uma ação de uma seção: marca como ocupada, avisa o resultado e redesenha. */
  private async run(section: Section, key: string, action: () => Promise<string | void>): Promise<boolean> {
    if (this.busy.has(key)) return false;
    const active = document.activeElement;
    const focus = active instanceof HTMLElement ? active.dataset.focus : undefined;
    this.busy.add(key);
    this.bump(section);
    try {
      const done = await action();
      if (done) this.deps.toast('info', done);
      return true;
    } catch (err) {
      this.deps.toast('warn', msg(err));
      return false;
    } finally {
      this.busy.delete(key);
      // O botão fica desligado durante a ação e perde o foco: devolve a ele (se ainda existir) quando termina.
      if (focus && (!document.activeElement || document.activeElement === document.body)) this.parts[section].focusNext = focus;
      this.bump(section);
    }
  }

  /** O que está mexido e ainda não salvo, de todas as seções juntas. */
  private pending(): Check {
    const d = this.data;
    const all: Check = { dirty: false, problem: null, update: {} };
    if (!d) return all;
    for (const c of [this.syncCheck(d), this.statusCheck(d), this.optionsCheck(d), this.rulesCheck(d)]) {
      if (!c.dirty) continue;
      all.dirty = true;
      all.problem ??= c.problem;
      Object.assign(all.update, c.update);
    }
    return all;
  }

  private drafts(): Record<(typeof DRAFT_SECTIONS)[number], string> {
    return { sync: JSON.stringify(this.syncDraft), status: JSON.stringify(this.statusDraft), options: JSON.stringify(this.optionsDraft), repos: JSON.stringify(this.rulesDraft) };
  }

  private dropDraft(section: (typeof DRAFT_SECTIONS)[number]): void {
    if (section === 'sync') this.syncDraft = null;
    else if (section === 'status') this.statusDraft = null;
    else if (section === 'options') this.optionsDraft = null;
    else this.rulesDraft = null;
  }

  /** Salva tudo o que mudou num pedido só (PUT /settings) e fica com a resposta como o estado novo. */
  private async saveAll(): Promise<void> {
    const { dirty, problem, update } = this.pending();
    if (!dirty || problem || this.busy.has('save')) return;
    const sent = this.drafts();
    this.busy.add('save');
    this.bar?.sync();
    try {
      this.data = await this.deps.api.saveSettings(update);
      // O que foi mexido enquanto salvava continua no rascunho.
      const now = this.drafts();
      for (const s of DRAFT_SECTIONS) if (now[s] === sent[s]) this.dropDraft(s);
      this.deps.toast('info', tr('Configurações salvas.'));
      // As opções de status local e as colunas dos cards vêm com os cards: relê o quadro.
      void this.deps.store.refresh();
      void this.deps.store.refreshSync();
    } catch (err) {
      this.deps.toast('warn', msg(err));
    } finally {
      this.busy.delete('save');
      for (const s of DRAFT_SECTIONS) this.bump(s);
      this.bar?.sync();
    }
  }

  private discardAll(): void {
    this.addError = null;
    for (const s of DRAFT_SECTIONS) {
      this.dropDraft(s);
      this.bump(s);
    }
    this.bar?.sync();
  }

  /** A barra fixa embaixo da tela: salva ou descarta tudo o que mudou, com o aviso do que impede salvar. */
  private saveBar(): SaveBar {
    const save = button(tr('Salvar'), () => void this.saveAll(), { primary: true });
    const discard = button(tr('Descartar'), () => this.discardAll());
    const status = h('span', { class: 'bd-cfg__barmsg', role: 'status' });
    const el = h('div', { class: 'bd-cfg__bar', hidden: true }, h('div', { class: 'bd-cfg__barin' }, status, discard, save));
    const sync = () => {
      const s = this.pending();
      const busy = this.busy.has('save');
      el.hidden = !this.data || !this.deps.canWrite();
      save.disabled = !s.dirty || !!s.problem || busy;
      discard.disabled = !s.dirty || busy;
      const text = busy ? tr('Salvando…') : !s.dirty ? tr('Nada para salvar.') : (s.problem ?? tr('Há mudanças não salvas.'));
      if (status.textContent !== text) status.textContent = text;
      el.classList.toggle('is-dirty', s.dirty);
    };
    sync();
    return { el, sync };
  }

  /** Um botão de escolha (a lista da tela), sem o rótulo em cima: para as linhas das tabelas. */
  private pick(opts: { label: string; placeholder: string; options: readonly PickOption[]; value: string | null; focus: string; clearLabel?: string; search?: boolean; disabled?: boolean; onChange(value: string | null): void }): HTMLButtonElement {
    const field = selectField({
      label: opts.label,
      placeholder: opts.placeholder,
      clearLabel: opts.clearLabel,
      search: opts.search ?? 'auto',
      source: () => ({ options: opts.options }),
      value: () => (opts.value === null ? [] : [opts.value]),
      onChange: (v) => opts.onChange(v[0] ?? null),
    });
    field.button.dataset.focus = opts.focus;
    field.button.disabled = !!opts.disabled;
    return field.button;
  }

  // ---------------------------------------------------------------- desenho

  render(): void {
    if (!this.el) return;
    const rev = this.deps.store.summary?.rev ?? null;
    if (rev !== this.lastRev) {
      this.lastRev = rev;
      if (this.reloadTimer) clearTimeout(this.reloadTimer);
      this.reloadTimer = setTimeout(() => {
        this.reloadTimer = null;
        if (this.el) void this.load();
      }, RELOAD_DEBOUNCE_MS);
    }
    // Com uma lista aberta, refazer a seção tiraria o botão de baixo dela: espera fechar.
    if (popoverOpen()) return;
    const canWrite = this.deps.canWrite();
    const d = this.data;
    const busy = (s: Section) => [...this.busy].filter((k) => k === s || k.startsWith(`${s}:`)).sort();

    this.intro.draw([canWrite, this.error, !!d, this.loading && !d], () => {
      const out: Built[] = [];
      if (!canWrite) out.push(notice('info', tr('Só leitura por aqui: as configurações mudam na página do próprio computador.')));
      if (this.error) {
        const retry = button(tr('Tentar de novo'), () => void this.load(), { small: true });
        retry.dataset.focus = 'retry';
        out.push(notice('warn', tr('Não deu para ler as configurações: {0}', [this.error]), retry));
      } else if (!d) out.push(h('p', { class: 'bd-cfg__muted', role: 'status', text: tr('Carregando as configurações…') }));
      return out;
    });
    this.bar?.sync();
    if (!d) return this.applyFold();

    this.pConfig.draw([d.sources, d.configError, d.reposRoot], () => this.buildConfig(d));
    this.pSync.draw([d.autoSync, d.intervals, canWrite, busy('sync'), this.revs.sync], () => this.buildSync(d, canWrite));
    this.pStatus.draw([d.statusRows, d.sources, canWrite, busy('status'), this.revs.status], () => this.buildStatus(d, canWrite));
    this.pOptions.draw([d.localStatusOptions, canWrite, busy('options'), this.revs.options], () => this.buildOptions(d, canWrite));
    this.pRepos.draw([d.repoRules, d.repos, d.reposRoot, canWrite, busy('repos'), this.revs.repos], () => this.buildRepos(d, canWrite));
    this.pMrWrite.draw([d.mrWrite, canWrite, busy('mrWrite'), this.revs.mrWrite], () => this.buildMrWrite(d, canWrite));
    this.pHidden.draw([this.hidden, canWrite, busy('hidden'), this.revs.hidden], () => this.buildHidden(canWrite));
    const pluginErrors = [...this.deps.plugins.errors.entries()];
    this.pPlugins.draw([d.plugins, pluginErrors], () => this.buildPlugins(d.plugins, new Map(pluginErrors)));
    const idle = canWrite ? this.idleCards() : [];
    this.pStorage.draw([d.storage, this.storage, canWrite, busy('storage'), this.revs.storage, idle.map((c) => [c.id, c.title, c.sourceState, c.updatedAt])], () => this.buildStorage(d, canWrite, idle));
    this.applyFold();
  }

  // ---------------------------------------------------------------- fontes e board.json

  private buildConfig(d: BoardSettingsResponse): Built[] {
    const out: Built[] = [heading(tr('Fontes'))];
    if (d.configError) out.push(notice('warn', tr('O arquivo board.json tem um erro e não foi aplicado: o quadro segue com a configuração anterior. {0}', [d.configError])));
    if (d.sources.length) {
      const list = h('ul', { class: 'bd-cfg-tags', attrs: { 'aria-label': tr('Fontes configuradas') } });
      for (const s of d.sources) list.append(h('li', {}, tag({ text: s.label || `${sourceLabel(s.source)} · ${s.origin}`, color: s.source === 'azure' ? 'blue' : 'orange' })));
      out.push(list);
    } else out.push(para(tr('Nenhuma fonte configurada: o quadro só tem cards locais.')));
    out.push(para(tr('As fontes, os meus nomes em cada uma e os plugins ficam no arquivo ~/.habblaud/board.json. As credenciais não passam por aqui: quem entra no Azure DevOps e no GitLab são as CLIs az e glab.')));
    return out;
  }

  // ---------------------------------------------------------------- sync automático

  private syncState(d: BoardSettingsResponse): { autoSync: boolean; intervals: Record<string, IntervalDraft> } {
    return this.syncDraft ?? { autoSync: d.autoSync, intervals: Object.fromEntries(d.intervals.map((i) => [i.key, intervalDraft(i.seconds)])) };
  }

  private syncCheck(d: BoardSettingsResponse): Check {
    const s = this.syncState(d);
    const update: BoardSettingsUpdate = {};
    let problem: string | null = null;
    if (s.autoSync !== d.autoSync) update.autoSync = s.autoSync;
    const intervals: Record<string, number> = {};
    for (const info of d.intervals) {
      const draft = s.intervals[info.key];
      if (!draft) continue;
      const err = intervalError(draft, info);
      if (err) problem ??= err === 'number' ? tr('{0}: informe um número.', [info.label]) : tr('{0}: tem que ficar entre {1} e {2}.', [info.label, durationText(info.min), durationText(info.max)]);
      const seconds = draftSeconds(draft);
      if (seconds !== null && seconds !== info.seconds) intervals[info.key] = seconds;
    }
    if (Object.keys(intervals).length) update.intervals = intervals;
    const dirty = update.autoSync !== undefined || !!update.intervals || (!!this.syncDraft && !!problem);
    return { dirty, problem, update };
  }

  private buildSync(d: BoardSettingsResponse, canWrite: boolean): Built[] {
    const s = this.syncState(d);
    const edit = (): NonNullable<SettingsTab['syncDraft']> => (this.syncDraft ??= { autoSync: s.autoSync, intervals: { ...s.intervals } });
    const out: Built[] = [heading(tr('Sync automático'))];
    const auto = checkbox(tr('Sincronizar sozinho, de tempos em tempos'), (on) => {
      edit().autoSync = on;
      this.bar?.sync();
    });
    auto.set(s.autoSync);
    auto.input.disabled = !canWrite;
    auto.input.dataset.focus = 'sync-auto';
    out.push(auto.el);

    const list = h('div', { class: 'bd-cfg-rows' });
    for (const info of d.intervals) {
      const draft = s.intervals[info.key] ?? intervalDraft(info.seconds);
      const input = textInput({ label: tr('Intervalo de {0}', [info.label]) });
      input.classList.add('bd-cfg__num');
      input.inputMode = 'decimal';
      input.value = draft.value;
      input.disabled = !canWrite;
      input.dataset.focus = `sync-${info.key}`;
      input.addEventListener('input', () => {
        const cur = edit();
        cur.intervals[info.key] = { ...(cur.intervals[info.key] ?? draft), value: input.value };
        input.setAttribute('aria-invalid', String(!!intervalError(cur.intervals[info.key], info)));
        this.bar?.sync();
      });
      const unit = this.pick({
        label: tr('Unidade de {0}', [info.label]),
        placeholder: unitLabel(draft.unit),
        options: (['min', 'h', 'd'] as const).map((u) => ({ value: u, label: unitLabel(u) })),
        value: draft.unit,
        focus: `sync-unit-${info.key}`,
        search: false,
        disabled: !canWrite,
        onChange: (v) => {
          const cur = edit();
          cur.intervals[info.key] = { ...(cur.intervals[info.key] ?? draft), unit: (v as IntervalUnit | null) ?? 'min' };
          this.bump('sync');
        },
      });
      list.append(
        h(
          'div',
          { class: 'bd-cfg-row bd-cfg-row--interval' },
          h('span', { class: 'bd-cfg-row__name', text: info.label }),
          h('span', { class: 'bd-cfg-row__ctl' }, input, unit),
          h('span', { class: 'bd-cfg__hint', text: tr('de {0} a {1}', [durationText(info.min), durationText(info.max)]) }),
        ),
      );
    }
    out.push(list);
    out.push(para(tr('O intervalo dos cards vale também para os MRs e PRs. Os intervalos das fontes de plugins aparecem aqui quando o plugin está ligado.')));
    return out;
  }

  // ---------------------------------------------------------------- mapa de status

  private statusCheck(d: BoardSettingsResponse): Check {
    const draft = this.statusDraft;
    if (!draft || !statusMapDirty(draft, d.statusRows)) return { dirty: false, problem: null, update: {} };
    return { dirty: true, problem: null, update: { statusMap: statusMapPayload(draft) } };
  }

  private buildStatus(d: BoardSettingsResponse, canWrite: boolean): Built[] {
    const rows: readonly StatusDraft[] = this.statusDraft ?? d.statusRows;
    const edit = (next: StatusDraft[]) => {
      this.statusDraft = next;
      this.bump('status');
    };
    const out: Built[] = [heading(tr('Mapa de status'))];
    out.push(para(tr('Cada estado que vem da fonte cai em uma coluna do quadro. Estado sem coluna fica em "A fazer", com um aviso no card.')));
    const missing = unmappedRows(rows);
    if (missing.length) out.push(notice('warn', missing.length === 1 ? tr('1 estado em uso ainda não tem coluna.') : tr('{0} estados em uso ainda não têm coluna.', [missing.length])));

    const columns: PickOption[] = SOURCE_STATUSES.map((s) => ({ value: s, label: statusLabel(s) }));
    const sources: MapSource[] = (['azure', 'gitlab', 'jira'] as const).filter((s) => rows.some((r) => r.source === s) || d.sources.some((x) => x.source === s));
    for (const source of sources) {
      const mine = rows.filter((r) => r.source === source);
      out.push(h('h3', { class: 'bd-cfg__sub', text: sourceLabel(source) }));
      if (!mine.length) {
        out.push(para(tr('Nenhum estado visto ainda nesta fonte.')));
        continue;
      }
      const list = h('div', { class: 'bd-cfg-rows' });
      for (const row of mine) {
        const key = statusKey(row);
        const select = this.pick({
          label: tr('Coluna de {0}', [row.sourceState]),
          placeholder: tr('Sem coluna'),
          options: columns,
          value: row.sourceStatus,
          focus: `status-${key}`,
          clearLabel: tr('Deixar sem coluna'),
          search: false,
          disabled: !canWrite,
          onChange: (v) => edit(setStatusRow(rows, key, v as SourceStatus | null)),
        });
        const count = row.cardCount === 0 ? tr('nenhum card') : row.cardCount === 1 ? tr('1 card') : tr('{0} cards', [row.cardCount]);
        let remove: HTMLElement | null = null;
        if (canWrite && row.cardCount === 0) {
          remove = iconBtn(ICONS.close, tr('Tirar {0} do mapa', [row.sourceState]), () => {
            // A linha some: o foco vai para o campo do estado novo, em vez de se perder.
            this.pStatus.focusNext = 'status-new';
            edit(removeStatusRow(rows, key));
          }, 'bd-cfg__icon');
          remove.dataset.focus = `status-rm-${key}`;
        }
        const name = h('span', { class: 'bd-cfg-row__name' }, h('span', { text: displaySourceState(row.sourceState), title: row.sourceState }), row.sourceStatus === null && row.cardCount > 0 ? tag({ text: tr('sem coluna'), color: 'orange', class: 'bd-tag--xs' }) : null, row.added ? tag({ text: tr('novo'), color: 'green', class: 'bd-tag--xs' }) : null);
        list.append(h('div', { class: 'bd-cfg-row bd-cfg-row--status' }, name, h('span', { class: 'bd-cfg__hint', text: count }), select, remove ?? h('span', { class: 'bd-cfg__icon-gap' })));
      }
      out.push(list);
    }
    if (!sources.length) out.push(para(tr('Nenhuma fonte configurada: não há estados para mapear.')));

    if (canWrite && sources.length) {
      const ns = this.newState;
      if (!sources.includes(ns.source)) ns.source = sources[0];
      const input = textInput({ placeholder: tr('Nome do estado, como vem da fonte'), maxLength: 200, label: tr('Estado novo') });
      input.value = ns.state;
      input.dataset.focus = 'status-new';
      const add = () => {
        const res = addStatusRow(rows, ns.source, ns.state, ns.status);
        if ('error' in res) {
          this.addError = res.error === 'duplicate' ? tr('Este estado já está no mapa.') : res.error === 'long' ? tr('O nome do estado é longo demais.') : tr('Informe o nome do estado.');
          this.bump('status');
          return;
        }
        this.addError = null;
        ns.state = '';
        edit(res.rows);
      };
      input.addEventListener('input', () => (ns.state = input.value));
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') add();
      });
      const src = this.pick({ label: tr('Fonte do estado novo'), placeholder: sourceLabel(ns.source), options: sources.map((s) => ({ value: s, label: sourceLabel(s) })), value: ns.source, focus: 'status-new-src', search: false, onChange: (v) => {
          ns.source = (v as MapSource | null) ?? ns.source;
          this.bump('status');
        },
      });
      const col = this.pick({ label: tr('Coluna do estado novo'), placeholder: statusLabel(ns.status), options: columns, value: ns.status, focus: 'status-new-col', search: false, onChange: (v) => {
          ns.status = (v as SourceStatus | null) ?? ns.status;
          this.bump('status');
        },
      });
      const addBtn = button(tr('Adicionar'), add, { small: true, icon: BOARD_ICONS.plus });
      addBtn.dataset.focus = 'status-add';
      out.push(h('h3', { class: 'bd-cfg__sub', text: tr('Adicionar um estado') }), h('div', { class: 'bd-cfg-row bd-cfg-row--add' }, src, input, col, addBtn));
      if (this.addError) out.push(h('p', { class: 'bd-cfg__problem', role: 'alert', text: this.addError }));
    }
    return out;
  }

  // ---------------------------------------------------------------- opções de status local

  private optionsCheck(d: BoardSettingsResponse): Check {
    const draft = this.optionsDraft;
    if (!draft) return { dirty: false, problem: null, update: {} };
    const first = localOptionErrors(draft).find((e) => e);
    const problem = first === 'empty' ? tr('Toda opção precisa de um nome.') : first === 'long' ? tr('O nome tem até {0} caracteres.', [LOCAL_LABEL_MAX]) : first === 'duplicate' ? tr('Há dois status com o mesmo nome.') : first === 'color' ? tr('Escolha uma cor da lista.') : null;
    const payload = localOptionsPayload(draft);
    return { dirty: !sameJson(payload, d.localStatusOptions), problem, update: { localStatusOptions: payload } };
  }

  private buildOptions(d: BoardSettingsResponse, canWrite: boolean): Built[] {
    const options = this.optionsDraft ?? d.localStatusOptions;
    // Digitar muda o rascunho sem refazer a lista: os botões leem o rascunho de agora, não o de quando foram criados.
    const cur = (): readonly LocalStatusOption[] => this.optionsDraft ?? options;
    const last = options.length - 1;
    const edit = (next: LocalStatusOption[], focus?: string) => {
      this.optionsDraft = next;
      if (focus) this.pOptions.focusNext = focus;
      this.bump('options');
    };
    const out: Built[] = [heading(tr('Status locais'))];
    out.push(para(tr('As opções do status que você escolhe à mão em cada card. Ficam só aqui: nunca vão para a fonte.')));
    const list = h('div', { class: 'bd-cfg-rows' });
    options.forEach((opt, i) => {
      const preview = tag({ text: opt.label.trim() || tr('sem nome'), color: opt.color, dashed: true });
      const input = textInput({ maxLength: LOCAL_LABEL_MAX, label: tr('Nome do status {0}', [i + 1]) });
      input.value = opt.label;
      input.disabled = !canWrite;
      input.dataset.focus = `opt-${i}`;
      input.addEventListener('input', () => {
        // Digitar muda o rascunho sem refazer a lista (o cursor fica onde está).
        const next = (this.optionsDraft ??= options.map((o) => ({ ...o })));
        next[i] = { ...next[i], label: input.value };
        const text = preview.querySelector('.bd-tag__text');
        if (text) text.textContent = input.value.trim() || tr('sem nome');
        this.bar?.sync();
      });
      const color = this.pick({
        label: tr('Cor de {0}', [opt.label.trim() || tr('sem nome')]),
        placeholder: colorLabel(opt.color),
        options: BOARD_COLORS.map((c) => ({ value: c, label: colorLabel(c) })),
        value: opt.color,
        focus: `opt-color-${i}`,
        search: false,
        disabled: !canWrite,
        onChange: (v) => edit(cur().map((o, j) => (j === i ? { ...o, color: v ?? o.color } : o))),
      });
      const tools = h('span', { class: 'bd-cfg-row__tools' });
      if (canWrite) {
        const up = iconBtn(ICONS.chevronUp, tr('Subir {0}', [opt.label.trim() || tr('sem nome')]), () => edit(moveItem(cur(), i, -1), i - 1 === 0 ? 'opt-down-0' : `opt-up-${i - 1}`), 'bd-cfg__icon');
        up.disabled = i === 0;
        up.dataset.focus = `opt-up-${i}`;
        const down = iconBtn(ICONS.chevronDown, tr('Descer {0}', [opt.label.trim() || tr('sem nome')]), () => edit(moveItem(cur(), i, 1), i + 1 === last ? `opt-up-${last}` : `opt-down-${i + 1}`), 'bd-cfg__icon');
        down.disabled = i === options.length - 1;
        down.dataset.focus = `opt-down-${i}`;
        const rm = iconBtn(ICONS.close, tr('Tirar {0}', [opt.label.trim() || tr('sem nome')]), () => edit(cur().filter((_, j) => j !== i), i < last ? `opt-rm-${i}` : last > 0 ? `opt-rm-${i - 1}` : 'opt-add'), 'bd-cfg__icon');
        rm.dataset.focus = `opt-rm-${i}`;
        tools.append(up, down, rm);
      }
      list.append(h('div', { class: 'bd-cfg-row bd-cfg-row--option' }, input, color, h('span', { class: 'bd-cfg-row__preview' }, preview), tools));
    });
    out.push(options.length ? list : para(tr('Nenhuma opção de status local.')));
    if (canWrite) {
      const add = button(tr('Adicionar opção'), () => edit([...cur(), { label: '', color: nextColor(cur()) }], `opt-${cur().length}`), { small: true, icon: BOARD_ICONS.plus });
      add.dataset.focus = 'opt-add';
      out.push(h('div', { class: 'bd-cfg__actions' }, add));
      out.push(para(tr('Tirar ou renomear uma opção não muda os cards que já a usam: eles continuam com o status antigo até você trocar.')));
    }
    return out;
  }

  // ---------------------------------------------------------------- pastas do código

  private rulesCheck(d: BoardSettingsResponse): Check {
    const draft = this.rulesDraft;
    if (!draft) return { dirty: false, problem: null, update: {} };
    const first = draft.map(ruleError).find((e) => e);
    const problem = first === 'match' ? tr('Toda regra precisa do trecho a procurar.') : first === 'long' ? tr('O trecho tem até {0} caracteres.', [RULE_MATCH_MAX]) : first === 'regex' ? tr('Há uma expressão regular inválida.') : first === 'folder' ? tr('Toda regra precisa de uma pasta.') : null;
    const payload = rulesPayload(draft);
    return { dirty: !sameJson(payload, d.repoRules), problem, update: { repoRules: payload } };
  }

  private buildRepos(d: BoardSettingsResponse, canWrite: boolean): Built[] {
    const rules = this.rulesDraft ?? d.repoRules;
    // Como nas opções: os botões leem o rascunho de agora (o trecho digitado não refaz a lista).
    const cur = (): readonly RepoRule[] => this.rulesDraft ?? rules;
    const last = rules.length - 1;
    const edit = (next: RepoRule[], focus?: string) => {
      this.rulesDraft = next;
      if (focus) this.pRepos.focusNext = focus;
      this.bump('repos');
    };
    const folders: PickOption[] = d.repos.map((r) => ({ value: r.folder, label: r.folder }));
    const out: Built[] = [heading(tr('Pastas do código'))];
    out.push(para(tr('A pasta de cada card é achada pelo remote do git ou por um link de commit no card. Quando isso não basta, uma regra resolve: se o título ou as tags do card têm o trecho, a pasta é a da regra. Vale a primeira que servir. Um trecho entre barras, como /api|backend/, é uma expressão regular.')));
    out.push(para(tr('Uma história (User Story) tem as pastas de todos os filhos dela e aparece no filtro de cada uma.')));
    const list = h('div', { class: 'bd-cfg-rows' });
    rules.forEach((rule, i) => {
      const source = this.pick({
        label: tr('Fonte da regra {0}', [i + 1]),
        placeholder: ruleSourceLabel(rule.source),
        options: (['any', 'azure', 'gitlab', 'jira', 'local'] as const).map((s) => ({ value: s, label: ruleSourceLabel(s) })),
        value: rule.source,
        focus: `rule-src-${i}`,
        search: false,
        disabled: !canWrite,
        onChange: (v) => edit(cur().map((r, j) => (j === i ? { ...r, source: (v as RepoRule['source'] | null) ?? r.source } : r))),
      });
      const input = textInput({ placeholder: tr('trecho do título ou das tags'), maxLength: RULE_MATCH_MAX, label: tr('Trecho da regra {0}', [i + 1]) });
      input.value = rule.match;
      input.disabled = !canWrite;
      input.dataset.focus = `rule-${i}`;
      const kind = h('span', { class: 'bd-cfg__hint', text: isRegexRule(rule.match) ? tr('expressão regular') : '' });
      input.addEventListener('input', () => {
        const next = (this.rulesDraft ??= rules.map((r) => ({ ...r })));
        next[i] = { ...next[i], match: input.value };
        kind.textContent = isRegexRule(input.value) ? tr('expressão regular') : '';
        input.setAttribute('aria-invalid', String(ruleError({ ...next[i], folder: next[i].folder || 'x' }) !== null));
        this.bar?.sync();
      });
      const folder = this.pick({
        label: tr('Pasta da regra {0}', [i + 1]),
        placeholder: tr('Escolha a pasta'),
        options: folders.some((f) => f.value === rule.folder) || !rule.folder ? folders : [...folders, { value: rule.folder, label: rule.folder }],
        value: rule.folder || null,
        focus: `rule-folder-${i}`,
        search: true,
        disabled: !canWrite,
        onChange: (v) => edit(cur().map((r, j) => (j === i ? { ...r, folder: v ?? '' } : r))),
      });
      const tools = h('span', { class: 'bd-cfg-row__tools' });
      if (canWrite) {
        const up = iconBtn(ICONS.chevronUp, tr('Subir a regra {0}', [i + 1]), () => edit(moveItem(cur(), i, -1), i - 1 === 0 ? 'rule-down-0' : `rule-up-${i - 1}`), 'bd-cfg__icon');
        up.disabled = i === 0;
        up.dataset.focus = `rule-up-${i}`;
        const down = iconBtn(ICONS.chevronDown, tr('Descer a regra {0}', [i + 1]), () => edit(moveItem(cur(), i, 1), i + 1 === last ? `rule-up-${last}` : `rule-down-${i + 1}`), 'bd-cfg__icon');
        down.disabled = i === rules.length - 1;
        down.dataset.focus = `rule-down-${i}`;
        const rm = iconBtn(ICONS.close, tr('Tirar a regra {0}', [i + 1]), () => edit(cur().filter((_, j) => j !== i), i < last ? `rule-rm-${i}` : last > 0 ? `rule-rm-${i - 1}` : 'rule-add'), 'bd-cfg__icon');
        rm.dataset.focus = `rule-rm-${i}`;
        tools.append(up, down, rm);
      }
      list.append(h('div', { class: 'bd-cfg-row bd-cfg-row--rule' }, source, h('span', { class: 'bd-cfg-row__match' }, input, kind), folder, tools));
    });
    out.push(rules.length ? list : para(tr('Nenhuma regra de pasta.')));
    if (canWrite) {
      const add = button(tr('Adicionar regra'), () => edit([...cur(), { source: 'any', match: '', folder: '' }], `rule-${cur().length}`), { small: true, icon: BOARD_ICONS.plus });
      add.dataset.focus = 'rule-add';
      out.push(h('div', { class: 'bd-cfg__actions' }, add));
    }

    // --- as pastas achadas no disco
    const scanning = this.busy.has('repos:scan');
    const scan = canWrite
      ? button(
          scanning ? tr('Varrendo…') : tr('Varrer de novo'),
          () =>
            void this.run('repos', 'repos:scan', async () => {
              const res = (await this.deps.api.scanRepos()) as { count?: number; withRemote?: number } | null;
              await this.load();
              void this.deps.store.refresh();
              return tr('{0} pastas encontradas ({1} com remote do git).', [res?.count ?? 0, res?.withRemote ?? 0]);
            }),
          { small: true, icon: BOARD_ICONS.sync },
        )
      : null;
    if (scan) {
      scan.dataset.focus = 'repos-scan';
      scan.disabled = scanning;
    }
    out.push(h('div', { class: 'bd-cfg__subhead' }, h('h3', { class: 'bd-cfg__sub', text: d.repos.length === 1 ? tr('1 pasta encontrada') : tr('{0} pastas encontradas', [d.repos.length]) }), scan));
    out.push(d.reposRoot ? para(tr('Procuradas em {0} (reposRoot no board.json).', [d.reposRoot])) : para(tr('Sem reposRoot no board.json: nenhuma pasta é procurada.')));
    if (d.repos.length) {
      const table = h('div', { class: 'bd-cfg-rows' });
      for (const r of d.repos) {
        table.append(h('div', { class: 'bd-cfg-row bd-cfg-row--repo' }, h('span', { class: 'bd-cfg-row__name bd-cfg__mono', text: r.folder }), h('span', { class: 'bd-cfg__hint bd-cfg__mono', text: r.remoteUrl ?? tr('sem remote do git') }), h('span', { class: 'bd-cfg__hint', text: tr('vista em {0}', [dateTime(r.scannedAt)]) })));
      }
      out.push(table);
    }
    return out;
  }

  // ---------------------------------------------------------------- cards ocultos

  // ---------------------------------------------------------------- repositórios com escrita

  /**
   * A lista de repositórios do GitHub em que o quadro pode escrever nos PRs. Cada caixa salva na hora (não passa pela
   * barra de baixo): ligar a escrita pede confirmação.
   */
  private buildMrWrite(d: BoardSettingsResponse, canWrite: boolean): Built[] {
    const { available, repos } = d.mrWrite;
    const out: Built[] = [heading(tr('Repositórios com escrita'))];
    out.push(para(tr('O quadro só lê as fontes. A exceção são os pull requests dos repositórios do GitHub marcados aqui: neles dá para comentar, editar e mergear pelo quadro, e a Iris pode pedir para comentar e editar (ela sempre pede permissão antes). Fora desta lista, tudo é recusado.')));
    if (!available.length) {
      out.push(para(tr('Nenhum repositório do GitHub configurado: eles entram em github[] no arquivo ~/.habblaud/board.json.')));
      return out;
    }
    const busy = this.busy.has('mrWrite');
    const list = h('div', { class: 'bd-cfg-checks', role: 'group', attrs: { 'aria-label': tr('Repositórios com escrita') } });
    for (const repo of available) {
      const on = repos.includes(repo);
      const box = checkbox(repo, (checked) => void this.toggleMrWrite(repo, checked));
      box.set(on);
      box.input.disabled = !canWrite || busy;
      box.input.dataset.focus = `mrwrite-${repo}`;
      list.append(box.el);
    }
    out.push(list);
    return out;
  }

  private async toggleMrWrite(repo: string, on: boolean): Promise<void> {
    const d = this.data;
    if (!d || !this.el) return;
    if (on) {
      const ok = await confirmDialog(this.el, {
        title: tr('Ligar a escrita em {0}?', [repo]),
        text: tr('O quadro vai poder comentar, editar e mergear os pull requests de {0} com a sua conta do GitHub. Use só em repositórios seus.', [repo]),
        ok: tr('Ligar a escrita'),
      });
      if (!ok) return this.bump('mrWrite');
    }
    const next = d.mrWrite.available.filter((r) => (r === repo ? on : d.mrWrite.repos.includes(r)));
    await this.run('mrWrite', 'mrWrite', async () => {
      this.data = await this.deps.api.saveSettings({ mrWriteRepos: next });
      // A lista de MRs marca os PRs com escrita: relê o resumo do quadro, e ela vem junto.
      void this.deps.store.refresh();
      return on ? tr('Escrita ligada em {0}.', [repo]) : tr('Escrita desligada em {0}.', [repo]);
    });
  }

  private buildHidden(canWrite: boolean): Built[] {
    const { cards, error } = this.hidden;
    const out: Built[] = [heading(tr('Cards ocultos'), cards ? h('span', { class: 'bd-cfg__count', text: String(cards.length) }) : null)];
    if (error) out.push(notice('warn', tr('Não deu para ler os cards ocultos: {0}', [error])));
    if (!cards) {
      if (!error) out.push(h('p', { class: 'bd-cfg__muted', role: 'status', text: tr('Carregando os cards ocultos…') }));
      return out;
    }
    if (!cards.length) {
      out.push(para(tr('Nenhum card oculto. Para ocultar um, use o menu do card ou a janela de detalhes.')));
      return out;
    }
    out.push(para(tr('Cards que você ocultou (e cards locais arquivados): não aparecem no quadro, mas continuam no sync.')));
    const list = h('div', { class: 'bd-cfg-rows' });
    for (const card of cards) {
      const key = `hidden:${card.id}`;
      const open = h('button', { class: 'bd-cfg__link', type: 'button', text: card.ref, attrs: { 'data-focus': `hidden-open-${card.id}`, 'aria-label': tr('Detalhes de {0}: {1}', [card.ref, card.title]) }, on: { click: () => this.deps.openCard(card.id) } });
      let show: HTMLButtonElement | null = null;
      if (canWrite) {
        show = button(
          tr('Mostrar de novo'),
          () =>
            void this.run('hidden', key, async () => {
              await this.deps.store.updateLocal(card.id, { hidden: false });
              this.hidden = { cards: (this.hidden.cards ?? []).filter((c) => c.id !== card.id), error: null };
              await this.deps.store.refresh();
              return tr('{0} voltou para o quadro.', [card.ref]);
            }),
          { small: true },
        );
        show.dataset.focus = `hidden-show-${card.id}`;
        show.disabled = this.busy.has(key);
      }
      list.append(h('div', { class: 'bd-cfg-row bd-cfg-row--hidden' }, open, h('span', { class: 'bd-cfg-row__name', text: card.title }), h('span', { class: 'bd-cfg__hint', text: `${sourceLabel(card.source)} · ${card.projectShort || card.project}` }), show));
    }
    out.push(list);
    return out;
  }

  // ---------------------------------------------------------------- plugins

  private buildPlugins(plugins: readonly BoardPluginInfo[], pageErrors: ReadonlyMap<string, string>): Built[] {
    const out: Built[] = [heading(tr('Plugins'), h('span', { class: 'bd-cfg__count', text: String(plugins.length) }))];
    if (!plugins.length) out.push(para(tr('Nenhum plugin na pasta de plugins.')));
    else {
      const list = h('div', { class: 'bd-cfg-rows' });
      for (const p of plugins) {
        const error = p.error ?? pageErrors.get(p.id) ?? null;
        const tags = h('span', { class: 'bd-cfg-row__tags' }, tag({ text: p.enabled ? tr('ligado') : tr('desligado'), color: p.enabled ? 'green' : 'gray' }), error ? tag({ text: tr('com erro'), color: 'red', icon: ICONS.warn }) : null);
        const row = h('div', { class: 'bd-cfg-row bd-cfg-row--plugin' }, h('span', { class: 'bd-cfg-row__name', text: p.name || p.id }), h('span', { class: 'bd-cfg__hint bd-cfg__mono', text: `${p.id} · v${p.version}` }), tags);
        if (error) row.append(h('p', { class: 'bd-cfg__problem bd-cfg-row__wide', text: error }));
        list.append(row);
      }
      out.push(list);
    }
    out.push(para(tr('Os plugins ficam em ~/.habblaud/board/plugins/ e são ligados no board.json ("plugins": {"<id>": {"enabled": true}}). Aqui é só para ver.')));
    return out;
  }

  // ---------------------------------------------------------------- armazenamento

  /** Os concluídos que o quadro esconde por estarem parados, o mais antigo primeiro. */
  private idleCards(): BoardCard[] {
    const board = this.deps.store.board;
    if (!board) return [];
    return board.cards.filter(idleDone(this.deps.ui.now(), board.doneWindowDays)).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  }

  /** Só a contagem e a lista: apagado enquanto está no sync, o card voltaria no próximo, sem as notas. */
  private buildIdle(cards: readonly BoardCard[]): HTMLElement {
    const box = h(
      'div',
      { class: 'bd-cfg-clean' },
      h('div', { class: 'bd-cfg__subhead' }, h('h4', { class: 'bd-cfg__sub', text: tr('Concluídos parados') }), h('span', { class: 'bd-cfg__count', text: String(cards.length) })),
      para(tr('Cards concluídos sem mudança há mais de {0} dias: ficam escondidos do quadro, mas a busca os acha. Os que vêm da fonte só podem ser apagados quando saem do sync.', [this.deps.store.board?.doneWindowDays ?? 0])),
    );
    if (!cards.length) {
      box.append(para(tr('Nenhum card concluído parado.')));
      return box;
    }
    const list = h('ul', { class: 'bd-cfg-cands' });
    for (const c of cards) {
      const open = h('button', { class: 'bd-cfg__link', type: 'button', text: c.ref, attrs: { 'data-focus': `idle-open-${c.id}`, 'aria-label': tr('Detalhes de {0}: {1}', [c.ref, c.title]) }, on: { click: () => this.deps.openCard(c.id) } });
      list.append(h('li', { class: 'bd-cfg-cand bd-cfg-cand--idle' }, h('span', {}, open, ` · ${c.title}`), h('span', { class: 'bd-cfg__hint', text: [sourceLabel(c.source), c.projectShort || c.project, displaySourceState(c.sourceState), tr('última atividade em {0}', [dateOnly(c.updatedAt)])].filter(Boolean).join(' · ') })));
    }
    box.append(list);
    return box;
  }

  private buildStorage(d: BoardSettingsResponse, canWrite: boolean, idle: readonly BoardCard[]): Built[] {
    const locale = intlLocale();
    const full = this.storage.data;
    const info = full ?? d.storage;
    const out: Built[] = [heading(tr('Armazenamento'))];
    out.push(para(tr('O banco do quadro ocupa {0}. Espaço livre no disco: {1}.', [formatBytes(info.dbBytes, locale), formatBytes(info.freeBytes, locale)]), 'bd-cfg__text'));
    if (info.tables.length) {
      const tables = h('ul', { class: 'bd-cfg-tags', attrs: { 'aria-label': tr('Linhas por tabela') } });
      for (const t of info.tables) tables.append(h('li', {}, tag({ text: `${t.name}: ${t.rows.toLocaleString(locale)}` })));
      out.push(tables);
    }
    if (!canWrite) return out;
    if (this.storage.error) out.push(notice('warn', tr('Não deu para ler o armazenamento: {0}', [this.storage.error])));

    const vacuuming = this.busy.has('storage:vacuum');
    const vacuum = button(
      vacuuming ? tr('Compactando…') : tr('Compactar o banco'),
      async () => {
        const ok = await confirmDialog(this.deps.root, { title: tr('Compactar o banco?'), text: tr('O arquivo do banco é reescrito sem os espaços vazios. Pode levar alguns segundos; o quadro fica parado enquanto isso.'), ok: tr('Compactar') });
        if (!ok) return;
        void this.run('storage', 'storage:vacuum', async () => {
          const res = (await this.deps.api.storageVacuum()) as { before?: number; after?: number } | null;
          await this.load();
          return tr('Banco compactado: de {0} para {1}.', [formatBytes(res?.before ?? 0, locale), formatBytes(res?.after ?? 0, locale)]);
        });
      },
      { small: true },
    );
    vacuum.dataset.focus = 'storage-vacuum';
    vacuum.disabled = vacuuming;
    out.push(h('div', { class: 'bd-cfg__actions' }, vacuum));

    if (!full?.candidates) return out;
    out.push(h('h3', { class: 'bd-cfg__sub', text: tr('Limpeza') }), para(tr('Nada é apagado sozinho. Aqui aparece o que já pode sair: marque o que quiser e confirme. Na fonte nada muda.')));
    for (const kind of CLEANUP_KINDS) out.push(this.buildCleanup(kind, full));
    out.push(this.buildIdle(idle));
    return out;
  }

  private buildCleanup(kind: CleanupKind, full: BoardStorageResponse): HTMLElement {
    const all = full.candidates[kind] ?? [];
    const filter = this.filters[kind];
    const shown = filterCandidates(all, filter);
    const selected = this.selected[kind];
    const ids = selectedIds(shown, selected);
    const busyKey = `storage:${kind}`;
    const busy = this.busy.has(busyKey);
    const why = kind === 'cards' ? tr('Cards do Azure e do GitLab que o sync não devolve mais.') : kind === 'mrs' ? tr('MRs e PRs fechados há mais de {0} dias.', [full.limits.mrDays]) : tr('Cards locais criados há mais de {0} dias.', [full.limits.localDays]);
    const box = h('div', { class: 'bd-cfg-clean' }, h('div', { class: 'bd-cfg__subhead' }, h('h4', { class: 'bd-cfg__sub', text: kindTitle(kind) }), h('span', { class: 'bd-cfg__count', text: String(all.length) })), para(why));
    if (!all.length) {
      box.append(para(tr('Nada para limpar aqui.')));
      return box;
    }
    const redraw = () => this.bump('storage');

    // --- filtros (só quando há o que escolher)
    const sourceKeys = [...new Set(all.map((c) => c.sourceKey ?? 'local'))];
    const repos = candidateRepos(all);
    const filters = h('div', { class: 'bd-cfg__actions' });
    if (sourceKeys.length > 1) {
      const label = (key: string) => full.sources.find((s) => s.key === key)?.label ?? all.find((c) => (c.sourceKey ?? 'local') === key)?.sourceLabel ?? key;
      filters.append(
        this.pick({ label: tr('Fonte ({0})', [kindTitle(kind)]), placeholder: tr('Todas as fontes'), options: sourceKeys.map((k) => ({ value: k, label: label(k) })), value: filter.source || null, focus: `clean-src-${kind}`, clearLabel: tr('Todas as fontes'), search: false, onChange: (v) => {
            filter.source = v ?? '';
            redraw();
          },
        }),
      );
    }
    if (repos.length > 1) {
      filters.append(
        this.pick({ label: tr('Repositório ({0})', [kindTitle(kind)]), placeholder: tr('Todos os repositórios'), options: repos.map((r) => ({ value: r, label: r })), value: filter.repo || null, focus: `clean-repo-${kind}`, clearLabel: tr('Todos os repositórios'), onChange: (v) => {
            filter.repo = v ?? '';
            redraw();
          },
        }),
      );
    }
    if (filters.childElementCount) box.append(filters);

    const allBox = checkbox(tr('Marcar todos ({0})', [shown.length]), (on) => {
      for (const c of shown) {
        if (on) selected.add(c.id);
        else selected.delete(c.id);
      }
      redraw();
    });
    allBox.set(shown.length > 0 && ids.length === shown.length);
    allBox.input.indeterminate = ids.length > 0 && ids.length < shown.length;
    allBox.input.dataset.focus = `clean-all-${kind}`;
    allBox.input.disabled = busy || !shown.length;
    box.append(allBox.el);

    const list = h('ul', { class: 'bd-cfg-cands' });
    for (const c of shown) {
      const item = checkbox(`${c.ref} · ${c.title}`, (on) => {
        if (on) selected.add(c.id);
        else selected.delete(c.id);
        redraw();
      });
      item.set(selected.has(c.id));
      item.input.dataset.focus = `clean-${kind}-${c.id}`;
      item.input.disabled = busy;
      const dateLabel = kind === 'cards' ? tr('fora do sync desde {0}', [dateOnly(c.date)]) : kind === 'mrs' ? tr('última atividade em {0}', [dateOnly(c.date)]) : tr('criado em {0}', [dateOnly(c.date)]);
      list.append(h('li', { class: 'bd-cfg-cand' }, item.el, h('span', { class: 'bd-cfg__hint', text: [c.sourceLabel, c.repo, c.status ? displaySourceState(c.status) : '', dateLabel].filter(Boolean).join(' · ') })));
    }
    box.append(shown.length ? list : para(tr('Nenhum candidato com este filtro.')));

    const del = button(ids.length === 1 ? tr('Apagar 1 marcado') : tr('Apagar {0} marcados', [ids.length]), () => void this.cleanup(kind, shown.filter((c) => selected.has(c.id))), { small: true, danger: ids.length > 0 });
    del.dataset.focus = `clean-del-${kind}`;
    del.disabled = !ids.length || busy;
    box.append(h('div', { class: 'bd-cfg__actions' }, del));
    return box;
  }

  private async cleanup(kind: CleanupKind, items: CleanupItem[]): Promise<void> {
    if (!items.length) return;
    const MAX_LISTED = 8;
    const refs = items.slice(0, MAX_LISTED).map((c) => c.ref).join(', ');
    const rest = items.length - MAX_LISTED;
    const what = rest > 0 ? tr('{0} e mais {1}', [refs, rest]) : refs;
    const ok = await confirmDialog(this.deps.root, {
      title: items.length === 1 ? tr('Apagar 1 item do quadro?') : tr('Apagar {0} itens do quadro?', [items.length]),
      text: tr('{0}: {1}. Saem do banco do quadro, com as notas e anotações que tiverem aqui, e não dá para desfazer. Na fonte nada muda.', [kindTitle(kind), what]),
      ok: tr('Apagar'),
      danger: true,
    });
    if (!ok) return;
    void this.run('storage', `storage:${kind}`, async () => {
      const res = (await this.deps.api.storageCleanup({ kind, ids: items.map((c) => c.id) })) as { deleted?: number; skipped?: number } | null;
      for (const c of items) this.selected[kind].delete(c.id);
      await this.load();
      void this.deps.store.refresh();
      const deleted = res?.deleted ?? 0;
      const skipped = res?.skipped ?? 0;
      const base = deleted === 1 ? tr('1 item apagado.') : tr('{0} itens apagados.', [deleted]);
      return skipped > 0 ? `${base} ${skipped === 1 ? tr('1 não era mais candidato e ficou.') : tr('{0} não eram mais candidatos e ficaram.', [skipped])}` : base;
    });
  }
}
