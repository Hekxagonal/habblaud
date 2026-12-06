// Fork (Board): a janela de detalhes do card (?card=<id>): o cabeçalho (fonte, tags, as duas camadas de status), a
// descrição e as outras seções da fonte, os filhos, os comentários e vínculos lidos na fonte, os dados do card, a
// camada local (status local, fixar, pasta, ocultar), a nota e as anotações da Iris, e os campos dos plugins.
//
// O texto que vem das fontes (descrição, comentários) nunca passa por innerHTML: board/richtext.ts e
// board/sanitize.ts montam uma árvore nova só com o que é permitido. As imagens viram links (pedem login na fonte).
//
// A tela (board/screen.ts) só usa `el`, `open`, `close`, `openId` e `render`. O `render()` roda a cada redesenho da
// interface: cada bloco da janela tem a própria assinatura e só é refeito quando algo dele muda.
import { tr } from '../../../shared/i18n';
import { NOTE_MAX, SOURCE_STATUSES, type BoardCard, type ChildSummary, type ItemDetails, type ItemSourceResponse, type NoteEntry, type SourceComment, type SourceLink, type SourceStatus } from '../../../shared/board';
import type { PluginField } from '../../../shared/board-plugin';
import { askCardAnalysis } from '../iris/analyze-card'; // Fork (Iris)
import { irisIconSvg } from '../iris/icon'; // Fork (Iris)
import { chatBlocked } from '../iris/model'; // Fork (Iris)
import { h } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { agentLabel, AGENT_COLOR, displaySourceState, isStoryType, notesState, pixelFontSafe, PRIORITY_COLOR, repoSourceLabel, roleFilterLabel, sourceLabel, statusLabel } from './labels';
import { analyzeBlock, groupChildren, linkBase, noteDirty, noteValue, otherLinks, splitNote } from './modal-model';
import './modal.css';
import { Part, type Built } from './part';
import { renderRich } from './richtext';
import { safeUrl } from './sanitize';
import { BOARD_ICONS, paperKindOf, sourceIcon } from './sprites';
import type { BoardDeps } from './types';
import { button, checkbox, confirmDialog, dateOnly, dateTime, dialog, openPicker, pluginTag, popoverOpen, selectField, setButtonLabel, tag, whenText, workTags, type DialogHandle } from './ui';
import { TAB_SETTINGS } from './url';

interface Loadable<T> {
  id: string;
  /** Do que este dado depende: quando muda, é lido de novo. */
  key: string;
  data: T | null;
  error: string | null;
  loading: boolean;
}

const SOURCE_TAG_COLOR = { azure: 'blue', gitlab: 'orange', jira: 'purple', local: 'gray' } as const;

/** O título de uma seção: plaquinha de madeira, com a fonte de pixels quando o texto cabe nela. */
function heading(label: string, ...extra: Built[]): HTMLElement {
  const safe = pixelFontSafe(label.toLowerCase());
  return h('div', { class: 'bd-cm__head' }, h('h3', { class: `bd-plate bd-cm__plate${safe ? '' : ' is-plain'}`, text: label }), ...extra.filter((n): n is Node => !!n));
}

/** Os títulos das seções que o servidor manda (em PT) passam por tr(); os outros ficam como vieram. */
function sectionTitle(title: string): string {
  switch (title) {
    case 'Descrição':
      return tr('Descrição');
    case 'Critérios de aceite':
      return tr('Critérios de aceite');
    case 'Passos para reproduzir':
      return tr('Passos para reproduzir');
    default:
      return title;
  }
}

function linkGroupLabel(group: SourceLink['group']): string {
  switch (group) {
    case 'item':
      return tr('card');
    case 'code':
      return tr('código');
    case 'file':
      return tr('arquivo');
    default:
      return tr('link');
  }
}

function noteSourceLabel(source: NoteEntry['source']): string {
  switch (source) {
    case 'agent':
      return tr('agente');
    case 'user':
      return tr('você');
    default:
      return 'Iris';
  }
}

const msg = (err: unknown): string => (err instanceof Error && err.message ? err.message : String(err));

/** Um aviso dentro da janela (ícone, texto e botões). `alert` só para erro de uma ação que acabou de falhar. */
function notice(kind: 'warn' | 'info', text: string, action?: Built, alert = false): HTMLElement {
  const icon = h('span', { class: 'bd-cm-note__icon', attrs: { 'aria-hidden': 'true' } });
  icon.innerHTML = kind === 'warn' ? ICONS.warn : BOARD_ICONS.note;
  return h('div', { class: `bd-cm-note bd-cm-note--${kind}`, role: alert ? 'alert' : 'note' }, icon, h('p', { class: 'bd-cm-note__text', text }), action ? h('div', { class: 'bd-cm-note__actions' }, action) : null);
}

/** O selo do agente: o robozinho e o rótulo. */
function agentTag(status: NonNullable<BoardCard['local']['claude']>, hint?: string, extraClass = ''): HTMLElement {
  const badge = tag({ text: agentLabel(status), color: AGENT_COLOR[status], dashed: true, hint, class: `bd-tag--agent ${extraClass}`.trim() });
  badge.prepend(h('span', { class: `bd-agent bd-agent--${status}`, attrs: { 'aria-hidden': 'true' } }));
  return badge;
}

export class CardModal {
  readonly el: HTMLDialogElement;
  private readonly handle: DialogHandle;
  private id: string | null = null;

  private details: Loadable<ItemDetails> | null = null;
  private source: (Loadable<ItemSourceResponse> & { refreshing: boolean }) | null = null;
  /** O card não está no quadro: pode estar oculto (a lista de ocultos diz). null = ainda não se sabe. */
  private hiddenCard: { id: string; value: boolean | null } | null = null;

  // Estado da tela (volta ao padrão a cada card aberto).
  private showHiddenKids = false;
  private editingNote = false;
  /** Fork (Iris): a análise deste card já foi pedida (um segundo clique pagaria outra investigação). */
  private analysisAsked = false;
  /** Quem recebe o foco depois do próximo redesenho (o `data-focus` dele): o editor da nota ao abrir, o botão ao fechar. */
  private pendingFocus: string | null = null;
  /** O campo da nota e os botões dele: ficam os mesmos entre os redesenhos, para não perder o que foi digitado. */
  private note: { area: HTMLTextAreaElement; saved: string | null; sync(): void } | null = null;
  private title: { input: HTMLInputElement; saved: string; sync(): void; save(): void } | null = null;
  private busy = new Set<string>();
  /** Sobe quando algo da tela muda sem mudar os dados (um botão ocupado, abrir o editor): entra nas assinaturas. */
  private tick = 0;

