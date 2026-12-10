// Fork (Board): os detalhes de um MR/PR (?mr=<id>), no mesmo desenho da janela do card (board/modal.ts e modal.css):
// um pedaço da ardósia visto de perto, com o MR no topo como uma folha de papel com a faixa da fonte, os títulos das
// seções em plaquinhas de madeira, a descrição e os comentários em folhas pregadas e os dados em giz. À esquerda, a
// descrição e os comentários lidos na fonte (GET /api/board/merge-requests/:id/comments; "Atualizar" relê com
// ?refresh=1); à direita, os dados e os cards ligados. No rodapé, as ações dos plugins.
//
// Num PR do GitHub de um repositório da lista de escrita (`mr.writable`), na página do próprio computador, a janela
// também escreve: logo abaixo da folha, os botões Mergear, Editar e Fechar/Reabrir (os dois que não têm volta fácil
// pedem confirmação); no fim dos comentários, o campo para comentar. O Mergear fica desligado enquanto o servidor diz
// que o merge tem que esperar (o job que grava a versão ainda roda no repositório): a janela pergunta ao abrir, de
// novo a cada poucos segundos enquanto está bloqueado, e mais uma vez no clique.
//
// A descrição e os comentários vêm da fonte e não são confiáveis: passam pelo texto rico do quadro (board/richtext.ts
// e board/sanitize.ts, os mesmos do modal do card). Nada entra por innerHTML.
import { tr } from '../../../shared/i18n';
import type { MergeRequestView, MrEditRequest, MrLinkView, MrWriteResponse, SourceComment } from '../../../shared/board';
import { h, setText } from '../ui/dom';
import { pixelFontSafe, sourceLabel } from './labels';
import './modal.css';
import { mrRoleLabel, type MrEntry } from './mrs-model';
import type { MrCommentsState, MrsStore } from './mrs-store';
import { isOpenThread, safeHttpUrl } from './mrs-text';
import { actionControl, externalLink, mergeTag, pluginFieldValue, reviewerTag, sourceTextBlock, statusTags } from './mrs-ui';
import { BOARD_ICONS, sourceIcon } from './sprites';
import type { BoardDeps } from './types';
import { button, confirmDialog, dialog, field, pluginTag, tag, textInput, whenText, type DialogHandle } from './ui';

/** O GitHub aceita 65536 caracteres; o servidor do quadro, até 60000. */
const MAX_TEXT = 60_000;

const textArea = (opts: { rows: number; label?: string; placeholder?: string }): HTMLTextAreaElement =>
  h('textarea', { class: 'bd-input bd-mr-write__text', attrs: { rows: opts.rows, maxlength: MAX_TEXT, 'aria-label': opts.label, placeholder: opts.placeholder, spellcheck: 'true' } }) as HTMLTextAreaElement;

/** O título de uma seção, numa plaquinha de madeira (como no modal do card). */
function plate(label: string, ...extra: (Node | null)[]): HTMLElement {
  const safe = pixelFontSafe(label.toLowerCase());
  return h('div', { class: 'bd-cm__head' }, h('h3', { class: `bd-plate bd-cm__plate${safe ? '' : ' is-plain'}`, text: label }), ...extra.filter((n): n is Node => !!n));
}

const chalk = (text: string, role?: 'status'): HTMLElement => h('p', { class: 'bd-cm__muted', text, ...(role ? { role } : {}) });

/** Um texto de tempo ("há 2 h (02/12 14:30)") que é refeito a cada redesenho. */
interface TimeRef {
  el: HTMLElement;
  iso: string | null;
  /** Texto com {0} no lugar do tempo. */
  format?: (when: string) => string;
}

/** De quanto em quanto tempo a janela pergunta de novo se o merge já pode ir, enquanto está bloqueado. */
const MERGE_CHECK_MS = 10_000;

type Busy = 'comment' | 'edit' | 'state' | 'merge';
type SectionKey = 'sheet' | 'actions' | 'info' | 'links' | 'description' | 'comments' | 'footer' | 'notice';
const NO_SIGS = (): Record<SectionKey, string> => ({ sheet: '', actions: '', info: '', links: '', description: '', comments: '', footer: '', notice: '' });

