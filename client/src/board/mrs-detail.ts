// Fork (Board): os detalhes de um MR/PR (?mr=<id>): uma janela com os dados (status, projeto, branches, pessoas,
// revisores, merge, datas e os campos dos plugins), os cards ligados, a descrição e os comentários lidos na fonte
// (GET /api/board/merge-requests/:id/comments; "Atualizar" relê com ?refresh=1). No rodapé, as ações dos plugins e o
// link para a fonte.
//
// Num PR do GitHub de um repositório da lista de escrita (`mr.writable`), na página do próprio computador, a janela
// também escreve: um campo para comentar, e no rodapé editar, fechar ou reabrir e mergear (com confirmação).
//
// A descrição e os comentários vêm da fonte e não são confiáveis: passam pelo texto rico do quadro (board/richtext.ts
// e board/sanitize.ts, os mesmos do modal do card). Nada entra por innerHTML.
import { tr } from '../../../shared/i18n';
import type { MergeRequestView, MrEditRequest, MrLinkView, MrWriteResponse, SourceComment } from '../../../shared/board';
import { h, setText } from '../ui/dom';
import { sourceLabel } from './labels';
import { mrRoleLabel, type MrEntry } from './mrs-model';
import type { MrCommentsState, MrsStore } from './mrs-store';
import { isOpenThread, safeHttpUrl } from './mrs-text';
import { MR_SOURCE_COLOR, actionControl, externalLink, mergeTag, pluginFieldValue, reviewerTag, sourceTextBlock, statusTags } from './mrs-ui';
import { BOARD_ICONS, sourceIcon } from './sprites';
import type { BoardDeps } from './types';
import { button, confirmDialog, dialog, field, linkButton, pluginTag, tag, textInput, whenText, type DialogHandle } from './ui';

/** O GitHub aceita 65536 caracteres; o servidor do quadro, até 60000. */
const MAX_TEXT = 60_000;

const textArea = (opts: { rows: number; label?: string; placeholder?: string }): HTMLTextAreaElement =>
  h('textarea', { class: 'bd-input bd-mr-write__text', attrs: { rows: opts.rows, maxlength: MAX_TEXT, 'aria-label': opts.label, placeholder: opts.placeholder, spellcheck: 'true' } }) as HTMLTextAreaElement;

/** Um texto de tempo ("há 2 h (02/12 14:30)") que é refeito a cada redesenho. */
interface TimeRef {
  el: HTMLElement;
  iso: string | null;
  /** Texto com {0} no lugar do tempo. */
  format?: (when: string) => string;
}

export class MrDetail {
  readonly el: HTMLDialogElement;
  private readonly handle: DialogHandle;
  private readonly head: HTMLElement;
  private readonly info: HTMLElement;
  private readonly links: HTMLElement;
  private readonly description: HTMLElement;
  private readonly comments: HTMLElement;
  private readonly notice: HTMLElement;
  private readonly layout: HTMLElement;
  private id: string | null = null;
  private sigs = { head: '', info: '', links: '', description: '', comments: '', footer: '', notice: '' };
  private times: { info: TimeRef[]; comments: TimeRef[] } = { info: [], comments: [] };
  /** O comentário que está sendo escrito (sobrevive aos redesenhos) e a escrita em andamento. */
  private draft = '';
  private busy: 'comment' | 'edit' | 'state' | 'merge' | null = null;