  private readonly root = h('div', { class: 'bd-cm' });
  private readonly sheet = new Part('bd-cm__sheet bd-paper', 'header');
  private readonly alerts = new Part('bd-cm__alerts', 'div');
  private readonly text = new Part('bd-cm__sec bd-cm__text');
  private readonly kids = new Part('bd-cm__sec bd-cm__kids');
  private readonly links = new Part('bd-cm__sec bd-cm__links');
  private readonly comments = new Part('bd-cm__sec bd-cm__comments');
  private readonly data = new Part('bd-cm__sec bd-cm__data');
  private readonly local = new Part('bd-cm__sec bd-cm__local');
  private readonly notes = new Part('bd-cm__sec bd-cm__notes');
  private readonly status = h('p', { class: 'bd-dialog__text', role: 'status' });
  private readonly parts: readonly Part[];

  constructor(private readonly deps: BoardDeps) {
    this.handle = dialog({
      title: tr('Detalhes do card'),
      size: 'lg',
      class: 'bd-card-dialog',
      onClose: () => {
        // Fechado pelo X, pelo Esc ou pelo clique fora: o endereço acompanha.
        const was = this.id;
        this.id = null;
        this.forget();
        if (was && this.deps.url.state.card === was) this.deps.openCard(null);
      },
    });
    this.el = this.handle.el;
    this.parts = [this.sheet, this.alerts, this.text, this.kids, this.links, this.comments, this.data, this.local, this.notes];
    const main = h('div', { class: 'bd-cm__main' }, this.text.el, this.kids.el, this.links.el, this.comments.el);
    const side = h('aside', { class: 'bd-cm__side' }, this.data.el, this.local.el, this.notes.el);
    this.root.append(this.sheet.el, this.alerts.el, h('div', { class: 'bd-cm__cols' }, main, side));
    this.handle.body.append(this.status, this.root);
  }

  /** O id do card aberto, ou null. */
  get openId(): string | null {
    return this.id;
  }

  open(id: string): void {
    const other = this.id !== id;
    this.id = id;
    if (other) this.forget();
    this.render();
    this.handle.open();
    // Depois de abrir: com a janela fechada o miolo não tem rolagem para acertar, e a do card anterior voltaria.
    if (other) this.handle.body.scrollTop = 0;
  }

  close(): void {
    this.id = null;
    this.forget();
    this.handle.close();
  }

  /** Esquece o que era do card anterior (dados lidos, rascunhos, blocos desenhados). */
  private forget(): void {
    this.details = null;
    this.source = null;
    this.hiddenCard = null;
    this.showHiddenKids = false;
    this.editingNote = false;
    this.analysisAsked = false;
    this.pendingFocus = null;
    this.note = null;
    this.title = null;
    this.busy.clear();
    for (const p of this.parts) p.reset();
  }

  private touch(): void {
    this.tick++;
    this.deps.invalidate();
  }

  // ---------------------------------------------------------------- leituras

  /** Lê os detalhes (GET /items/:id) quando o card abre e de novo a cada releitura do quadro. */
  private loadDetails(id: string, key: string): void {
    if (this.details?.id === id && (this.details.key === key || this.details.loading)) return;
    const mine: Loadable<ItemDetails> = { id, key, data: this.details?.id === id ? this.details.data : null, error: null, loading: true };
    this.details = mine;
    this.deps.api
      .item(id)
      .then(
        (data) => {
          mine.data = data;
        },
        (err: unknown) => {
          mine.error = msg(err);
        },
      )
      .finally(() => {
        mine.loading = false;
        if (this.details === mine) this.deps.invalidate();
      });
  }

  /** Lê os comentários e vínculos na fonte (GET /items/:id/source); `refresh` pede a releitura na própria fonte. */
  private loadSource(id: string, key: string, refresh = false): void {
    if (this.source?.id === id && (this.source.loading || (!refresh && this.source.key === key))) return;
    const mine = { id, key, data: this.source?.id === id ? this.source.data : null, error: null as string | null, loading: true, refreshing: refresh };
    this.source = mine;
    this.deps.api
      .itemSource(id, refresh)
      .then(
        (data) => {
          mine.data = data;
          if (refresh && data.available && !data.error) this.deps.ui.announce(tr('Comentários lidos de novo na fonte.'));
        },
        (err: unknown) => {
          mine.error = msg(err);
        },
      )
      .finally(() => {
        mine.loading = false;
        mine.refreshing = false;
        if (this.source === mine) this.deps.invalidate();
      });
    this.deps.invalidate();
  }

  /** O card não está no quadro: confere se está na lista de ocultos, para oferecer "mostrar de novo". */
  private loadHidden(id: string): void {
    if (this.hiddenCard?.id === id) return;
    const mine: { id: string; value: boolean | null } = { id, value: null };
    this.hiddenCard = mine;
    this.deps.api
      .hiddenItems()
      .then(
        (res) => {
          mine.value = res.cards.some((c) => c.id === id);
        },
        () => {
          mine.value = false;
        },
      )
      .finally(() => {
        if (this.hiddenCard === mine) this.deps.invalidate();
      });
  }

  /** Roda uma ação que grava: marca o botão como ocupado e mostra o erro num aviso. */
  private async run(key: string, action: () => Promise<unknown>, done?: string): Promise<boolean> {
    if (this.busy.has(key)) return false;
    const id = this.id;
    this.busy.add(key);
    this.touch();
    try {
      await action();
      if (done) this.deps.toast('info', done);
      return true;
    } catch (err) {
      this.deps.toast('warn', msg(err));
      return false;
    } finally {
      // Outro card aberto no meio: o `forget()` já limpou.
      if (this.id === id) {
        this.busy.delete(key);
        this.touch();
      }
    }
  }

  // ---------------------------------------------------------------- desenho

