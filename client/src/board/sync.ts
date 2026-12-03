// Fork (Board): os controles do sync no cabeçalho do quadro. Uma etiqueta por fonte (`SyncStatusResponse.sources`):
// em dia, falhou (vermelha, com o erro escrito para leitores de tela) ou sincronizando; o clique abre os detalhes
// (último sync, erro, próximo automático e "Sincronizar só esta"). Ao lado, o botão "Sincronizar" (POST
// /api/board/sync, tudo) e quando será o próximo sync automático.
import { tr } from '../../../shared/i18n';
import type { SyncSourceId, SyncSourceState } from '../../../shared/board';
import { h, KeyedList, setAttr, setHidden, setText, setTitle, setVariant } from '../ui/dom';
import { failedSources } from './api';
import { BOARD_ICONS } from './sprites';
import type { BoardDeps } from './types';
import { button, openPanel, setButtonLabel, untilText, whenText, type PanelHandle } from './ui';

type SourceMood = 'ok' | 'failed' | 'running' | 'never';

function moodOf(s: SyncSourceState, running: boolean): SourceMood {
  if (running || s.running || s.queued) return 'running';
  if (!s.last) return 'never';
  return s.last.ok === false ? 'failed' : 'ok';
}

function moodText(mood: SourceMood): string {
  switch (mood) {
    case 'running':
      return tr('sincronizando');
    case 'failed':
      return tr('falhou');
    case 'never':
      return tr('ainda não sincronizou');
    default:
      return tr('em dia');
  }
}

interface SourceRefs {
  label: HTMLElement;
  sr: HTMLElement;
}

export class SyncControls {
  readonly el: HTMLElement;
  private readonly sources: KeyedList<SyncSourceState, HTMLButtonElement>;
  private readonly syncBtn: HTMLButtonElement;
  private readonly next: HTMLElement;
  private refs = new WeakMap<HTMLElement, SourceRefs>();
  /** O painel de detalhes aberto e de qual fonte. */
  private panel: { handle: PanelHandle; id: SyncSourceId; body: HTMLElement } | null = null;

  /** `only`: mostra e sincroniza só estas fontes (ex.: a aba de merge requests usa só a "mrs"). */
  constructor(
    private readonly deps: BoardDeps,
    private readonly only?: readonly SyncSourceId[],
  ) {
    const list = h('div', { class: 'bd-sync__sources', role: 'group', attrs: { 'aria-label': tr('Fontes do sync') } });
    this.sources = new KeyedList<SyncSourceState, HTMLButtonElement>(list, {
      key: (s) => s.id,
      create: (s) => this.createSource(s.id),
      update: (el, s) => this.updateSource(el, s),
      animate: false,
    });
    this.syncBtn = button(tr('Sincronizar'), () => void this.run(), { primary: true, icon: BOARD_ICONS.sync, class: 'bd-sync__btn' });
    this.next = h('span', { class: 'bd-sync__next' });
    this.el = h('div', { class: 'bd-sync' }, list, this.syncBtn, this.next);
  }

  render(): void {
    const { store } = this.deps;
    const status = store.syncStatus;
    const now = this.deps.ui.now();
    const shown = (status?.sources ?? []).filter((s) => !this.only || this.only.includes(s.id));
    this.sources.sync(shown);
    const syncing = store.syncing;
    this.syncBtn.disabled = syncing;
    this.syncBtn.classList.toggle('is-busy', syncing);
    setButtonLabel(this.syncBtn, syncing ? tr('Sincronizando…') : tr('Sincronizar'));
    // O próximo automático: o mais próximo entre as fontes.
    const nextAt = shown.map((s) => s.nextAutoAt).filter((v): v is string => !!v).sort()[0];
    const text = !status ? '' : !status.autoSync ? tr('Sync automático desligado') : nextAt ? tr('Próximo automático {0}', [untilText(nextAt, now)]) : '';
    setText(this.next, text);
    setHidden(this.next, !text);
    if (this.panel) {
      const s = status?.sources.find((x) => x.id === this.panel!.id);
      if (s) this.fillPanel(this.panel.body, s);
      else this.panel.handle.close();
    }
  }

