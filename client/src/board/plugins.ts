// Fork (Board): o lado do navegador dos plugins do quadro (shared/board-plugin.ts; docs/board.md, "Plugins"). Carrega
// o módulo de cada plugin ligado que tem tela (GET /api/board/plugins/<id>/client.js), monta o `ctx` dele e junta o
// que cada um devolve nos pontos que a tela chama: etiquetas e campos do card, a faixa do topo, as abas e os pontos
// dos MRs.
//
// Um plugin nunca derruba o quadro: se o módulo não carrega, ou se um ponto dele lança, o plugin é desligado nesta
// página (com um aviso no console) e a tela segue sem ele. No modo demonstração (?mock=1) entra só o plugin de
// board/mock.ts, sem rede.
import { getLocale, tr } from '../../../shared/i18n';
import type { BoardCard, BoardPluginInfo, ChildSummary, MergeRequestView } from '../../../shared/board';
import { pluginSyncId, type BoardClientPlugin, type BoardClientPluginFactory, type PluginAction, type PluginClientContext, type PluginElementProps, type PluginField, type PluginHeaderContext, type PluginMrStatus, type PluginTag } from '../../../shared/board-plugin';
import { failedSources, pluginClientUrl } from './api';
import { dayKey, formatMinutes } from './labels';
import type { BoardStore } from './store';
import { button as uiButton, pluginTag } from './ui';
import { pluginTabId } from './url';

/** O que o host precisa do resto da tela. */
export interface PluginHostDeps {
  store: BoardStore;
  openCard(id: string): void;
  /** Pede um redesenho da tela (os pontos são chamados de novo). */
  invalidate(): void;
  /** Hora do servidor (para o "hoje" dos plugins). */
  now(): number;
}

/** Como o módulo de um plugin é carregado (os testes e o ?mock=1 trocam). */
export type PluginLoader = (info: BoardPluginInfo) => Promise<BoardClientPluginFactory>;

/** Uma aba de plugin, pronta para a faixa de abas. */
export interface PluginPanelInfo {
  /** Id da aba: "p.<plugin>.<painel>". */
  id: string;
  plugin: string;
  /** Rótulo já traduzido pelo dicionário do plugin. */
  label: string;
  mount(root: HTMLElement): (() => void) | void;
}

/** Um filtro de MR de um plugin. */
export interface PluginMrFilterInfo {
  /** "<plugin>.<filtro>" */
  id: string;
  label: string;
  count: boolean;
  match(mr: MergeRequestView): boolean;
}

interface Loaded {
  info: BoardPluginInfo;
  plugin: BoardClientPlugin;
  /** Cancela as assinaturas (`ctx.onChange`) do plugin. */
  dispose(): void;
  tr(text: string, args?: (string | number)[]): string;
}

const fill = (s: string, args?: readonly (string | number)[]): string => (args?.length ? s.replace(/\{(\d+)\}/g, (m, i: string) => (Number(i) < args.length ? String(args[Number(i)]) : m)) : s);

async function importPlugin(info: BoardPluginInfo): Promise<BoardClientPluginFactory> {
  const mod = (await import(/* @vite-ignore */ pluginClientUrl(info.id, info.rev))) as { default?: unknown };
  if (typeof mod.default !== 'function') throw new Error('o client do plugin não exporta uma função por padrão');
  return mod.default as BoardClientPluginFactory;
}

/** O `h` do ctx: cria um elemento a partir de uma descrição simples. */
export function pluginElement(tag: string, props: PluginElementProps = {}, ...children: (Node | string | null | undefined)[]): HTMLElement {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  if (props.text !== undefined) el.textContent = props.text;
  if (props.title) el.title = props.title;
  if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) el.setAttribute(k, v);
  if (props.style) Object.assign(el.style, props.style);
  if (props.on) for (const [k, fn] of Object.entries(props.on)) el.addEventListener(k, fn);
  for (const c of children) if (c !== null && c !== undefined) el.append(c);
  return el;
}

export class BoardPluginHost {
  /** Sobe quando a lista de plugins carregados muda ou um plugin pede redesenho (`ctx.refresh`). */
  version = 0;
  /** Sobe só quando a lista de plugins carregados muda (uma aba de plugin à mostra é montada de novo). */
  loadedRev = 0;
  /** Os plugins que falharam nesta página: id -> motivo. */
  readonly errors = new Map<string, string>();
  /** A primeira carga terminou (até lá, uma aba de plugin no endereço ainda pode aparecer). */
  ready = false;