  render(): void {
    const id = this.id;
    if (!id) return;
    // Com um menu ou lista aberta, refazer um bloco tiraria o botão de baixo dela: espera fechar.
    if (popoverOpen() && this.sheet.el.childElementCount) return;
    const { store } = this.deps;
    const onBoard = store.card(id);
    if (store.board || store.error) this.loadDetails(id, store.board?.generatedAt ?? '');
    const details = this.details?.id === id ? this.details : null;
    const card = onBoard ?? details?.data?.card ?? null;

    if (!card) {
      const error = details && !details.loading ? details.error : null;
      this.handle.setTitle(tr('Detalhes do card'));
      this.status.hidden = false;
      this.status.setAttribute('role', error ? 'alert' : 'status');
      this.status.textContent = error ? tr('Não deu para abrir o card: {0}', [error]) : tr('Carregando o card…');
      this.root.hidden = true;
      return;
    }
    this.status.hidden = true;
    this.root.hidden = false;
    this.handle.setTitle(`${card.ref} · ${card.title}`);

    if (!onBoard && store.board) this.loadHidden(id);
    const isHidden = !onBoard && this.hiddenCard?.id === id && this.hiddenCard.value === true;
    if (card.source !== 'local') this.loadSource(id, card.updatedAt);
    const source = this.source?.id === id ? this.source : null;

    const now = this.deps.ui.now();
    const minute = Math.floor(now / 60_000);
    const canWrite = this.deps.canWrite();
    const board = store.board;
    const header = this.deps.header();
    const pluginTags = this.deps.plugins.cardTags(card, header);
    const fields = this.deps.plugins.cardFields(card);
    const base = linkBase(card);
    const busy = [...this.busy].sort();

    this.sheet.el.className = `bd-cm__sheet bd-paper bd-paper--${paperKindOf(card)} bd-src--${card.source}`;
    // Fork (Iris): o botão "Analisar card com a Iris" só existe com a Iris ligada e na página do próprio computador.
    const irisInfo = this.deps.ui.store.snapshot?.iris;
    const iris = irisInfo && canWrite ? { blocked: chatBlocked(irisInfo, { mock: this.deps.ui.store.mock, replaying: false }), asked: this.analysisAsked, busy: this.busy.has('analyze-card') } : null;
    this.sheet.draw([card, pluginTags, board?.localStatusOptions, minute, iris], () => this.buildSheet(card, pluginTags, now, iris));
    this.alerts.draw([card.id, card.type, card.children.length, card.sourceState, card.sourceStatusMapped, card.source, details?.data?.missingSince, isHidden, canWrite, busy], () => this.buildAlerts(card, details?.data ?? null, isHidden, canWrite));
    this.text.draw([card.id, card.source, details?.data?.sections, !!details?.loading && !details.data, details?.error, base], () => this.buildText(card, details, base));
    const kidTags = card.children.map((c) => this.deps.plugins.childTags(c, header));
    this.kids.draw([card.children, kidTags, board?.hiddenChildStates, board?.localStatusOptions, this.showHiddenKids], () => this.buildKids(card, kidTags));
    this.links.draw([card.id, card.parent, card.children.map((c) => c.id), source?.data], () => this.buildLinks(card, source?.data ?? null));
    this.comments.draw([card.id, card.source, source?.data, source?.error, source?.loading, source?.refreshing, base, minute], () => this.buildComments(card, source, base, now));
    this.data.draw([card, details?.data && [details.data.createdAt, details.data.firstSeenAt, details.data.syncedAt], fields, board?.roleLabels, minute], () => this.buildData(card, details?.data ?? null, fields, now));
    this.local.draw([card, isHidden, !!onBoard, canWrite, board?.localStatusOptions, board?.repoFolders, busy, this.tick], () => this.buildLocal(card, !!onBoard, isHidden, canWrite));
    this.notes.draw([card.id, card.note, card.inboxCount, card.analysis, details?.data?.inbox, canWrite, this.editingNote, busy, this.tick, this.editingNote ? 0 : minute], () => this.buildNotes(card, details?.data ?? null, canWrite, now));
    if (this.pendingFocus) {
      const target = this.root.querySelector<HTMLElement>(`[data-focus="${this.pendingFocus}"]`);
      this.pendingFocus = null;
      target?.focus({ preventScroll: true });
    }
  }

  // ---------------------------------------------------------------- cabeçalho (a folha do card)

  private buildSheet(card: BoardCard, pluginTags: ReturnType<BoardDeps['plugins']['cardTags']>, now: number, iris: { blocked: string | null; asked: boolean; busy: boolean } | null): Built[] {
    const source = sourceLabel(card.source);
    const icon = h('span', { class: 'bd-cm__origin-icon', attrs: { 'aria-hidden': 'true' } });
    icon.innerHTML = sourceIcon(card.source);
    const origin = h('span', { class: 'bd-cm__origin' }, icon, h('span', { class: 'bd-cm__origin-text', text: `${source} · ${card.projectShort || card.project}` }));
    const url = safeUrl(card.url);
    let open: HTMLElement | null = null;
    if (url) {
      const linkIcon = h('span', { attrs: { 'aria-hidden': 'true' } });
      linkIcon.innerHTML = BOARD_ICONS.link;
      open = h('a', { class: 'bd-cm__open', attrs: { href: url, target: '_blank', rel: 'noopener noreferrer', 'data-focus': 'open-source' } }, linkIcon, h('span', { text: tr('Abrir no {0}', [source]) }));
    }
    const strip = h('div', { class: 'bd-card__strip bd-cm__strip' }, origin, iris ? this.analyzeCardButton(card, iris) : null, open);

    const sub = [card.type, card.iteration].filter(Boolean).join(' · ');
    const line = h('div', { class: 'bd-cm__line' }, h('span', { class: 'bd-card__ref', text: card.ref }), sub ? h('span', { class: 'bd-cm__type', text: sub }) : null, h('span', { class: 'bd-cm__when', text: tr('Atualizado {0}', [whenText(card.updatedAt, now)]) }));

    const status = h('div', { class: 'bd-card__row bd-cm__status' });
    status.append(tag({ text: `${source}: ${displaySourceState(card.sourceState)}`, color: SOURCE_TAG_COLOR[card.source], class: 'bd-tag--source', hint: tr('Status na fonte (coluna {0})', [statusLabel(card.sourceStatus)]) }));
    if (!card.sourceStatusMapped && card.source !== 'local') status.append(tag({ text: tr('sem coluna'), color: 'orange', icon: ICONS.warn }));
    if (card.local.claude) status.append(agentTag(card.local.claude, card.local.agent?.title || undefined));
    if (card.local.manual) {
      const color = this.deps.store.board?.localStatusOptions.find((o) => o.label === card.local.manual)?.color;
      status.append(tag({ text: card.local.manual, color, dashed: true, icon: BOARD_ICONS.pin, hint: tr('Status local (só aqui)') }));
    }
    const notes = notesState(card.inboxCount, card.analysis, now);
    if (notes) status.append(tag({ text: notes.label, color: notes.color, dashed: true, icon: BOARD_ICONS.note, class: `bd-tag--notes${notes.busy ? ' is-busy' : ''}` }));
    if (card.priority !== null) status.append(tag({ text: `P${card.priority}`, color: PRIORITY_COLOR[card.priority] ?? 'gray', hint: tr('Prioridade {0}', [card.priority]), class: 'bd-tag--prio' }));
    if (card.pinned) status.append(tag({ text: tr('fixado'), icon: BOARD_ICONS.pin }));
    if (card.createdByClaude) status.append(tag({ text: tr('criado por agente'), color: 'blue' }));
    for (const t of pluginTags) status.append(pluginTag(t));

    const workList = workTags(card);
    const work = workList.length ? h('div', { class: 'bd-card__row bd-card__work', attrs: { 'aria-label': tr('Função e projeto') } }, ...workList) : null;
    let labels: HTMLElement | null = null;
    if (card.tags.length) {
      labels = h('div', { class: 'bd-card__row bd-card__labels', attrs: { 'aria-label': tr('Tags') } });
      for (const t of card.tags) labels.append(h('span', { class: 'bd-label', text: t }));
    }
    return [strip, h('div', { class: 'bd-cm__sheet-body' }, line, status, work, labels)];
  }