export class MrDetail {
  readonly el: HTMLDialogElement;
  private readonly handle: DialogHandle;
  private readonly sheet: HTMLElement;
  private readonly actions: HTMLElement;
  private readonly info: HTMLElement;
  private readonly links: HTMLElement;
  private readonly description: HTMLElement;
  private readonly comments: HTMLElement;
  private readonly notice: HTMLElement;
  private readonly root: HTMLElement;
  private id: string | null = null;
  private sigs = NO_SIGS();
  private times: { sheet: TimeRef[]; info: TimeRef[]; comments: TimeRef[] } = { sheet: [], info: [], comments: [] };
  /** O comentário que está sendo escrito (sobrevive aos redesenhos) e a escrita em andamento. */
  private draft = '';
  private busy: Busy | null = null;
  /** O que o servidor disse sobre o merge do PR aberto: `blocked` undefined enquanto a primeira resposta não chega. */
  private check: { id: string; blocked: string | null | undefined } | null = null;
  private checkTimer: ReturnType<typeof setTimeout> | null = null;

  /** `entryOf`: o MR com o status já decidido (núcleo ou plugin); undefined se não está na lista. */
  constructor(
    private readonly deps: BoardDeps,
    private readonly mrs: MrsStore,
    private readonly entryOf: (id: string) => MrEntry | undefined,
  ) {
    this.handle = dialog({
      title: tr('Detalhes do merge request'),
      size: 'lg',
      class: 'bd-card-dialog bd-mr-dialog',
      onClose: () => {
        // Fechado pelo X, pelo Esc ou pelo clique fora: o endereço acompanha.
        const was = this.id;
        this.id = null;
        this.stopCheck();
        this.mrs.watchComments(null);
        if (was && this.deps.url.state.mr === was) this.deps.openMr(null);
      },
    });
    this.el = this.handle.el;
    this.sheet = h('header', { class: 'bd-cm__sheet bd-paper bd-paper--white' });
    this.actions = h('div', { class: 'bd-mr-acts', hidden: true, role: 'group', attrs: { 'aria-label': tr('Ações no pull request') } });
    this.info = h('section', { class: 'bd-cm__sec', attrs: { 'aria-label': tr('Dados do merge request') } });
    this.links = h('section', { class: 'bd-cm__sec' });
    this.description = h('section', { class: 'bd-cm__sec' });
    this.comments = h('section', { class: 'bd-cm__sec' });
    this.notice = h('div', { class: 'bd-cm bd-mr-detail__notice', hidden: true });
    // Como no modal do card: o texto à esquerda, os dados à direita (uma coluna só em tela estreita).
    const cols = h('div', { class: 'bd-cm__cols' }, h('div', { class: 'bd-cm__main' }, this.description, this.comments), h('aside', { class: 'bd-cm__side' }, this.info, this.links));
    this.root = h('div', { class: 'bd-cm bd-mr-detail' }, this.sheet, this.actions, cols);
    this.handle.body.append(this.notice, this.root);
  }

  /** O id do MR aberto, ou null. */
  get openId(): string | null {
    return this.id;
  }

  open(id: string): void {
    if (this.id !== id) this.draft = '';
    this.id = id;
    this.sigs = NO_SIGS();
    this.handle.body.scrollTop = 0;
    this.render();
    this.handle.open();
  }

  close(): void {
    this.id = null;
    this.stopCheck();
    this.mrs.watchComments(null);
    this.handle.close();
  }