  private createSource(id: SyncSourceId): HTMLButtonElement {
    const label = h('span', { class: 'bd-sync-src__label' });
    const sr = h('span', { class: 'ui-sr' });
    const el = h('button', { class: 'bd-sync-src', type: 'button', attrs: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' } }, h('span', { class: 'bd-sync-src__dot', attrs: { 'aria-hidden': 'true' } }), label, sr);
    el.addEventListener('click', () => this.openDetails(el, id));
    this.refs.set(el, { label, sr });
    return el;
  }

  private updateSource(el: HTMLButtonElement, s: SyncSourceState): void {
    const refs = this.refs.get(el)!;
    const mood = moodOf(s, this.deps.store.syncingSources.includes(s.id));
    setVariant(el, 'is-', mood);
    setText(refs.label, s.label);
    // O erro vai escrito (não só na cor): leitores de tela e a dica do botão.
    const error = mood === 'failed' ? (s.last?.error ?? '') : '';
    setText(refs.sr, error ? `: ${moodText(mood)}. ${error}` : `: ${moodText(mood)}`);
    setTitle(el, error ? `${s.label}: ${moodText(mood)}\n${error}` : `${s.label}: ${moodText(mood)}`);
  }

  private openDetails(anchor: HTMLButtonElement, id: SyncSourceId): void {
    const s = this.deps.store.syncStatus?.sources.find((x) => x.id === id);
    if (!s) return;
    const body = h('div', { class: 'bd-sync-info' });
    this.fillPanel(body, s);
    const handle = openPanel(anchor, body, {
      label: tr('Sync de {0}', [s.label]),
      onClose: () => {
        if (this.panel?.id === id) this.panel = null;
      },
    });
    this.panel = handle ? { handle, id, body } : null;
  }

  private fillPanel(body: HTMLElement, s: SyncSourceState): void {
    const { store } = this.deps;
    const now = this.deps.ui.now();
    const status = store.syncStatus;
    const running = moodOf(s, store.syncingSources.includes(s.id)) === 'running';
    const sig = JSON.stringify([s, running, store.syncing, status?.autoSync, Math.floor(now / 30_000)]);
    if (body.dataset.sig === sig) return;
    body.dataset.sig = sig;
    const hadFocus = body.contains(document.activeElement);
    const only = button(running ? tr('Sincronizando…') : tr('Sincronizar só {0}', [s.label]), () => void this.run([s.id]), { small: true, icon: BOARD_ICONS.sync });
    only.disabled = store.syncing;
    body.replaceChildren(
      h('h3', { class: 'bd-sync-info__title', text: s.label }),
      h('p', { text: tr('Último sync com sucesso: {0}', [whenText(s.lastOkAt, now)]) }),
      ...(s.last?.ok === false && s.last.error ? [h('p', { class: 'bd-sync-info__error', role: 'alert', text: tr('Erro: {0}', [s.last.error]) })] : []),
      ...(s.last?.note ? [h('p', { class: 'bd-sync-info__note', text: s.last.note })] : []),
      h('p', { class: 'bd-sync-info__note', text: !status?.autoSync ? tr('Sync automático desligado (ligue em Configurações).') : s.nextAutoAt ? tr('Próximo automático {0}.', [untilText(s.nextAutoAt, now)]) : tr('Sem sync automático para esta fonte.') }),
      only,
    );
    if (hadFocus) only.focus({ preventScroll: true });
  }

  /** Sincroniza (tudo, ou só as fontes pedidas) e conta o resultado num aviso. */
  private async run(sources?: SyncSourceId[]): Promise<void> {
    const { store } = this.deps;
    if (store.syncing) return;
    sources ??= this.only ? [...this.only] : undefined;
    try {
      const result = await store.sync(sources);
      const labelOf = (id: SyncSourceId) => store.syncStatus?.sources.find((s) => s.id === id)?.label ?? id;
      const failed = failedSources(result);
      if (failed.length) this.deps.toast('warn', tr('Sincronizado com falhas em: {0}', [failed.map((r) => labelOf(r.id)).join(', ')]));
      else this.deps.toast('success', sources?.length === 1 ? tr('{0}: sincronizado', [labelOf(sources[0])]) : tr('Quadro sincronizado'));
    } catch (err) {
      this.deps.toast('warn', tr('Falha ao sincronizar: {0}', [(err as Error).message]));
    }
    setAttr(this.syncBtn, 'aria-busy', null);
  }
}