  /** Fork (Iris): pede à Iris, no chat dela, a investigação do card. */
  private analyzeCardButton(card: BoardCard, iris: { blocked: string | null; asked: boolean; busy: boolean }): HTMLElement {
    const icon = h('span', { attrs: { 'aria-hidden': 'true' } });
    icon.innerHTML = irisIconSvg();
    const ask = h(
      'button',
      {
        class: 'bd-cm__open bd-cm__analyze',
        type: 'button',
        title: iris.blocked ?? (iris.asked ? tr('A resposta chega no chat da Iris.') : tr('A Iris investiga o card no repositório dele e responde no chat')),
        attrs: { 'data-focus': 'analyze-card' },
        on: {
          click: () =>
            void this.run(
              'analyze-card',
              async () => {
                await askCardAnalysis(card);
                if (this.id === card.id) this.analysisAsked = true;
              },
              tr('Análise do card pedida. A resposta chega no chat da Iris.'),
            ),
        },
      },
      icon,
      h('span', { text: iris.asked ? tr('Análise pedida à Iris') : tr('Analisar card com a Iris') }),
    );
    ask.disabled = !!iris.blocked || iris.asked || iris.busy;
    return ask;
  }

  // ---------------------------------------------------------------- avisos

  private buildAlerts(card: BoardCard, details: ItemDetails | null, isHidden: boolean, canWrite: boolean): Built[] {
    const out: Built[] = [];
    if (isHidden) {
      const show = canWrite ? button(tr('Mostrar de novo'), () => void this.setHidden(card, false), { small: true }) : null;
      if (show) {
        show.dataset.focus = 'unhide';
        show.disabled = this.busy.has('hidden');
      }
      out.push(notice('info', card.source === 'local' ? tr('Este card local está arquivado: não aparece no quadro.') : tr('Este card está oculto: não aparece no quadro.'), show));
    }
    if (details?.missingSince) {
      out.push(notice('warn', tr('O sync não devolve mais este card desde {0}. Ele pode ter sido fechado há mais tempo que a janela dos concluídos, movido ou apagado na fonte.', [dateTime(details.missingSince)])));
    }
    if (!card.sourceStatusMapped && card.source !== 'local') {
      const go = button(tr('Abrir as Configurações'), () => this.deps.openTab(TAB_SETTINGS), { small: true });
      go.dataset.focus = 'open-settings';
      out.push(notice('warn', tr('O estado "{0}" ainda não tem coluna: o card fica em "A fazer".', [displaySourceState(card.sourceState)]), go));
    }
    if (isStoryType(card.type) && card.children.length === 0) out.push(notice('warn', tr('História sem filhos')));
    return out;
  }

  // ---------------------------------------------------------------- descrição e as outras seções da fonte

  private buildText(card: BoardCard, details: Loadable<ItemDetails> | null, base: string | undefined): Built[] {
    if (!details?.data) {
      if (details?.error) {
        const retry = button(
          tr('Tentar de novo'),
          () => {
            this.details = null;
            this.deps.invalidate();
          },
          { small: true },
        );
        retry.dataset.focus = 'retry-details';
        return [heading(tr('Descrição')), notice('warn', tr('Não deu para ler a descrição: {0}', [details.error]), retry, true)];
      }
      return card.source === 'local' ? [] : [heading(tr('Descrição')), h('p', { class: 'bd-cm__muted', role: 'status', text: tr('Carregando a descrição…') })];
    }
    const sections = details.data.sections.filter((s) => s.content.trim());
    if (!sections.length) return card.source === 'local' ? [] : [heading(tr('Descrição')), h('p', { class: 'bd-cm__muted', text: tr('Sem descrição na fonte.') })];
    const out: Built[] = [];
    for (const s of sections) {
      const body = renderRich(s.format, s.content, { base, imageLabel: tr('imagem') });
      out.push(heading(sectionTitle(s.title)), h('div', { class: 'bd-cm-paper bd-paper bd-paper--white' }, body));
    }
    return out;
  }

  // ---------------------------------------------------------------- filhos