  render(): void {
    const id = this.id;
    if (!id) return;
    const { mrs } = this;
    const entry = this.entryOf(id);
    const now = this.deps.ui.now();

    if (!entry) {
      // Ainda carregando, a leitura falhou, ou o MR saiu da janela de dias (um link antigo).
      const kind = !mrs.data ? (mrs.error ? 'error' : 'loading') : 'missing';
      this.setSection('notice', `${kind}|${mrs.error ?? ''}|${mrs.data?.days ?? ''}`, () => {
        const text =
          kind === 'loading'
            ? tr('Carregando o merge request…')
            : kind === 'error'
              ? tr('Não deu para ler os merge requests: {0}', [mrs.error ?? ''])
              : tr('Este merge request não está na lista: ele pode ter saído da janela dos últimos {0} dias, ou ainda não foi sincronizado.', [mrs.data?.days ?? 0]);
        this.notice.replaceChildren(h('p', { class: 'bd-cm__muted', role: kind === 'loading' ? 'status' : 'alert', text }));
      });
      this.notice.hidden = false;
      this.root.hidden = true;
      this.handle.setTitle(tr('Detalhes do merge request'));
      this.setSection('footer', 'none', () => this.handle.footer.replaceChildren());
      return;
    }
    this.notice.hidden = true;
    this.root.hidden = false;
    this.sigs.notice = '';

    const { mr } = entry;
    const { plugins } = this.deps;
    mrs.watchComments(id);
    this.handle.setTitle(`${mr.ref} · ${mr.title}`);

    const tags = plugins.mrTags(mr);
    const fields = plugins.mrFields(mr);
    const actions = plugins.mrActions(mr);
    const base = JSON.stringify([mr, entry.label, entry.color, plugins.loadedRev]);
    const canWrite = !!mr.writable && this.deps.canWrite();

    this.setSection('sheet', JSON.stringify([base, tags]), () => this.buildSheet(entry, tags));
    if (canWrite && mr.status === 'open') {
      if (this.check?.id !== id) void this.runCheck(id);
    } else this.stopCheck();
    this.setSection('actions', JSON.stringify([base, canWrite, this.busy, this.check]), () => this.buildActions(mr, canWrite));
    this.setSection('info', JSON.stringify([base, fields]), () => this.buildInfo(entry, fields));
    this.setSection('links', JSON.stringify(mr.links), () => this.buildLinks(mr.links));
    this.setSection('description', mr.description ?? '', () => this.buildDescription(mr.description));
    const c = mrs.comments?.id === id ? mrs.comments : null;
    this.setSection('comments', JSON.stringify([id, c, canWrite, this.busy]), () => this.buildComments(id, c, canWrite));
    this.setSection('footer', JSON.stringify([base, actions.map((a) => [a.label, a.href ?? null, !!a.primary, !!a.run])]), () => this.buildFooter(actions));

    for (const t of [...this.times.sheet, ...this.times.info, ...this.times.comments]) {
      const when = whenText(t.iso, now);
      setText(t.el, t.format ? t.format(when) : when);
    }
  }

  /** Refaz uma parte só quando o que ela mostra mudou, sem tirar o foco de quem está nela. */
  private setSection(key: SectionKey, sig: string, build: () => void): void {
    if (this.sigs[key] === sig) return;
    this.sigs[key] = sig;
    const host = key === 'footer' ? this.handle.footer : this[key];
    const focusKey = host.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.focus : undefined;
    build();
    if (focusKey) host.querySelector<HTMLElement>(`[data-focus="${focusKey}"]`)?.focus({ preventScroll: true });
  }

  private time(iso: string | null, bucket: TimeRef[], format?: (when: string) => string, cls = 'bd-mr-time'): HTMLElement {
    const el = h('span', { class: cls });
    bucket.push({ el, iso, format });
    return el;
  }

  // ---------------------------------------------------------------- a folha do MR

