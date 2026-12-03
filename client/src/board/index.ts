// Fork (Board): a entrada do quadro de cards na página (docs/board.md). `mountBoard` monta tudo: o store, o estado no
// endereço, os plugins, a tela com as abas e o botão da barra do topo. O resto do Habblaud só conhece o que sai daqui
// (os pontos marcados com "Fork (Board)" em client/src/ui/index.ts).
//
// Com o quadro desligado no servidor (snapshot sem `board`) nada aparece: o botão fica escondido e a tela não abre.
// No modo demonstração (?mock=1) o quadro funciona inteiro no navegador, com dados de mentira (board/mock.ts).
import './board.css';
import type { Notice, NoticeLevel } from '../../../shared/types';
import type { PluginHeaderContext } from '../../../shared/board-plugin';
import { access } from '../net/access';
import type { UiComponent, UiContext } from '../ui/context';
import { h } from '../ui/dom';
import { BoardButton } from './button';
import { dayKey } from './labels';
import { MOCK_PLUGIN_ID, mockPluginFactory } from './mock';
import { MrsTab } from './mrs';
import { BoardPluginHost } from './plugins';
import { QuadroTab } from './quadro';
import { BoardScreen } from './screen';
import { SettingsTab } from './settings';
import { BoardStore } from './store';
import type { BoardDeps } from './types';
import { BoardUrl, TAB_MRS } from './url';
import { mountBoardWorld } from './world-ui';

/** O que o resto da interface usa do quadro. */
export interface BoardUi extends UiComponent {
  /** A tela do quadro (entra no #ui, abaixo da barra do topo). */
  readonly el: HTMLElement;
  /** O botão "Quadro" da barra do topo. */
  readonly button: HTMLButtonElement;
  /** O estado do quadro (os quadros das salas leem `store.summary`). */
  readonly store: BoardStore;
  readonly deps: BoardDeps;
  readonly isOpen: boolean;
  /** O teclado da página: true quando a tecla ficou com a tela do quadro (os atalhos do escritório não rodam). */
  handleKey(e: KeyboardEvent): boolean;
}

let toastSeq = 0;

export function mountBoard(ctx: UiContext, pushToast: (n: Notice) => void): BoardUi {
  const store = new BoardStore(ctx.store);
  const url = new BoardUrl();
  const root = h('section');

  const openCard = (id: string | null): void => url.update({ card: id });
  // Trocar de aba com a tela já aberta não cria entrada no histórico: o Voltar fecha o quadro.
  const openTab = (id: string): void => url.update({ tab: id, card: null, mr: null }, { push: url.state.tab === null });
  const plugins = new BoardPluginHost(
    { store, openCard: (id) => openCard(id), invalidate: () => ctx.invalidate(), now: () => ctx.now() },
    // No ?mock=1 só existe o plugin de demonstração, sem rede.
    store.mock ? async (info) => (info.id === MOCK_PLUGIN_ID ? mockPluginFactory : Promise.reject(new Error('plugin desconhecido'))) : undefined,
  );

  const header = (): PluginHeaderContext => {
    const today = dayKey(new Date(ctx.now()));
    return { day: url.state.day ?? today, setDay: (day) => url.update({ day: day && day !== today ? day : null }, { push: false }) };
  };

  const deps: BoardDeps = {
    ui: ctx,
    store,
    api: store.api,
    plugins,
    url,
    root,
    openCard,
    openMr: (id) => url.update(id ? { tab: TAB_MRS, mr: id, card: null } : { mr: null }),
    openTab,
    header,
    canWrite: () => store.mock || access().local,
    toast: (level: NoticeLevel, text: string) => pushToast({ id: `board-${++toastSeq}`, level, text, at: ctx.now() }),
    invalidate: () => ctx.invalidate(),
  };

  const quadro = new QuadroTab(deps);
  const screen = new BoardScreen(deps, [quadro, new MrsTab(deps)], [new SettingsTab(deps)], () => quadro.focusSearch());
  const button = new BoardButton(store, () => screen.isOpen, (opener) => screen.toggle(opener));
  // Os quadros do escritório: a dica e o clique neles (board/world-ui.ts).
  mountBoardWorld(deps);

  // Os plugins acompanham a lista do servidor (ela muda com o `pluginsRev` do snapshot).
  let pluginsSig = '';
  store.onChange(() => {
    if (store.pluginsLoaded) {
      const sig = JSON.stringify(store.plugins);
      if (sig !== pluginsSig) {
        pluginsSig = sig;
        void plugins.sync(store.plugins);
      }
    }
    ctx.invalidate();
  });
  url.onChange(() => ctx.invalidate());

  return {
    el: root,
    button: button.button,
    store,
    deps,
    get isOpen() {
      return screen.isOpen;
    },
    handleKey: (e) => screen.handleKey(e),
    render() {
      // A tela primeiro: o botão mostra se ela está aberta.
      screen.render();
      button.render();
    },
  };
}
