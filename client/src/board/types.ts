// Fork (Board): o contrato entre as peças da tela do quadro. Quem escreve uma aba (board/mrs.ts, board/settings.ts), o
// modal do card (board/modal.ts) ou qualquer peça nova recebe um `BoardDeps` e, se for uma aba, implementa `BoardTab`.
// Assim cada peça fica no próprio arquivo e ninguém precisa mexer em board/screen.ts para preencher a sua.
import type { NoticeLevel } from '../../../shared/types';
import type { PluginHeaderContext } from '../../../shared/board-plugin';
import type { UiContext } from '../ui/context';
import type { BoardApi } from './api';
import type { BoardPluginHost } from './plugins';
import type { BoardStore } from './store';
import type { BoardUrl } from './url';

/**
 * Tudo de que uma peça da tela do quadro precisa. Montado uma vez em board/index.ts e passado a cada aba e ao modal.
 *
 * Regras de uso:
 *  - Dados: leia de `store` (cards, sync, plugins) e redesenhe no `render()`; para o resto das rotas use `api`, que no
 *    ?mock=1 responde com dados de mentira, sem rede. Não chame `fetch('/api/board/...')` direto.
 *  - Navegação: `openCard`, `openMr` e `openTab` mudam o endereço da página (board/url.ts) e a tela se ajusta sozinha.
 *    Estado que deve sobreviver a um link ou ao Voltar mora em `url`.
 *  - Escrita: confira `canWrite()` antes de oferecer um botão que grava (pelo celular o quadro é só leitura).
 *  - Avisos: `toast()` para o resultado de uma ação; `ui.announce()` para leitores de tela.
 */
export interface BoardDeps {
  /** O contexto da interface do Habblaud (store do escritório, relógio do servidor, tela estreita, avisos...). */
  readonly ui: UiContext;
  /** O estado do quadro: `board` (cards), `syncStatus`, `plugins`, `summary`, `onChange`, `updateLocal`, `sync`... */
  readonly store: BoardStore;
  /** As rotas /api/board/* (o mesmo objeto de `store.api`). */
  readonly api: BoardApi;
  /** Os plugins carregados e os pontos deles: `cardTags`, `cardFields`, `headerBars`, `panels`, `mrStatus`... */
  readonly plugins: BoardPluginHost;
  /** O estado no endereço da página: aba, card, MR, dia e filtros (`url.state`, `url.update`, `url.setFilters`). */
  readonly url: BoardUrl;
  /**
   * O elemento raiz da tela do quadro. Menus e janelas (`board/ui.ts`) entram aqui dentro; uma peça não precisa
   * acrescentar nada ao `document.body`.
   */
  readonly root: HTMLElement;
  /** Abre os detalhes de um card (o modal, com ?card=<id>). `null` fecha. */
  openCard(id: string | null): void;
  /** Abre os detalhes de um MR/PR (?mr=<id>, na aba de merge requests). `null` fecha. */
  openMr(id: string | null): void;
  /** Vai para uma aba: "quadro", "mrs", "config" ou "p.<plugin>.<painel>" (as constantes estão em board/url.ts). */
  openTab(id: string): void;
  /** O dia de referência dos plugins (hoje, ou o de ?dia=) e como trocá-lo. */
  header(): PluginHeaderContext;
  /** Esta página pode gravar dados locais do quadro (página do próprio computador, ou o ?mock=1). */
  canWrite(): boolean;
  /** Um aviso rápido no canto da tela (os mesmos do escritório). Erros: use "warn". */
  toast(level: NoticeLevel, text: string): void;
  /** Agenda um redesenho no próximo quadro (o `render()` de cada peça é chamado). */
  invalidate(): void;
}

/**
 * Uma aba da tela do quadro. A tela cria cada aba uma vez, chama `mount` quando ela é escolhida (com um elemento vazio
 * só dela), `render` a cada redesenho enquanto estiver à mostra e `unmount` quando outra aba entra ou a tela fecha.
 *
 * `render()` roda no máximo uma vez por quadro, mas a qualquer mudança da interface (o escritório manda até ~5
 * snapshots por segundo): compare antes de mexer no DOM (ex.: `store.version`) e não refaça a aba inteira à toa.
 */
export interface BoardTab {
  /** Id da aba no endereço (?board=<id>): "quadro", "mrs", "config" ou "p.<plugin>.<painel>". */
  readonly id: string;
  /** Rótulo na faixa de abas, já traduzido (chamado a cada redesenho). */
  label(): string;
  /** Monta a aba dentro de `root` (vazio). Pode ser chamado de novo depois de um `unmount`. */
  mount(root: HTMLElement): void;
  /** Tira a aba da tela: cancele timers, assinaturas e pedidos em andamento. O `root` é esvaziado pela tela. */
  unmount(): void;
  /** Redesenha com os dados de agora. Só é chamado entre `mount` e `unmount`. */
  render(): void;
  /** Um número pequeno ao lado do rótulo (ex.: MRs esperando revisão). `null` ou ausente = sem selo. */
  badge?(): number | null;
}