  private buildSheet(entry: MrEntry, tags: ReturnType<BoardDeps['plugins']['mrTags']>): void {
    const { mr } = entry;
    this.times.sheet = [];
    const source = sourceLabel(mr.source);
    this.sheet.className = `bd-cm__sheet bd-paper bd-paper--white bd-src--${mr.source}`;

    const icon = h('span', { class: 'bd-cm__origin-icon', attrs: { 'aria-hidden': 'true' } });
    icon.innerHTML = sourceIcon(mr.source);
    // No GitHub o projeto já traz o dono ("acme/loja-web").
    const origin = h('span', { class: 'bd-cm__origin' }, icon, h('span', { class: 'bd-cm__origin-text', text: `${source} · ${mr.source === 'github' ? mr.project : mr.repo}` }));
    const url = safeHttpUrl(mr.url);
    let open: HTMLElement | null = null;
    if (url) {
      const linkIcon = h('span', { attrs: { 'aria-hidden': 'true' } });
      linkIcon.innerHTML = BOARD_ICONS.link;
      open = h('a', { class: 'bd-cm__open', attrs: { href: url, target: '_blank', rel: 'noopener noreferrer', 'data-focus': 'open-source' } }, linkIcon, h('span', { text: tr('Abrir no {0}', [source]) }));
    }
    const strip = h('div', { class: 'bd-card__strip bd-cm__strip' }, origin, open);

    const line = h(
      'div',
      { class: 'bd-cm__line' },
      h('span', { class: 'bd-card__ref', text: mr.ref }),
      h('span', { class: 'bd-cm__type', text: tr('por {0}', [mr.author]) }),
      this.time(mr.updatedAt, this.times.sheet, (when) => tr('Atualizado {0}', [when]), 'bd-cm__when'),
    );
    const title = h('p', { class: 'bd-mr-sheet__title', text: mr.title });
    const status = h('div', { class: 'bd-card__row bd-cm__status' }, ...statusTags(entry), ...[mergeTag(entry)].filter((el): el is HTMLElement => !!el), ...tags.map((t) => pluginTag(t)));
    const branches = h(
      'span',
      { class: 'bd-mr__branches', attrs: { 'aria-label': tr('Da branch {0} para {1}', [mr.sourceBranch, mr.targetBranch]) } },
      h('span', { class: 'bd-mr__branch', text: mr.sourceBranch }),
      h('span', { class: 'bd-mr__arrow', text: '→', attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'bd-mr__branch', text: mr.targetBranch }),
    );
    this.sheet.replaceChildren(strip, h('div', { class: 'bd-cm__sheet-body' }, line, title, status, branches));
  }

  // ---------------------------------------------------------------- as ações de escrita, em destaque

  /** Um botão grande de pixel (mrs.css `.bd-mr-act`): `kind` dá a cor. */
  private actButton(kind: 'merge' | 'edit' | 'close' | 'reopen', label: string, focus: string, onClick: () => void, opts: { disabled?: boolean; title?: string } = {}): HTMLButtonElement {
    const safe = pixelFontSafe(label.toLowerCase());
    const btn = h('button', { class: `bd-mr-act bd-mr-act--${kind}${safe ? '' : ' is-plain'}`, type: 'button', text: label, title: opts.title, attrs: { 'data-focus': focus }, on: { click: onClick } });
    btn.disabled = this.busy !== null || !!opts.disabled;
    return btn;
  }

  private buildActions(mr: MergeRequestView, canWrite: boolean): void {
    const show = canWrite && mr.status !== 'merged';
    this.actions.hidden = !show;
    if (!show) return this.actions.replaceChildren();
    const nodes: Node[] = [];
    let note: string | null = null;
    if (mr.status === 'open') {
      // O que o PR já mostra (rascunho, conflito) vem antes do que o servidor conferiu (o job da versão).
      const checked = this.check?.id === mr.id ? this.check.blocked : undefined;
      note = this.mergeBlock(mr) ?? checked ?? null;
      const checking = !note && checked === undefined;
      nodes.push(this.actButton('merge', this.busy === 'merge' ? tr('Mergeando…') : tr('Mergear'), 'write-merge', () => void this.merge(mr), { disabled: !!note || checking, title: note ?? (checking ? tr('Conferindo se o merge pode ir…') : tr('Mergear em {0} (pede confirmação)', [mr.targetBranch])) }));
    }
    nodes.push(this.actButton('edit', tr('Editar'), 'write-edit', () => this.openEdit(mr), { title: tr('Mudar o título, a descrição ou a branch de destino no GitHub') }));
    const closing = mr.status === 'open';
    nodes.push(this.actButton(closing ? 'close' : 'reopen', this.busy === 'state' ? tr('Enviando…') : closing ? tr('Fechar o PR') : tr('Reabrir o PR'), 'write-state', () => void this.toggleState(mr)));
    // Por que o merge está desligado, escrito ao lado (a dica do botão não aparece no toque).
    if (note) nodes.push(h('span', { class: 'bd-mr-acts__note', text: note }));
    this.actions.replaceChildren(...nodes);
  }