  /** `entryOf`: o MR com o status já decidido (núcleo ou plugin); undefined se não está na lista. */
  constructor(
    private readonly deps: BoardDeps,
    private readonly mrs: MrsStore,
    private readonly entryOf: (id: string) => MrEntry | undefined,
  ) {
    this.handle = dialog({
      title: tr('Detalhes do merge request'),
      size: 'lg',
      class: 'bd-mr-dialog',
      onClose: () => {
        // Fechado pelo X, pelo Esc ou pelo clique fora: o endereço acompanha.
        const was = this.id;
        this.id = null;
        this.mrs.watchComments(null);
        if (was && this.deps.url.state.mr === was) this.deps.openMr(null);
      },
    });
    this.el = this.handle.el;
    this.head = h('div', { class: 'bd-mr-detail__head' });
    this.info = h('section', { class: 'bd-mr-detail__info', attrs: { 'aria-label': tr('Dados do merge request') } });
    this.links = h('section', { class: 'bd-mr-detail__links' });
    this.description = h('section', { class: 'bd-mr-detail__description' });
    this.comments = h('section', { class: 'bd-mr-detail__comments' });
    this.notice = h('div', { class: 'bd-mr-detail__notice', hidden: true });
    // Em tela larga: os dados e os cards ligados à esquerda; a descrição e os comentários à direita (mrs.css).
    this.layout = h('div', { class: 'bd-mr-detail' }, h('div', { class: 'bd-mr-detail__side' }, this.info, this.links), h('div', { class: 'bd-mr-detail__main' }, this.description, this.comments));
    this.handle.body.append(this.head, this.notice, this.layout);
  }

  /** O id do MR aberto, ou null. */
  get openId(): string | null {
    return this.id;
  }

  open(id: string): void {
    if (this.id !== id) this.draft = '';
    this.id = id;
    this.sigs = { head: '', info: '', links: '', description: '', comments: '', footer: '', notice: '' };
    this.handle.body.scrollTop = 0;
    this.render();
    this.handle.open();
  }