  private buildKids(card: BoardCard, kidTags: ReturnType<BoardDeps['plugins']['childTags']>[]): Built[] {
    if (!card.children.length) return [];
    const hiddenStates = this.deps.store.board?.hiddenChildStates ?? [];
    const groups = groupChildren(card.children, hiddenStates);
    const total = card.children.length;
    const count = groups.done === 1 ? tr('{0} · 1 concluído', [total]) : tr('{0} · {1} concluídos', [total, groups.done]);
    const tagsOf = new Map(card.children.map((c, i) => [c.id, kidTags[i] ?? []]));
    const row = (child: ChildSummary): HTMLElement => {
      const tags = h('span', { class: 'bd-cm-kid__tags' });
      tags.append(tag({ text: displaySourceState(child.sourceState), color: child.sourceStatus === 'done' ? 'green' : 'gray', class: 'bd-tag--xs', hint: tr('Status na fonte (coluna {0})', [statusLabel(child.sourceStatus)]) }));
      if (child.local.claude) tags.append(agentTag(child.local.claude, child.local.agent?.title || undefined, 'bd-tag--xs'));
      if (child.local.manual) {
        const color = this.deps.store.board?.localStatusOptions.find((o) => o.label === child.local.manual)?.color;
        tags.append(tag({ text: child.local.manual, color, dashed: true, class: 'bd-tag--xs' }));
      }
      if (child.mine) tags.append(tag({ text: tr('comigo'), color: 'purple', icon: BOARD_ICONS.user, class: 'bd-tag--xs', hint: tr('Meu nome está neste filho') }));
      for (const t of tagsOf.get(child.id) ?? []) {
        const el = pluginTag(t);
        el.classList.add('bd-tag--xs');
        tags.append(el);
      }
      return h(
        'button',
        {
          class: `bd-cm-kid${child.sourceStatus === 'done' ? ' is-done' : ''}${child.mine ? ' is-mine' : ''}`,
          type: 'button',
          attrs: { 'data-focus': `kid-${child.id}`, 'aria-label': tr('Detalhes de {0}: {1}', [child.ref, child.title]) },
          on: { click: () => this.deps.openCard(child.id) },
        },
        h('span', { class: 'bd-cm-kid__ref', text: child.ref }),
        h('span', { class: 'bd-cm-kid__title', text: child.title }),
        tags,
      );
    };
    const list = h('ul', { class: 'bd-cm-kids' });
    for (const c of groups.shown) list.append(h('li', {}, row(c)));
    if (this.showHiddenKids) for (const c of groups.hidden) list.append(h('li', {}, row(c)));
    let toggle: HTMLButtonElement | null = null;
    if (groups.hidden.length) {
      const n = groups.hidden.length;
      const states = [...new Set(groups.hidden.map((c) => displaySourceState(c.sourceState)))].join(', ');
      const label = this.showHiddenKids ? tr('Esconder de novo os filhos em {0}', [states]) : n === 1 ? tr('Mostrar também 1 filho em {0}', [states]) : tr('Mostrar também {0} filhos em {1}', [n, states]);
      toggle = button(
        label,
        () => {
          this.showHiddenKids = !this.showHiddenKids;
          this.deps.invalidate();
        },
        { small: true },
      );
      toggle.dataset.focus = 'kids-toggle';
      toggle.setAttribute('aria-pressed', String(this.showHiddenKids));
    }
    return [heading(tr('Filhos'), h('span', { class: 'bd-cm__count', text: count })), list.childElementCount ? list : null, toggle ? h('div', { class: 'bd-cm__actions' }, toggle) : null];
  }

  // ---------------------------------------------------------------- vínculos e comentários (lidos na fonte)

  private buildLinks(card: BoardCard, source: ItemSourceResponse | null): Built[] {
    if (!source?.available) return [];
    const links = otherLinks(source.links, card);
    if (!links.length) return [];
    const list = h('ul', { class: 'bd-cm-links' });
    links.forEach((l, i) => {
      const title = [l.ref, l.title].filter(Boolean).join(' · ') || l.url || l.label;
      const url = safeUrl(l.url);
      const itemId = l.itemId;
      let main: HTMLElement;
      if (itemId) main = h('button', { class: 'bd-cm-link__open', type: 'button', text: title, attrs: { 'data-focus': `link-${i}` }, on: { click: () => this.deps.openCard(itemId) } });
      else if (url) main = h('a', { class: 'bd-cm-link__open', text: title, attrs: { href: url, target: '_blank', rel: 'noopener noreferrer', 'data-focus': `link-${i}` } });
      else main = h('span', { class: 'bd-cm-link__open', text: title });
      list.append(
        h(
          'li',
          { class: 'bd-cm-link' },
          tag({ text: linkGroupLabel(l.group), color: l.group === 'item' ? 'blue' : l.group === 'code' ? 'purple' : 'gray', class: 'bd-tag--xs' }),
          main,
          l.label ? h('span', { class: 'bd-cm-link__label', text: l.label }) : null,
          l.state ? tag({ text: displaySourceState(l.state), class: 'bd-tag--xs' }) : null,
        ),
      );
    });
    return [heading(tr('Vínculos'), h('span', { class: 'bd-cm__count', text: String(links.length) })), list];
  }

  private buildComments(card: BoardCard, source: CardModal['source'], base: string | undefined, now: number): Built[] {
    if (card.source === 'local') return [];
    const data = source?.data ?? null;
    const reload = button(source?.refreshing ? tr('Lendo…') : tr('Reler da fonte'), () => this.loadSource(card.id, card.updatedAt, true), { small: true, icon: BOARD_ICONS.sync, title: tr('Lê de novo os comentários e os vínculos no {0}', [sourceLabel(card.source)]) });
    reload.dataset.focus = 'reload-source';
    reload.disabled = !!source?.loading;
    const count = data?.available ? h('span', { class: 'bd-cm__count', text: String(data.comments.length) }) : null;
    const head = heading(tr('Comentários'), count, h('span', { class: 'bd-cm__spacer' }), reload);
    if (!data) {
      if (source?.error) return [head, notice('warn', tr('Não deu para ler a fonte: {0}', [source.error]), null, true)];
      return [head, h('p', { class: 'bd-cm__muted', role: 'status', text: tr('Lendo os comentários na fonte…') })];
    }
    if (!data.available) return [head, h('p', { class: 'bd-cm__muted', text: data.reason })];
    const out: Built[] = [head];
    out.push(h('p', { class: 'bd-cm__muted', text: tr('Lido da fonte {0}. É lido de novo quando o card muda lá.', [whenText(data.fetchedAt, now)]) }));
    if (source?.error) out.push(notice('warn', tr('Não deu para ler a fonte: {0}', [source.error]), null, true));
    if (data.error) out.push(notice('warn', tr('A fonte não respondeu agora: esta é a última cópia guardada. {0}', [data.error])));
    if (data.note) out.push(notice('info', data.note));
    if (!data.comments.length) out.push(h('p', { class: 'bd-cm__muted', text: tr('Nenhum comentário na fonte.') }));
    else {
      const list = h('ol', { class: 'bd-cm-comments' });
      for (const c of data.comments) list.append(h('li', {}, this.comment(c, base)));
      out.push(list);
    }
    return out;
  }