  // ---------------------------------------------------------------- os dados e os cards ligados

  private buildInfo(entry: MrEntry, fields: ReturnType<BoardDeps['plugins']['mrFields']>): void {
    const { mr } = entry;
    this.times.info = [];
    const rows: [string, HTMLElement | string][] = [];
    const status = h('span', { class: 'bd-mr-field' }, ...statusTags(entry), h('span', { class: 'bd-mr-field__muted', text: tr('na fonte: {0}', [mr.sourceState]) }));
    rows.push([tr('Status'), status]);
    // Os campos dos plugins vêm logo depois do status (é onde um plugin explica o status que pôs).
    for (const f of fields) rows.push([f.label, pluginFieldValue(f)]);
    // No GitHub o projeto já traz o dono ("acme/loja-web").
    rows.push([tr('Projeto'), mr.source === 'github' ? mr.project : `${mr.origin} / ${mr.project}`]);
    rows.push([tr('Repositório'), mr.repo]);
    rows.push([tr('Autor'), mr.author]);
    rows.push([tr('Meu papel'), mr.roles.map(mrRoleLabel).join(', ') || '—']);
    rows.push([tr('Revisores'), mr.reviewers.length ? h('span', { class: 'bd-mr-field' }, ...mr.reviewers.map(reviewerTag)) : '—']);
    const merge = mergeTag(entry, true);
    rows.push([tr('Merge'), merge ? h('span', { class: 'bd-mr-field' }, merge, h('span', { class: 'bd-mr-field__muted', text: mr.mergeStatus ?? '' })) : '—']);
    if (mr.mergeCommit) rows.push([tr('Commit do merge'), h('code', { class: 'bd-mr-code', text: mr.mergeCommit.slice(0, 12), title: mr.mergeCommit })]);
    rows.push([tr('Criado'), this.time(mr.createdAt, this.times.info)]);
    rows.push([tr('Atualizado'), this.time(mr.updatedAt, this.times.info)]);
    if (mr.closedAt) rows.push([mr.status === 'merged' ? tr('Mergeado') : tr('Fechado'), this.time(mr.closedAt, this.times.info)]);
    rows.push([tr('Sincronizado'), this.time(mr.syncedAt, this.times.info)]);

    const dl = h('dl', { class: 'bd-cm-data' });
    for (const [label, value] of rows) dl.append(h('dt', { text: label }), typeof value === 'string' ? h('dd', { text: value }) : h('dd', {}, value));
    this.info.replaceChildren(plate(tr('Dados')), dl);
  }

  private buildLinks(links: readonly MrLinkView[]): void {
    const head = plate(tr('Cards ligados'), h('span', { class: 'bd-cm__count', text: String(links.length) }));
    if (!links.length) {
      this.links.replaceChildren(head, chalk(tr('Nenhum card ligado a este MR')));
      return;
    }
    const list = h('ul', { class: 'bd-cm-links' });
    for (const link of links) {
      const url = safeHttpUrl(link.url);
      const text = `${link.ref} · ${link.title}`;
      let main: HTMLElement;
      if (link.stored) {
        main = h('button', { class: 'bd-cm-link__open', type: 'button', text, attrs: { 'data-focus': `link-${link.itemId}`, 'aria-haspopup': 'dialog', 'aria-label': tr('Abrir o card {0}: {1}', [link.ref, link.title]) }, on: { click: () => this.deps.openCard(link.itemId) } });
      } else if (url) {
        main = externalLink(text, url, 'bd-cm-link__open');
        main.dataset.focus = `link-${link.itemId}`;
        main.setAttribute('aria-label', tr('Abrir {0} na fonte (fora do quadro): {1}', [link.ref, link.title]));
      } else {
        main = h('span', { class: 'bd-cm-link__open', text });
      }
      const row = h('div', { class: 'bd-cm-link' }, main);
      if (link.type) row.append(tag({ text: link.type, color: 'gray', class: 'bd-tag--xs' }));
      if (link.state) row.append(tag({ text: link.state.split('::').pop() ?? link.state, color: 'blue', class: 'bd-tag--xs' }));
      if (!link.stored) row.append(h('span', { class: 'bd-cm-link__label', text: tr('fora do quadro') }));
      list.append(h('li', {}, row));
    }
    this.links.replaceChildren(head, list);
  }

