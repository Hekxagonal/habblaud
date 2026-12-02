// Fork (Board): o botão "+ Card local" e a janela pequena que cria o card (POST /api/board/local-cards). Um card local
// só existe neste quadro: nada vai ao Azure DevOps nem ao GitLab. Pede o título (obrigatório), a pasta do código e o
// projeto (opcionais); criado, o card abre nos detalhes.
import { tr } from '../../../shared/i18n';
import { h, setHidden, setText } from '../ui/dom';
import { BOARD_ICONS } from './sprites';
import type { BoardDeps } from './types';
import { button, dialog, field, selectField, setButtonLabel, textInput, type DialogHandle, type SelectField } from './ui';

export const LOCAL_TITLE_MAX = 300;
export const LOCAL_PROJECT_MAX = 100;

export class NewCardButton {
  readonly el: HTMLButtonElement;
  private form: {
    handle: DialogHandle;
    title: HTMLInputElement;
    project: HTMLInputElement;
    folder: SelectField;
    error: HTMLElement;
    create: HTMLButtonElement;
  } | null = null;
  private folder: string | null = null;
  private saving = false;

  constructor(private readonly deps: BoardDeps) {
    this.el = button(tr('Card local'), () => this.open(), { icon: BOARD_ICONS.plus, class: 'bd-newcard', title: tr('Criar um card que só existe neste quadro') });
    this.el.setAttribute('aria-haspopup', 'dialog');
  }

  /** O botão só aparece para quem pode gravar (pelo celular o quadro é só leitura). */
  render(): void {
    setHidden(this.el, !this.deps.canWrite());
  }

  open(): void {
    if (!this.deps.canWrite()) return;
    this.form ??= this.build();
    const f = this.form;
    f.title.value = '';
    f.project.value = '';
    this.folder = null;
    f.folder.render();
    this.showError('');
    f.handle.open();
    f.title.focus({ preventScroll: true });
  }

  private build(): NonNullable<NewCardButton['form']> {
    const handle = dialog({ title: tr('Novo card local'), size: 'sm', class: 'bd-newcard-dialog' });
    const title = textInput({ placeholder: tr('O que precisa ser feito?'), maxLength: LOCAL_TITLE_MAX });
    title.required = true;
    const project = textInput({ placeholder: tr('Opcional'), maxLength: LOCAL_PROJECT_MAX });
    const folder = selectField({
      label: tr('Pasta do código'),
      placeholder: tr('Nenhuma'),
      search: true,
      clearLabel: tr('Nenhuma'),
      emptyText: tr('Nenhuma pasta encontrada. Confira a pasta dos repositórios em Configurações.'),
      source: () => ({ options: (this.deps.store.board?.repoFolders ?? []).map((f) => ({ value: f, label: f })) }),
      value: () => (this.folder ? [this.folder] : []),
      onChange: ([next]) => (this.folder = next ?? null),
    });
    const error = h('p', { class: 'bd-form-error', role: 'alert', hidden: true });
    const create = button(tr('Criar card'), () => void this.submit(), { primary: true, icon: BOARD_ICONS.plus });
    const formEl = h(
      'form',
      { class: 'bd-form', attrs: { novalidate: '' } },
      field(tr('Título'), title),
      folder.el,
      field(tr('Projeto'), project, { hint: tr('Só para agrupar e filtrar aqui no quadro.') }),
      h('p', { class: 'bd-dialog__text bd-dialog__text--muted', text: tr('O card fica só neste quadro: nada é criado no Azure DevOps nem no GitLab.') }),
      error,
    );
    formEl.addEventListener('submit', (ev) => ev.preventDefault());
    // O botão de criar fica no rodapé da janela, fora do formulário: o Enter num campo cria o card.
    formEl.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' || !(ev.target instanceof HTMLInputElement)) return;
      ev.preventDefault();
      void this.submit();
    });
    handle.body.append(formEl);
    handle.footer.append(button(tr('Cancelar'), () => handle.close()), create);
    this.deps.root.append(handle.el);
    return { handle, title, project, folder, error, create };
  }

  private showError(text: string): void {
    const f = this.form;
    if (!f) return;
    setText(f.error, text);
    setHidden(f.error, !text);
    if (text) f.title.setAttribute('aria-invalid', 'true');
    else f.title.removeAttribute('aria-invalid');
  }

  private async submit(): Promise<void> {
    const f = this.form;
    if (!f || this.saving) return;
    const title = f.title.value.trim();
    if (!title) {
      this.showError(tr('Escreva um título para o card.'));
      f.title.focus();
      return;
    }
    this.showError('');
    this.saving = true;
    f.create.disabled = true;
    setButtonLabel(f.create, tr('Criando…'));
    try {
      const created = await this.deps.store.createLocalCard({ title, project: f.project.value.trim() || undefined, repoFolder: this.folder ?? undefined });
      f.handle.close();
      this.deps.toast('success', tr('Card {0} criado', [created.ref]));
      this.deps.openCard(created.id);
    } catch (err) {
      this.showError(tr('Não deu para criar o card: {0}', [(err as Error).message]));
    } finally {
      this.saving = false;
      f.create.disabled = false;
      setButtonLabel(f.create, tr('Criar card'));
    }
  }
}