  private loaded = new Map<string, Loaded>();
  /** O que está carregado ou carregando: id -> rev. */
  private wanted = new Map<string, string>();
  private listeners = new Set<() => void>();
  private syncSeq = 0;

  constructor(
    private readonly deps: PluginHostDeps,
    private readonly loader: PluginLoader = importPlugin,
  ) {}

  /** Avisa quando a lista de plugins carregados muda. Devolve como cancelar. */
  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  }

  /** Os ids dos plugins carregados e funcionando. */
  ids(): string[] {
    return [...this.loaded.keys()];
  }

  /**
   * Ajusta os plugins carregados à lista do servidor: carrega os novos, recarrega os que mudaram de `rev` e descarta
   * os que saíram ou foram desligados.
   */
  async sync(infos: readonly BoardPluginInfo[]): Promise<void> {
    const seq = ++this.syncSeq;
    const want = new Map(infos.filter((p) => p.enabled && p.client && !p.error).map((p) => [p.id, p]));
    let changed = false;
    for (const id of [...this.wanted.keys()]) {
      const next = want.get(id);
      if (next && next.rev === this.wanted.get(id)) continue;
      this.wanted.delete(id);
      this.errors.delete(id);
      changed = this.unload(id) || changed;
    }
    const pending: Promise<void>[] = [];
    for (const info of want.values()) {
      if (this.wanted.has(info.id)) continue;
      this.wanted.set(info.id, info.rev);
      pending.push(
        this.load(info).then((ok) => {
          changed = ok || changed;
        }),
      );
    }
    await Promise.all(pending);
    if (seq !== this.syncSeq) return;
    const first = !this.ready;
    this.ready = true;
    if (changed || first) this.emit();
  }

  private async load(info: BoardPluginInfo): Promise<boolean> {
    try {
      const factory = await this.loader(info);
      // Saiu da lista (ou mudou de rev) enquanto carregava.
      if (this.wanted.get(info.id) !== info.rev) return false;
      const subscriptions = new Set<() => void>();
      const entry: Loaded = {
        info,
        plugin: {},
        dispose: () => {
          for (const off of subscriptions) off();
          subscriptions.clear();
        },
        tr: (text, args) => {
          const own = entry.plugin.locales?.[getLocale()]?.[text];
          return own ? fill(own, args) : tr(text, args);
        },
      };
      entry.plugin = factory(this.context(info.id, entry, subscriptions));
      this.loaded.set(info.id, entry);
      return true;
    } catch (err) {
      this.fail(info.id, 'carregar', err);
      return false;
    }
  }

  private unload(id: string): boolean {
    const entry = this.loaded.get(id);
    if (!entry) return false;
    entry.dispose();
    this.loaded.delete(id);
    return true;
  }

  /** Desliga o plugin nesta página e registra o motivo. */
  private fail(id: string, slot: string, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[board] o plugin "${id}" falhou em "${slot}" e foi desligado nesta página:`, err);
    this.errors.set(id, message);
    if (this.unload(id)) this.emit();
  }

  private emit(): void {
    this.version++;
    this.loadedRev++;
    for (const cb of [...this.listeners]) {
      try {
        cb();
      } catch (err) {
        console.error('[board] listener dos plugins falhou', err);
      }
    }
    this.deps.invalidate();
  }

  private context(id: string, entry: Loaded, subscriptions: Set<() => void>): PluginClientContext {
    const { store } = this.deps;
    return {
      id,
      h: pluginElement,
      tag: (t) => pluginTag(t),
      button: (label, onClick, opts) => uiButton(label, () => this.guard(id, 'botão', onClick, undefined), opts),
      api: (method, path, body) => store.api.plugin(id, method, path, body),
      cards: () => store.board?.cards ?? [],
      openCard: (cardId) => this.deps.openCard(cardId),
      sync: async (sourceId) => {
        const result = await store.sync([pluginSyncId(id, sourceId)]);
        const failed = failedSources(result)[0];
        if (failed) throw new Error(failed.error ?? tr('falha ao sincronizar'));
      },
      refresh: () => {
        this.version++;
        this.deps.invalidate();
      },
      onChange: (fn) => {
        const off = store.onChange(() => this.guard(id, 'onChange', fn, undefined));
        subscriptions.add(off);
        return () => {
          off();
          subscriptions.delete(off);
        };
      },
      tr: (text, args) => entry.tr(text, args),
      formatMinutes,
      today: () => dayKey(new Date(this.deps.now())),
    };
  }

  /** Chama um ponto do plugin; se lançar, o plugin é desligado e vale o `fallback`. */
  private guard<T>(id: string, slot: string, fn: () => T, fallback: T): T {
    try {
      return fn();
    } catch (err) {
      this.fail(id, slot, err);
      return fallback;
    }
  }

  /** Junta as listas que cada plugin devolve num ponto. */
  private collect<T>(slot: string, call: (p: BoardClientPlugin, id: string) => T[] | undefined): T[] {
    const out: T[] = [];
    for (const [id, entry] of [...this.loaded]) {
      const list = this.guard(id, slot, () => call(entry.plugin, id), undefined);
      if (Array.isArray(list)) out.push(...list);
    }
    return out;
  }

  // ---------------------------------------------------------------- pontos do card

  /** Etiquetas no rodapé do card. */
  cardTags(card: BoardCard, header: PluginHeaderContext): PluginTag[] {
    return this.collect('cardTags', (p, id) => p.cardTags?.(card, card.plugins?.[id], header));
  }

  /** Etiquetas numa linha de filho (na lista de filhos de uma história). */
  childTags(child: ChildSummary, header: PluginHeaderContext): PluginTag[] {
    return this.collect('childTags', (p, id) => p.childTags?.({ id: child.id, ref: child.ref }, child.plugins?.[id], header));
  }

  /** Linhas a mais na tabela de dados do modal do card. */
  cardFields(card: BoardCard): PluginField[] {
    return this.collect('cardFields', (p, id) => p.cardFields?.(card, card.plugins?.[id]));
  }

  /** As faixas acima das colunas (uma por plugin que tem; chamado a cada redesenho do cabeçalho). */
  headerBars(header: PluginHeaderContext): HTMLElement[] {
    const out: HTMLElement[] = [];
    for (const [id, entry] of [...this.loaded]) {
      const el = this.guard(id, 'headerBar', () => entry.plugin.headerBar?.(header) ?? null, null);
      if (el instanceof HTMLElement) out.push(el);
    }
    return out;
  }

  /** As abas dos plugins. */
  panels(): PluginPanelInfo[] {
    const out: PluginPanelInfo[] = [];
    for (const [id, entry] of [...this.loaded]) {
      for (const panel of entry.plugin.panels ?? []) {
        out.push({
          id: pluginTabId(id, panel.id),
          plugin: id,
          label: entry.tr(panel.label),
          mount: (root) => this.guard(id, `painel ${panel.id}`, () => panel.mount(root), undefined),
        });
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- pontos dos MRs

  /** O status do MR segundo os plugins (o primeiro que responder); null = o do núcleo. */
  mrStatus(mr: MergeRequestView): PluginMrStatus | null {
    for (const [id, entry] of [...this.loaded]) {
      const status = this.guard(id, 'mrStatus', () => entry.plugin.mrStatus?.(mr, mr.plugins?.[id]) ?? null, null);
      if (status) return status;
    }
    return null;
  }

  mrTags(mr: MergeRequestView): PluginTag[] {
    return this.collect('mrTags', (p, id) => p.mrTags?.(mr, mr.plugins?.[id]));
  }

  mrFields(mr: MergeRequestView): PluginField[] {
    return this.collect('mrFields', (p, id) => p.mrFields?.(mr, mr.plugins?.[id]));
  }

  /**
   * Os botões a mais de um MR. O `run` de cada um sempre devolve uma Promise: se a ação do plugin falhar (rede, rota),
   * ela rejeita com o erro, e quem chamou mostra o aviso. Uma ação que falha não desliga o plugin.
   */
  mrActions(mr: MergeRequestView): PluginAction[] {
    const out: PluginAction[] = [];
    for (const [id, entry] of [...this.loaded]) {
      const list = this.guard(id, 'mrActions', () => entry.plugin.mrActions?.(mr, mr.plugins?.[id]), undefined);
      for (const action of list ?? []) {
        const run = action.run;
        out.push(run ? { ...action, run: async () => void (await run()) } : action);
      }
    }
    return out;
  }

  /** Os filtros a mais da lista de MRs. */
  mrFilters(): PluginMrFilterInfo[] {
    const out: PluginMrFilterInfo[] = [];
    for (const [id, entry] of [...this.loaded]) {
      for (const f of entry.plugin.mrFilters ?? []) {
        out.push({
          id: `${id}.${f.id}`,
          label: entry.tr(f.label),
          count: !!f.count,
          match: (mr) => this.guard(id, `filtro ${f.id}`, () => !!f.match(mr, mr.plugins?.[id]), false),
        });
      }
    }
    return out;
  }
}