  // ---------------------------------------------------------------- a descrição e os comentários

  private buildDescription(description: string | null): void {
    const text = (description ?? '').trim();
    this.description.replaceChildren(plate(tr('Descrição')), text ? h('div', { class: 'bd-cm-paper bd-paper bd-paper--white' }, sourceTextBlock('markdown', text)) : chalk(tr('Sem descrição')));
  }

  private buildComments(id: string, c: MrCommentsState | null, canWrite: boolean): void {
    this.times.comments = [];
    const data = c?.data ?? null;
    const count = data?.comments.length ?? 0;
    const open = data?.comments.filter((x) => isOpenThread(x.status)).length ?? 0;
    const head = plate(tr('Comentários'), data ? h('span', { class: 'bd-cm__count', text: String(count) }) : null);
    if (open > 0) head.append(tag({ text: open === 1 ? tr('1 em aberto') : tr('{0} em aberto', [open]), color: 'orange', hint: tr('Threads de revisão ainda não resolvidas') }));
    const parts: HTMLElement[] = [head];

    if (!c || (c.loading && !data)) {
      parts.push(chalk(tr('Lendo os comentários na fonte…'), 'status'));
    } else if (!data) {
      const retry = button(tr('Tentar de novo'), () => void this.refresh(id), { small: true, icon: BOARD_ICONS.sync });
      retry.dataset.focus = 'comments-refresh';
      parts.push(this.warn(tr('Não deu para ler os comentários: {0}', [c.error ?? '']), retry));
    } else {
      const refresh = button(c.refreshing ? tr('Atualizando…') : tr('Atualizar'), () => void this.refresh(id), { small: true, icon: BOARD_ICONS.sync, title: tr('Ler os comentários de novo na fonte') });
      refresh.dataset.focus = 'comments-refresh';
      refresh.disabled = c.refreshing;
      head.append(h('span', { class: 'bd-cm__spacer' }), this.time(data.fetchedAt, this.times.comments, (when) => tr('Lido da fonte {0}', [when]), 'bd-cm__hint'), refresh);
      const problem = c.error ?? data.error;
      if (problem) parts.push(this.warn(tr('A fonte não respondeu agora ({0}): esta é a última cópia.', [problem])));
      if (!count) parts.push(chalk(tr('Nenhum comentário')));
      else {
        const list = h('ol', { class: 'bd-cm-comments' });
        for (const comment of data.comments) list.append(h('li', {}, this.comment(comment)));
        parts.push(list);
      }
    }
    if (canWrite) parts.push(this.commentForm(id));
    this.comments.replaceChildren(...parts);
  }

  private warn(text: string, action?: HTMLElement): HTMLElement {
    return h('div', { class: 'bd-cm-note', role: 'alert' }, h('p', { class: 'bd-cm-note__text', text }), action ? h('div', { class: 'bd-cm-note__actions' }, action) : null);
  }

  /** Um comentário numa folha pregada; a thread de revisão ainda em aberto vem na folha com a borda de aviso. */
  private comment(c: SourceComment): HTMLElement {
    const open = isOpenThread(c.status);
    const head = h('header', { class: 'bd-cm-comment__head' }, h('span', { class: 'bd-cm-comment__author', text: c.author }), this.time(c.at, this.times.comments, undefined, 'bd-cm-comment__at'));
    if (c.context) head.append(h('span', { class: 'bd-cm-comment__ctx', text: c.context, attrs: { 'aria-label': tr('No arquivo {0}', [c.context]) } }));
    if (c.status) head.append(tag({ text: c.status, color: open ? 'orange' : 'green', class: 'bd-tag--xs' }));
    return h('article', { class: `bd-cm-comment bd-paper bd-paper--yellow${open ? ' is-warn' : ''}` }, head, sourceTextBlock(c.format === 'html' ? 'html' : 'markdown', c.content));
  }