  close(): void {
    this.id = null;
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
        this.notice.replaceChildren(h('p', { class: 'bd-dialog__text', role: kind === 'loading' ? 'status' : 'alert', text }));
      });
      this.notice.hidden = false;
      this.layout.hidden = true;
      this.head.hidden = true;
      this.handle.setTitle(tr('Detalhes do merge request'));
      this.setSection('footer', 'none', () => this.handle.footer.replaceChildren());
      return;
    }
    this.notice.hidden = true;
    this.layout.hidden = false;
    this.head.hidden = false;
    this.sigs.notice = '';

    const { mr } = entry;
    const { plugins } = this.deps;
    mrs.watchComments(id);
    this.handle.setTitle(`${mr.ref} · ${mr.title}`);

    const tags = plugins.mrTags(mr);
    const fields = plugins.mrFields(mr);
    const actions = plugins.mrActions(mr);
    const base = JSON.stringify([mr, entry.label, entry.color, plugins.loadedRev]);

    this.setSection('head', JSON.stringify([base, tags]), () => this.buildHead(entry, tags));
    this.setSection('info', JSON.stringify([base, fields]), () => this.buildInfo(entry, fields));
    this.setSection('links', JSON.stringify(mr.links), () => this.buildLinks(mr.links));
    this.setSection('description', mr.description ?? '', () => this.buildDescription(mr.description));
    const c = mrs.comments?.id === id ? mrs.comments : null;
    const canWrite = !!mr.writable && this.deps.canWrite();
    this.setSection('comments', JSON.stringify([id, c, canWrite, this.busy]), () => this.buildComments(id, c, canWrite));
    this.setSection('footer', JSON.stringify([base, canWrite, this.busy, actions.map((a) => [a.label, a.href ?? null, !!a.primary, !!a.run])]), () => this.buildFooter(entry, actions, canWrite));

    for (const t of [...this.times.info, ...this.times.comments]) {
      const when = whenText(t.iso, now);
      setText(t.el, t.format ? t.format(when) : when);
    }
  }

  /** Refaz uma parte só quando o que ela mostra mudou, sem tirar o foco de quem está nela. */
  private setSection(key: keyof MrDetail['sigs'], sig: string, build: () => void): void {
    if (this.sigs[key] === sig) return;
    this.sigs[key] = sig;
    const host = key === 'footer' ? this.handle.footer : key === 'notice' ? this.notice : this[key];
    const focusKey = host.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.focus : undefined;
    build();
    if (focusKey) host.querySelector<HTMLElement>(`[data-focus="${focusKey}"]`)?.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- partes

  private buildHead(entry: MrEntry, tags: ReturnType<BoardDeps['plugins']['mrTags']>): void {
    const { mr } = entry;
    this.head.replaceChildren(
      tag({ text: `${sourceLabel(mr.source)} · ${mr.repo}`, color: MR_SOURCE_COLOR[mr.source], icon: sourceIcon(mr.source) }),
      ...statusTags(entry),
      ...[mergeTag(entry)].filter((el): el is HTMLElement => !!el),
      ...tags.map((t) => pluginTag(t)),
    );
  }

  private time(iso: string | null, bucket: TimeRef[], format?: (when: string) => string): HTMLElement {
    const el = h('span', { class: 'bd-mr-time' });
    bucket.push({ el, iso, format });
    return el;
  }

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
    rows.push([
      tr('Branches'),
      h('span', { class: 'bd-mr__branches', attrs: { 'aria-label': tr('Da branch {0} para {1}', [mr.sourceBranch, mr.targetBranch]) } }, h('span', { class: 'bd-mr__branch', text: mr.sourceBranch }), h('span', { class: 'bd-mr__arrow', text: '→', attrs: { 'aria-hidden': 'true' } }), h('span', { class: 'bd-mr__branch', text: mr.targetBranch })),
    ]);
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

    const dl = h('dl', { class: 'bd-mr-dl' });
    for (const [label, value] of rows) dl.append(h('dt', { text: label }), typeof value === 'string' ? h('dd', { text: value }) : h('dd', {}, value));
    this.info.replaceChildren(dl);
  }

  private buildLinks(links: readonly MrLinkView[]): void {
    const title = h('h3', { class: 'bd-mr-detail__title', text: tr('Cards ligados ({0})', [links.length]) });
    if (!links.length) {
      this.links.replaceChildren(title, h('p', { class: 'bd-mr-detail__empty', text: tr('Nenhum card ligado a este MR') }));
      return;
    }
    const list = h('ul', { class: 'bd-mr-links' });
    for (const link of links) {
      const url = safeHttpUrl(link.url);
      let ref: HTMLElement;
      if (link.stored) {
        ref = h('button', { class: 'bd-mr-link', type: 'button', text: link.ref, attrs: { 'data-focus': `link-${link.itemId}`, 'aria-haspopup': 'dialog', 'aria-label': tr('Abrir o card {0}: {1}', [link.ref, link.title]) }, on: { click: () => this.deps.openCard(link.itemId) } });
      } else if (url) {
        ref = externalLink(link.ref, url);
        ref.dataset.focus = `link-${link.itemId}`;
        ref.setAttribute('aria-label', tr('Abrir {0} na fonte (fora do quadro): {1}', [link.ref, link.title]));
      } else {
        ref = h('span', { class: 'bd-mr-links__ref', text: link.ref });
      }
      const meta = h('span', { class: 'bd-mr-links__meta' });
      if (link.type) meta.append(tag({ text: link.type, color: 'gray', class: 'bd-tag--xs' }));
      if (link.state) meta.append(tag({ text: link.state.split('::').pop() ?? link.state, color: 'blue', class: 'bd-tag--xs' }));
      if (!link.stored) meta.append(h('span', { class: 'bd-mr-field__muted', text: tr('fora do quadro') }));
      list.append(h('li', {}, h('span', { class: 'bd-mr-links__line' }, ref, h('span', { class: 'bd-mr-links__title', text: link.title })), meta));
    }
    this.links.replaceChildren(title, list);
  }

  private buildDescription(description: string | null): void {
    const text = (description ?? '').trim();
    this.description.replaceChildren(
      h('h3', { class: 'bd-mr-detail__title', text: tr('Descrição') }),
      text ? sourceTextBlock('markdown', text, 'bd-mr-text--box') : h('p', { class: 'bd-mr-detail__empty', text: tr('Sem descrição') }),
    );
  }

  private buildComments(id: string, c: MrCommentsState | null, canWrite: boolean): void {
    this.times.comments = [];
    const data = c?.data ?? null;
    const count = data?.comments.length ?? 0;
    const open = data?.comments.filter((x) => isOpenThread(x.status)).length ?? 0;
    const title = h('h3', { class: 'bd-mr-detail__title', text: data ? tr('Comentários ({0})', [count]) : tr('Comentários') });
    const head = h('div', { class: 'bd-mr-comments__head' }, title);
    if (open > 0) head.append(tag({ text: open === 1 ? tr('1 em aberto') : tr('{0} em aberto', [open]), color: 'orange', hint: tr('Threads de revisão ainda não resolvidas') }));
    const parts: HTMLElement[] = [head];

    if (!c || (c.loading && !data)) {
      parts.push(h('p', { class: 'bd-mr-detail__empty', role: 'status', text: tr('Lendo os comentários na fonte…') }));
    } else if (!data) {
      const retry = button(tr('Tentar de novo'), () => void this.refresh(id), { small: true, icon: BOARD_ICONS.sync });
      retry.dataset.focus = 'comments-refresh';
      parts.push(h('div', { class: 'bd-banner bd-mr-banner', role: 'alert' }, h('span', { text: tr('Não deu para ler os comentários: {0}', [c.error ?? '']) }), retry));
    } else {
      const refresh = button(c.refreshing ? tr('Atualizando…') : tr('Atualizar'), () => void this.refresh(id), { small: true, icon: BOARD_ICONS.sync, title: tr('Ler os comentários de novo na fonte') });
      refresh.dataset.focus = 'comments-refresh';
      refresh.disabled = c.refreshing;
      head.append(h('span', { class: 'bd-mr-comments__spacer' }), this.time(data.fetchedAt, this.times.comments, (when) => tr('Lido da fonte {0}', [when])), refresh);
      const problem = c.error ?? data.error;
      if (problem) parts.push(h('div', { class: 'bd-banner bd-mr-banner', role: 'alert' }, h('span', { text: tr('A fonte não respondeu agora ({0}): esta é a última cópia.', [problem]) })));
      if (!count) parts.push(h('p', { class: 'bd-mr-detail__empty', text: tr('Nenhum comentário') }));
      else {
        const list = h('ol', { class: 'bd-mr-comments' });
        for (const comment of data.comments) list.append(h('li', {}, this.comment(comment)));
        parts.push(list);
      }
    }
    if (canWrite) parts.push(this.commentForm(id));
    this.comments.replaceChildren(...parts);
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
      if (await this.write(id, 'comment', () => this.deps.api.mrComment(id, body), tr('Comentário publicado no GitHub'))) {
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
    return h('div', { class: 'bd-mr-write' }, input, h('div', { class: 'bd-mr-write__foot' }, h('span', { class: 'bd-mr-field__muted', text: tr('Vai para o GitHub com a sua conta. Ctrl+Enter envia.') }), send));
  }

  /**
   * Faz uma escrita: marca a janela como ocupada, põe o MR relido na lista e conta o resultado. Devolve se deu certo.
   */
  private async write(id: string, kind: NonNullable<MrDetail['busy']>, call: () => Promise<MrWriteResponse>, done: string): Promise<boolean> {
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
      const ok = await this.write(mr.id, 'edit', () => this.deps.api.mrEdit(mr.id, patch), tr('{0} atualizado no GitHub', [mr.ref]));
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
    await this.write(mr.id, 'state', () => this.deps.api.mrEdit(mr.id, { state: closing ? 'closed' : 'open' }), closing ? tr('{0} fechado no GitHub', [mr.ref]) : tr('{0} reaberto no GitHub', [mr.ref]));
  }

  private async merge(mr: MergeRequestView): Promise<void> {
    const sha = mr.headSha;
    if (!sha) return;
    const ok = await confirmDialog(this.deps.root, {
      title: tr('Mergear {0}?', [mr.ref]),
      text: tr('"{0}": a branch {1} entra em {2} com um merge commit (ponta {3}). Isto não tem volta. Se o PR ganhou commit depois do que está na tela, o GitHub recusa.', [mr.title, mr.sourceBranch, mr.targetBranch, sha.slice(0, 12)]),
      ok: tr('Mergear em {0}', [mr.targetBranch]),
      danger: true,
    });
    if (!ok) return;
    await this.write(mr.id, 'merge', () => this.deps.api.mrMerge(mr.id, sha), tr('{0} mergeado em {1}', [mr.ref, mr.targetBranch]));
  }

  /** Por que o merge não está disponível agora (null: está). */
  private mergeBlock(mr: MergeRequestView): string | null {
    if (mr.draft) return tr('É um rascunho: marque como pronto no GitHub antes de mergear.');
    if (mr.mergeStatus === 'dirty') return tr('Há conflitos com a branch de destino: resolva antes de mergear.');
    if (!mr.headSha) return tr('O commit da ponta ainda não foi lido: sincronize os MRs.');
    return null;
  }

  private comment(c: SourceComment): HTMLElement {
    const meta = h('header', { class: 'bd-mr-comment__meta' }, h('strong', { class: 'bd-mr-comment__author', text: c.author }), this.time(c.at, this.times.comments));
    if (c.context) meta.append(h('code', { class: 'bd-mr-code', text: c.context, attrs: { 'aria-label': tr('No arquivo {0}', [c.context]) } }));
    if (c.status) meta.append(tag({ text: c.status, color: isOpenThread(c.status) ? 'orange' : 'green', class: 'bd-tag--xs' }));
    return h('article', { class: `bd-mr-comment${isOpenThread(c.status) ? ' is-open' : ''}` }, meta, sourceTextBlock(c.format === 'html' ? 'html' : 'markdown', c.content));
  }

  private buildFooter(entry: MrEntry, actions: ReturnType<BoardDeps['plugins']['mrActions']>, canWrite: boolean): void {
    const { mr } = entry;
    const controls = actions.map((a) => actionControl(this.deps, a)).filter((c): c is HTMLElement => !!c);
    controls.forEach((c, i) => (c.dataset.focus = `action-${i}`));
    if (canWrite && mr.status !== 'merged') {
      const busy = this.busy !== null;
      const add = (key: string, btn: HTMLButtonElement, disabled = false) => {
        btn.dataset.focus = key;
        btn.disabled = busy || disabled;
        controls.push(btn);
      };
      add('write-edit', button(tr('Editar'), () => this.openEdit(mr), { title: tr('Mudar o título, a descrição ou a branch de destino no GitHub') }));
      add('write-state', button(this.busy === 'state' ? tr('Enviando…') : mr.status === 'open' ? tr('Fechar o PR') : tr('Reabrir o PR'), () => void this.toggleState(mr)));
      if (mr.status === 'open') {
        const block = this.mergeBlock(mr);
        add('write-merge', button(this.busy === 'merge' ? tr('Mergeando…') : tr('Mergear'), () => void this.merge(mr), { title: block ?? tr('Mergear em {0} (pede confirmação)', [mr.targetBranch]) }), !!block);
      }
    }
    const url = safeHttpUrl(mr.url);
    if (url) {
      const open = linkButton(tr('Abrir no {0}', [sourceLabel(mr.source)]), url, { icon: BOARD_ICONS.link, primary: !actions.some((a) => a.primary) });
      open.dataset.focus = 'open-source';
      controls.push(open);
    }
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