  private comment(c: SourceComment, base: string | undefined): HTMLElement {
    const head = h('header', { class: 'bd-cm-comment__head' }, h('span', { class: 'bd-cm-comment__author', text: c.author || tr('alguém') }), h('span', { class: 'bd-cm-comment__at', text: dateTime(c.at) }));
    if (c.context) head.append(h('span', { class: 'bd-cm-comment__ctx', text: c.context }));
    if (c.status) head.append(tag({ text: c.status, class: 'bd-tag--xs' }));
    return h('article', { class: 'bd-cm-comment bd-paper bd-paper--yellow' }, head, renderRich(c.format, c.content, { base, imageLabel: tr('imagem') }));
  }

  // ---------------------------------------------------------------- dados do card

  private buildData(card: BoardCard, details: ItemDetails | null, fields: PluginField[], now: number): Built[] {
    const rows: [string, Node][] = [];
    const add = (label: string, value: Node | string | null) => {
      if (value === null || value === '') return;
      rows.push([label, typeof value === 'string' ? document.createTextNode(value) : value]);
    };
    add(tr('Projeto'), card.source === 'local' ? card.project : [card.origin, card.project].filter(Boolean).join(' / '));
    if (card.parent) {
      const parent = card.parent;
      add(tr('Pai'), h('button', { class: 'bd-cm__inline-link', type: 'button', text: `${parent.ref} · ${parent.title}`, attrs: { 'data-focus': 'parent' }, on: { click: () => this.deps.openCard(parent.id) } }));
    }
    add(tr('Tipo'), card.type);
    if (card.priority !== null) add(tr('Prioridade'), tag({ text: `P${card.priority}`, color: PRIORITY_COLOR[card.priority] ?? 'gray', class: 'bd-tag--prio' }));
    add(tr('Status na fonte'), `${displaySourceState(card.sourceState)} → ${statusLabel(card.sourceStatus)}`);
    add(card.source === 'gitlab' ? 'Milestone' : 'Sprint', card.iteration ?? '');
    add(tr('Meu papel'), card.roles.map((r) => roleFilterLabel(r, this.deps.store.board?.roleLabels ?? {})).join(', '));
    if (card.checklist) add(tr('Checklist'), tr('{0} de {1}', [card.checklist.done, card.checklist.total]));
    if (card.local.agent && card.local.claude) {
      const agent = card.local.agent;
      add(tr('Agente'), h('span', { class: 'bd-cm__agent' }, agentTag(card.local.claude), h('span', { class: 'bd-cm__agent-title', text: agent.title }), h('span', { class: 'bd-cm__hint', text: whenText(agent.updatedAt, now) })));
    }
    if (details) add(tr('Criado'), dateOnly(details.createdAt));
    add(tr('Atualizado na fonte'), whenText(card.updatedAt, now));
    if (details && card.source !== 'local') {
      add(tr('Primeiro sync'), dateOnly(details.firstSeenAt));
      add(tr('Último sync'), whenText(details.syncedAt, now));
    }
    for (const f of fields) {
      const value = h('span', { class: 'bd-cm__field' });
      if (typeof f.value === 'string') value.append(f.value);
      else {
        const url = safeUrl(f.value.href);
        value.append(url ? h('a', { class: 'bd-cm__inline-link', text: f.value.text, attrs: { href: url, target: '_blank', rel: 'noopener noreferrer' } }) : f.value.text);
      }
      if (f.tag) value.append(pluginTag(f.tag));
      rows.push([f.label, value]);
    }
    const dl = h('dl', { class: 'bd-cm-data' });
    for (const [label, value] of rows) dl.append(h('dt', { text: label }), h('dd', {}, value));
    return [heading(tr('Dados')), dl];
  }

  // ---------------------------------------------------------------- a camada local

  private async setHidden(card: BoardCard, hidden: boolean): Promise<void> {
    const done = hidden ? (card.source === 'local' ? tr('Card arquivado. Para mostrar de novo, vá em Configurações.') : tr('Card oculto. Para mostrar de novo, vá em Configurações.')) : tr('O card voltou para o quadro.');
    const ok = await this.run('hidden', () => this.deps.store.updateLocal(card.id, { hidden }), done);
    if (!ok || this.id !== card.id) return;
    this.hiddenCard = { id: card.id, value: hidden };
    if (!hidden) await this.deps.store.refresh();
    this.touch();
  }

  private buildLocal(card: BoardCard, onBoard: boolean, isHidden: boolean, canWrite: boolean): Built[] {
    const board = this.deps.store.board;
    const out: Built[] = [heading(tr('Só aqui'))];
    out.push(h('p', { class: 'bd-cm__muted', text: tr('Estes dados ficam só no quadro: nada daqui vai para a fonte.') }));
    const folderHint = card.repoFolder ? [repoSourceLabel(card.repoFolderSource), card.repos.length > 1 ? card.repos.map((r) => r.folder).join(', ') : (card.repoPath ?? tr('Pasta não encontrada no disco'))].filter(Boolean).join(' · ') : tr('Sem pasta: escolha uma, ou crie uma regra em Configurações.');

    if (!canWrite) {
      const dl = h('dl', { class: 'bd-cm-data' });
      dl.append(h('dt', { text: tr('Status local') }), h('dd', { text: card.local.manual ?? tr('Nenhum') }));
      dl.append(h('dt', { text: tr('Fixado') }), h('dd', { text: card.pinned ? tr('Sim') : tr('Não') }));
      dl.append(h('dt', { text: tr('Pasta do código') }), h('dd', {}, h('span', { text: card.repoFolder ?? tr('sem repo') }), h('span', { class: 'bd-cm__hint', text: folderHint })));
      out.push(dl, h('p', { class: 'bd-cm__muted', text: tr('Só leitura por aqui: os dados locais mudam na página do próprio computador.') }));
      return out;
    }

    // --- card local: título, coluna, vínculo com um card da fonte
    if (card.source === 'local' && !isHidden) out.push(this.buildLocalCard(card));

    const status = selectField({
      label: tr('Status local'),
      placeholder: tr('Nenhum'),
      clearLabel: tr('Tirar o status local'),
      emptyText: tr('Nenhuma opção: crie em Configurações.'),
      source: () => ({ options: (board?.localStatusOptions ?? []).map((o) => ({ value: o.label, label: o.label })) }),
      value: () => (card.local.manual ? [card.local.manual] : []),
      onChange: (v) => void this.run('manual', () => this.deps.store.updateLocal(card.id, { manualStatus: v[0] ?? null })),
    });
    status.button.dataset.focus = 'manual';

    const folder = selectField({
      label: tr('Pasta do código'),
      placeholder: tr('sem repo'),
      search: true,
      clearLabel: tr('Voltar para a automática'),
      emptyText: tr('Nenhuma pasta encontrada. Varra as pastas em Configurações.'),
      source: () => ({ options: (board?.repoFolders ?? []).map((f) => ({ value: f, label: f })) }),
      value: () => (card.repoFolder ? [card.repoFolder] : []),
      onChange: (v) => void this.run('folder', () => this.deps.store.updateLocal(card.id, { repoFolder: v[0] ?? null })),
    });
    folder.button.dataset.focus = 'folder';
    folder.el.append(h('p', { class: `bd-field__hint${card.repoFolder && !card.repoPath ? ' is-warn' : ''}`, text: folderHint }));

    const pin = checkbox(tr('Fixar no topo da coluna'), (on) => void this.run('pin', () => this.deps.store.updateLocal(card.id, { pinned: on })));
    pin.set(card.pinned);
    pin.input.dataset.focus = 'pin';

    out.push(h('div', { class: 'bd-cm-form' }, status.el, folder.el, pin.el));

    if (onBoard) {
      const local = card.source === 'local';
      const hide = button(
        local ? tr('Arquivar o card') : tr('Ocultar o card'),
        async () => {
          const ok = await confirmDialog(this.el, {
            title: local ? tr('Arquivar este card local?') : tr('Ocultar este card?'),
            text: local ? tr('Ele sai do quadro. Dá para mostrar de novo em Configurações.') : tr('Ele sai do quadro, mas continua na fonte e no sync. Dá para mostrar de novo em Configurações.'),
            ok: local ? tr('Arquivar') : tr('Ocultar'),
          });
          if (ok) void this.setHidden(card, true);
        },
        { small: true, icon: BOARD_ICONS.eyeOff },
      );
      hide.dataset.focus = 'hide';
      hide.disabled = this.busy.has('hidden');
      out.push(h('div', { class: 'bd-cm__actions' }, hide));
    }
    return out;
  }