  /** O campo para comentar no PR (só com escrita). */
  private commentForm(id: string): HTMLElement {
    const busy = this.busy === 'comment';
    const input = textArea({ rows: 3, label: tr('Novo comentário'), placeholder: tr('Escreva um comentário (Markdown)…') });
    input.value = this.draft;
    input.dataset.focus = 'comment-text';
    input.disabled = busy;
    const send = button(busy ? tr('Enviando…') : tr('Comentar'), () => void submit(), { small: true, primary: true });
    send.dataset.focus = 'comment-send';
    send.disabled = busy || !this.draft.trim();
    const submit = async () => {
      const body = this.draft.trim();
      if (!body || this.busy) return;
      if (await this.write('comment', () => this.deps.api.mrComment(id, body), tr('Comentário publicado no GitHub'))) {
        this.draft = '';
        this.sigs.comments = '';
        this.render();
      }
    };
    input.addEventListener('input', () => {
      this.draft = input.value;
      send.disabled = this.busy !== null || !this.draft.trim();
    });
    // Ctrl+Enter envia, como no GitHub.
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        void submit();
      }
    });
    return h('div', { class: 'bd-mr-write' }, input, h('div', { class: 'bd-mr-write__foot' }, h('span', { class: 'bd-cm__hint', text: tr('Vai para o GitHub com a sua conta. Ctrl+Enter envia.') }), send));
  }

  // ---------------------------------------------------------------- escrever no GitHub

  /**
   * Faz uma escrita: marca a janela como ocupada, põe o MR relido na lista e conta o resultado. Devolve se deu certo.
   */
  private async write(kind: Busy, call: () => Promise<MrWriteResponse>, done: string): Promise<boolean> {
    if (this.busy) return false;
    this.busy = kind;
    this.render();
    try {
      const res = await call();
      this.mrs.applyWrite(res);
      this.deps.toast('success', done);
      return true;
    } catch (err) {
      this.deps.toast('warn', (err as Error).message);
      return false;
    } finally {
      this.busy = null;
      this.render();
    }
  }

  /** A janela de editar: título, destino e descrição. Só o que mudou é enviado. */
  private openEdit(mr: MergeRequestView): void {
    const title = textInput({ maxLength: 256 });
    title.value = mr.title;
    const target = textInput({ maxLength: 250 });
    target.value = mr.targetBranch;
    const description = textArea({ rows: 12 });
    description.value = mr.description ?? '';
    const d = dialog({ title: tr('Editar {0}', [mr.ref]), size: 'md', class: 'bd-mr-edit', onClose: () => d.el.remove() });
    const save = button(tr('Salvar no GitHub'), () => void submit(), { primary: true });
    const submit = async () => {
      const patch: MrEditRequest = {};
      if (title.value.trim() !== mr.title) patch.title = title.value.trim();
      if (target.value.trim() !== mr.targetBranch) patch.targetBranch = target.value.trim();
      if (description.value !== (mr.description ?? '')) patch.description = description.value;
      if (!Object.keys(patch).length) return d.close();
      if (!title.value.trim() || !target.value.trim()) return this.deps.toast('warn', tr('O título e a branch de destino não podem ficar vazios.'));
      save.disabled = true;
      const ok = await this.write('edit', () => this.deps.api.mrEdit(mr.id, patch), tr('{0} atualizado no GitHub', [mr.ref]));
      save.disabled = false;
      if (ok) d.close();
    };
    d.body.append(field(tr('Título'), title), field(tr('Branch de destino'), target), field(tr('Descrição'), description, { hint: tr('Markdown, como no GitHub.') }));
    d.footer.append(button(tr('Cancelar'), () => d.close()), save);
    this.deps.root.append(d.el);
    d.open();
    title.focus({ preventScroll: true });
  }

  private async toggleState(mr: MergeRequestView): Promise<void> {
    const closing = mr.status === 'open';
    const ok = await confirmDialog(this.deps.root, {
      title: closing ? tr('Fechar {0} sem mergear?', [mr.ref]) : tr('Reabrir {0}?', [mr.ref]),
      text: closing ? tr('O pull request é fechado no GitHub e a branch continua lá. Dá para reabrir depois.') : tr('O pull request volta a ficar aberto no GitHub.'),
      ok: closing ? tr('Fechar o PR') : tr('Reabrir o PR'),
      danger: closing,
    });
    if (!ok) return;
    await this.write('state', () => this.deps.api.mrEdit(mr.id, { state: closing ? 'closed' : 'open' }), closing ? tr('{0} fechado no GitHub', [mr.ref]) : tr('{0} reaberto no GitHub', [mr.ref]));
  }

  /** Pergunta ao servidor se o merge do PR pode ir, e repete enquanto a resposta for "espere". */
  private async runCheck(id: string): Promise<string | null> {
    if (this.checkTimer) clearTimeout(this.checkTimer);
    this.checkTimer = null;
    if (this.check?.id !== id) this.check = { id, blocked: undefined };
    let blocked: string | null;
    try {
      blocked = (await this.deps.api.mrMergeCheck(id)).blocked;
    } catch (err) {
      blocked = tr('Não deu para conferir se o merge pode ir: {0}', [(err as Error).message]);
    }
    // A janela mudou de MR (ou fechou) enquanto a resposta vinha.
    if (this.id !== id || this.check?.id !== id) return blocked;
    this.check = { id, blocked };
    if (blocked) this.checkTimer = setTimeout(() => void this.runCheck(id), MERGE_CHECK_MS);
    this.render();
    return blocked;
  }

  private stopCheck(): void {
    if (this.checkTimer) clearTimeout(this.checkTimer);
    this.checkTimer = null;
    this.check = null;
  }

  private async merge(mr: MergeRequestView): Promise<void> {
    const sha = mr.headSha;
    if (!sha) return;
    // Um job pode ter começado depois da última conferência.
    const blocked = await this.runCheck(mr.id);
    if (blocked) return this.deps.toast('warn', blocked);
    if (this.id !== mr.id) return;
    const ok = await confirmDialog(this.deps.root, {
      title: tr('Mergear {0}?', [mr.ref]),
      text: tr('"{0}": a branch {1} entra em {2} com um merge commit (ponta {3}). Isto não tem volta. Se o PR ganhou commit depois do que está na tela, o GitHub recusa.', [mr.title, mr.sourceBranch, mr.targetBranch, sha.slice(0, 12)]),
      ok: tr('Mergear em {0}', [mr.targetBranch]),
      danger: true,
    });
    if (!ok) return;
    await this.write('merge', () => this.deps.api.mrMerge(mr.id, sha), tr('{0} mergeado em {1}', [mr.ref, mr.targetBranch]));
  }

  /** Por que o merge não está disponível agora (null: está). */
  private mergeBlock(mr: MergeRequestView): string | null {
    if (mr.draft) return tr('É um rascunho: marque como pronto no GitHub antes de mergear.');
    if (mr.mergeStatus === 'dirty') return tr('Há conflitos com a branch de destino: resolva antes de mergear.');
    if (!mr.headSha) return tr('O commit da ponta ainda não foi lido: sincronize os MRs.');
    return null;
  }

  // ---------------------------------------------------------------- rodapé e releitura

  /** O rodapé: só as ações dos plugins (o link para a fonte está na faixa da folha). */
  private buildFooter(actions: ReturnType<BoardDeps['plugins']['mrActions']>): void {
    const controls = actions.map((a) => actionControl(this.deps, a)).filter((c): c is HTMLElement => !!c);
    controls.forEach((c, i) => (c.dataset.focus = `action-${i}`));
    this.handle.footer.replaceChildren(...controls);
  }

  /** O "Atualizar" dos comentários: lê na fonte agora e conta o resultado. */
  private async refresh(id: string): Promise<void> {
    try {
      const fresh = await this.mrs.refreshComments(id);
      if (this.id !== id) return;
      if (fresh.error) this.deps.toast('warn', tr('A fonte não respondeu agora: {0}', [fresh.error]));
      else this.deps.toast('success', tr('Comentários lidos da fonte agora'));
    } catch (err) {
      if (this.id !== id) return;
      this.deps.toast('warn', tr('Não deu para ler os comentários: {0}', [(err as Error).message]));
    }
  }
}