  /** Os controles de um card local: mudar o título e a coluna, ou ligar a um card da fonte. */
  private buildLocalCard(card: BoardCard): HTMLElement {
    const { store } = this.deps;
    const saveTitle = () => {
      const title = this.title?.input.value.trim() ?? '';
      if (!title || title === card.title) return;
      void this.run('title', () => store.updateLocalCard(card.id, { title }), tr('Título salvo.'));
    };
    const save = button(tr('Salvar título'), saveTitle, { small: true, primary: true });
    save.dataset.focus = 'title-save';
    if (!this.title) {
      const input = h('input', { class: 'bd-input', type: 'text', attrs: { maxlength: 300, autocomplete: 'off', 'aria-label': tr('Título'), 'data-focus': 'title' } });
      input.value = card.title;
      const state = { input, saved: card.title, sync: () => undefined as void, save: () => undefined as void };
      input.addEventListener('input', () => state.sync());
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') state.save();
      });
      this.title = state;
    }
    const title = this.title;
    // O título mudou por fora (outra aba, um agente): acompanha, se ninguém mexeu no campo.
    if (title.saved !== card.title) {
      if (title.input.value === title.saved) title.input.value = card.title;
      title.saved = card.title;
    }
    title.sync = () => {
      const v = title.input.value.trim();
      save.disabled = !v || v === card.title || this.busy.has('title');
    };
    title.sync();
    title.save = saveTitle;

    const column = selectField({
      label: tr('Coluna'),
      placeholder: statusLabel(card.sourceStatus),
      search: false,
      source: () => ({ options: SOURCE_STATUSES.map((s) => ({ value: s, label: statusLabel(s) })) }),
      value: () => [card.sourceStatus],
      onChange: (v) => {
        const next = v[0] as SourceStatus | undefined;
        if (next && next !== card.sourceStatus) void this.run('column', () => store.updateLocalCard(card.id, { status: next }));
      },
    });
    column.button.dataset.focus = 'column';

    const linkBtn = button(
      tr('Vincular a um card da fonte…'),
      () => {
        const options = (store.board?.cards ?? []).filter((c) => c.source !== 'local').map((c) => ({ value: c.id, label: `${c.ref} · ${c.title}` }));
        openPicker(linkBtn, {
          options,
          selected: [],
          search: true,
          label: tr('Card da fonte'),
          emptyText: tr('Nenhum card do Azure ou do GitLab no quadro.'),
          onChange: ([target]) => void this.linkTo(card, target),
        });
      },
      { small: true, icon: BOARD_ICONS.link },
    );
    linkBtn.dataset.focus = 'link-real';
    linkBtn.setAttribute('aria-haspopup', 'listbox');
    linkBtn.setAttribute('aria-expanded', 'false');
    linkBtn.disabled = this.busy.has('link');

    return h('div', { class: 'bd-cm-form' }, h('div', { class: 'bd-field' }, h('span', { class: 'bd-field__label', text: tr('Título') }), h('div', { class: 'bd-cm__inline' }, title.input, save)), column.el, h('div', { class: 'bd-cm__actions' }, linkBtn));
  }

  private async linkTo(card: BoardCard, target: string | undefined): Promise<void> {
    const real = target ? this.deps.store.card(target) : undefined;
    if (!real) return;
    const ok = await confirmDialog(this.el, {
      title: tr('Vincular a {0}?', [real.ref]),
      text: tr('O trabalho deste card local (o selo do agente e as anotações) passa para {0}, e o card local é arquivado.', [real.ref]),
      ok: tr('Vincular'),
    });
    if (!ok) return;
    const done = await this.run('link', () => this.deps.store.updateLocalCard(card.id, { linkTo: real.id }), tr('Card vinculado a {0}.', [real.ref]));
    if (done) this.deps.openCard(real.id);
  }

  // ---------------------------------------------------------------- a nota e as anotações (Iris)

  private buildNotes(card: BoardCard, details: ItemDetails | null, canWrite: boolean, now: number): Built[] {
    const out: Built[] = [];
    const state = notesState(card.inboxCount, card.analysis, now);
    out.push(heading(tr('Anotações'), state ? tag({ text: state.label, color: state.color, dashed: true, icon: BOARD_ICONS.note, class: `bd-tag--notes${state.busy ? ' is-busy' : ''}` }) : null));

    // --- pedir à Iris para juntar as anotações
    if (canWrite) {
      const block = analyzeBlock(card, card.analysis, now);
      const why = block === 'running' ? tr('A Iris já está analisando este card.') : block === 'requested' ? tr('A análise já foi pedida.') : block === 'nothing' ? tr('Não há anotação nem nota para analisar.') : '';
      const ask = button(
        tr('Analisar Notas com a Iris'),
        () =>
          void this.run(
            'analyze',
            async () => {
              await this.deps.api.requestAnalysis(card.id);
              await this.deps.store.refresh();
            },
            tr('Análise pedida à Iris.'),
          ),
        { small: true, primary: true, title: why || tr('Pede à Iris para juntar as anotações na nota do card') },
      );
      ask.dataset.focus = 'analyze';
      ask.disabled = !!block || this.busy.has('analyze');
      out.push(h('div', { class: 'bd-cm__actions' }, ask, why ? h('span', { class: 'bd-cm__hint', text: why }) : null));
    }

    // --- a nota do card (o que a Iris juntou, ou o que foi escrito à mão)
    if (this.editingNote && canWrite) out.push(this.noteEditor(card));
    else {
      const parts = splitNote(card.note);
      const list = (title: string, items: string[], cls: string): Built => {
        if (!items.length) return null;
        const ul = h('ul', { class: `bd-cm-notelist ${cls}` });
        for (const item of items) ul.append(h('li', { text: item }));
        return h('div', { class: 'bd-cm-noteblock' }, h('h4', { class: 'bd-cm__sub', text: title }), ul);
      };
      const blocks = [list(tr('Pendências'), parts.pending, 'is-pending'), list(tr('Notas'), parts.notes, 'is-notes'), parts.free ? h('p', { class: 'bd-cm-notefree', text: parts.free }) : null].filter((n): n is Node => !!n);
      out.push(h('div', { class: 'bd-cm-notesheet bd-paper bd-paper--yellow' }, ...(blocks.length ? blocks : [h('p', { class: 'bd-cm-notefree is-empty', text: tr('Sem nota neste card.') })])));
      if (canWrite) {
        const edit = button(
          blocks.length ? tr('Editar a nota') : tr('Escrever uma nota'),
          () => {
            this.editingNote = true;
            this.pendingFocus = 'note';
            this.touch();
          },
          { small: true },
        );
        edit.dataset.focus = 'note-edit';
        out.push(h('div', { class: 'bd-cm__actions' }, edit));
      }
    }

    // --- a análise
    const analysis = card.analysis;
    out.push(h('p', { class: 'bd-cm__muted', text: analysis?.lastAnalyzedAt ? tr('Última análise da Iris: {0}', [whenText(analysis.lastAnalyzedAt, now)]) : tr('Nunca analisada pela Iris.') }));
    if (analysis?.status === 'pending' || analysis?.status === 'failed') {
      const text = analysis.status === 'failed' ? tr('A última análise falhou.') : tr('A análise está esperando a Iris.');
      out.push(notice('warn', [text, analysis.reason ? `(${analysis.reason})` : '', tr('A Iris tenta de novo uma vez por dia.')].filter(Boolean).join(' ')));
    }

    // --- a caixa de entrada: o que os agentes e eu anotamos e a Iris ainda não juntou
    const inbox = details?.inbox ?? [];
    if (inbox.length) {
      out.push(h('h4', { class: 'bd-cm__sub', text: inbox.length === 1 ? tr('1 anotação esperando a Iris') : tr('{0} anotações esperando a Iris', [inbox.length]) }));
      const list = h('ol', { class: 'bd-cm-inbox' });
      for (const entry of inbox) {
        const head = h(
          'header',
          { class: 'bd-cm-comment__head' },
          tag({ text: noteSourceLabel(entry.source), color: entry.source === 'agent' ? 'blue' : entry.source === 'user' ? 'purple' : 'cyan', class: 'bd-tag--xs' }),
          h('span', { class: 'bd-cm-comment__author', text: entry.author }),
          h('span', { class: 'bd-cm-comment__at', text: dateTime(entry.at) }),
        );
        list.append(h('li', {}, h('article', { class: 'bd-cm-entry bd-paper bd-paper--blue' }, head, h('p', { class: 'bd-cm-entry__text', text: entry.text }))));
      }
      out.push(list);
    } else if (card.inboxCount > 0 && !details) out.push(h('p', { class: 'bd-cm__muted', role: 'status', text: tr('Carregando as anotações…') }));

    return out;
  }

  private noteEditor(card: BoardCard): HTMLElement {
    if (!this.note) {
      const area = h('textarea', { class: 'bd-input bd-cm-notearea', attrs: { maxlength: NOTE_MAX, rows: 8, 'aria-label': tr('Nota do card'), 'data-focus': 'note', placeholder: tr('Pendências, decisões, onde parou…') } });
      area.value = card.note ?? '';
      const state = { area, saved: card.note, sync: () => undefined as void };
      area.addEventListener('input', () => state.sync());
      this.note = state;
    }
    const note = this.note;
    note.saved = card.note;
    const close = () => {
      this.editingNote = false;
      this.note = null;
      this.pendingFocus = 'note-edit';
      this.touch();
    };
    const save = button(
      tr('Salvar nota'),
      async () => {
        const ok = await this.run('note', () => this.deps.store.updateLocal(card.id, { note: noteValue(note.area.value) }), tr('Nota salva.'));
        if (ok && this.note === note) close();
      },
      { small: true, primary: true },
    );
    save.dataset.focus = 'note-save';
    const cancel = button(tr('Fechar'), close, { small: true });
    cancel.dataset.focus = 'note-cancel';
    const counter = h('span', { class: 'bd-cm__hint' });
    // Digitar só acerta os botões e o contador: o campo não é refeito (o cursor fica onde está).
    note.sync = () => {
      const dirty = noteDirty(note.area.value, note.saved);
      save.disabled = !dirty || this.busy.has('note');
      setButtonLabel(cancel, dirty ? tr('Descartar') : tr('Fechar'));
      counter.textContent = tr('{0} de {1} caracteres', [note.area.value.length, NOTE_MAX]);
      counter.classList.toggle('is-warn', note.area.value.length >= NOTE_MAX);
    };
    note.sync();
    return h(
      'div',
      { class: 'bd-cm-noteedit' },
      note.area,
      h('p', { class: 'bd-cm__hint', text: tr('A Iris reescreve esta nota quando analisa as anotações: guarda as pendências e as notas que ainda valem.') }),
      h('div', { class: 'bd-cm__actions' }, save, cancel, counter),
    );
  }
}
