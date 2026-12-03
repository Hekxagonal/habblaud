// Fork (Board): a API de plugins do quadro (docs/board.md, "Plugins").
//
// Um plugin é uma pasta em <dataDir>/board/plugins/<id>/ com:
//   plugin.json   {id, name, version, server?: "server.mjs", client?: "client.mjs"}
//   server.mjs    módulo ES; export default: BoardServerPluginFactory (roda dentro do servidor do Habblaud)
//   client.mjs    módulo ES; export default: BoardClientPluginFactory (o navegador carrega de
//                 GET /api/board/plugins/<id>/client.js)
//
// O plugin só entra se estiver ligado no board.json: {"plugins": {"<id>": {"enabled": true, ...config}}}.
// Os plugins não importam nada do Habblaud em tempo de execução: tudo de que precisam chega pelo `ctx`. Os tipos
// deste arquivo são só para escrever o plugin (import type).
//
// Regras:
//  - Somente leitura nas fontes: as CLIs passam pela allowlist do núcleo; o plugin declara em `cli` os comandos a mais
//    de que precisa, e eles também só podem ler.
//  - Tabelas próprias com o prefixo `p_<id>_` (o ctx.db recusa o resto para escrita).
//  - Nada de dado do quadro em `agents`, no feed ou no Habblaud World.
import type { BoardCard, BoardColor, MergeRequestView, SyncSourceId } from './board';

export const BOARD_PLUGIN_API = 1;

export interface BoardPluginManifest {
  id: string;
  name: string;
  version: string;
  /** Versão da API para a qual o plugin foi escrito (BOARD_PLUGIN_API). */
  api?: number;
  server?: string;
  client?: string;
}

// --- Servidor --------------------------------------------------------------------------------------------------------

/** Linha de uma consulta: colunas como o SQLite devolve. */
export type DbRow = Record<string, string | number | bigint | null | Uint8Array>;
export type DbParam = string | number | bigint | null | Uint8Array;

/** Acesso ao banco do quadro. Leitura em qualquer tabela; escrita só nas tabelas `p_<id>_*` do plugin. */
export interface PluginDb {
  all<T = DbRow>(sql: string, ...params: DbParam[]): T[];
  get<T = DbRow>(sql: string, ...params: DbParam[]): T | undefined;
  run(sql: string, ...params: DbParam[]): { changes: number };
  /** Tudo ou nada. */
  tx<T>(fn: () => T): T;
}

export type PluginCli = 'az' | 'glab';

/**
 * Um comando a mais na allowlist, só para este plugin.
 *  - az:   `args` é o prefixo do subcomando (ex.: ["pipelines", "runs", "list"]). Para `az devops invoke`, use
 *          `invoke: {area, resources}`: só passa com --http-method GET e sem corpo.
 *  - glab: sempre `glab api` só com GET; `hosts` limita os --hostname aceitos (vazio = os do board.json).
 */
export type PluginCliRule =
  | { cli: 'az'; args: string[] }
  | { cli: 'az'; invoke: { area: string; resources: string[] } }
  | { cli: 'glab'; hosts?: string[] };

export interface PluginCliOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface PluginCliRunner {
  /** Roda a CLI e devolve o stdout (UTF-8). Lança se o comando não está na allowlist ou sai com erro. */
  run(cli: PluginCli, args: string[], opts?: PluginCliOptions): Promise<string>;
  json<T = unknown>(cli: PluginCli, args: string[], opts?: PluginCliOptions): Promise<T>;
  /**
   * Um script Python do próprio plugin, rodado com o Python que vem com o `az` (as mesmas credenciais). `script` é
   * relativo à pasta do plugin. O script tem que ser só leitura: é responsabilidade do plugin.
   */
  azPython(script: string, args: string[], opts?: PluginCliOptions): Promise<string>;
}

export interface PluginIdentity {
  azure?: { org: string; orgName: string; me: { name: string; user: string; email: string } };
  gitlab: { host: string; me: { name: string; userId: number; username: string; email: string } }[];
}

export interface PluginServerContext {
  id: string;
  /** Pasta do plugin no disco. */
  dir: string;
  /** A seção do plugin no board.json (sem `enabled`). */
  config: Record<string, unknown>;
  identity: PluginIdentity;
  db: PluginDb;
  cli: PluginCliRunner;
  log: { info(msg: string): void; warn(msg: string): void };
  /** Avisa a página de que os dados do plugin mudaram (sobe o `rev` do quadro). */
  changed(): void;
  /** Guarda/lê um valor pequeno do plugin (JSON), ex.: um cursor. */
  state: { get<T = unknown>(key: string): T | undefined; set(key: string, value: unknown): void };
}

export interface PluginSyncOutcome {
  ok: boolean;
  error?: string;
  note?: string;
  /** Quantos registros vieram. */
  count?: number;
}

/** Uma fonte de sync do plugin: ganha botão, etiqueta de status e intervalo próprios. Id final: "p:<plugin>:<id>". */
export interface PluginSyncSource {
  id: string;
  /** Rótulo em PT (ex.: "Horas"). */
  label: string;
  /** Intervalo padrão do sync automático, em segundos, com os limites aceitos nas configurações. */
  interval: { default: number; min: number; max: number };
  timeoutMs: number;
  run(signal: AbortSignal): Promise<PluginSyncOutcome>;
}

/** Uma tarefa periódica leve (fora do serviço de sync). Não roda enquanto `skipWhileSyncing` estiver sincronizando. */
export interface PluginJob {
  id: string;
  label: string;
  interval: { default: number; min: number; max: number };
  skipWhileSyncing?: SyncSourceId[];
  run(signal: AbortSignal): Promise<void>;
}

export interface PluginRequest {
  method: string;
  /** Caminho depois de /api/board/p/<id> (começa com "/"). */
  path: string;
  query: URLSearchParams;
  /** Corpo JSON (POST/PUT/PATCH), já lido. */
  body: unknown;
  /** A requisição veio pela porta do celular (com login). */
  remote: boolean;
}
export interface PluginResponse {
  status?: number;
  json: unknown;
}

export interface BoardServerPlugin {
  /** SQL das tabelas do plugin, em ordem; cada item roda uma vez (o núcleo guarda quantos já rodaram). */
  migrations?: string[];
  cli?: PluginCliRule[];
  syncSources?: PluginSyncSource[];
  jobs?: PluginJob[];
  /** Depois que uma fonte do núcleo termina com sucesso (ex.: "mrs"). */
  afterSync?(source: SyncSourceId, signal: AbortSignal): Promise<void>;
  /** Dados por card, mandados em `card.plugins[<id>]` (e nos filhos). Chamado a cada leitura do quadro: tem que ser rápido. */
  cardExtras?(cards: BoardCard[]): Record<string, unknown>;
  /** Dados por MR/PR, mandados em `mr.plugins[<id>]`. */
  mrExtras?(mrs: MergeRequestView[]): Record<string, unknown>;
  /** Rotas em /api/board/p/<id>/*. Devolver undefined = 404. */
  route?(req: PluginRequest): Promise<PluginResponse | undefined> | PluginResponse | undefined;
  /** Ao desligar o servidor. */
  dispose?(): void;
}

export type BoardServerPluginFactory = (ctx: PluginServerContext) => BoardServerPlugin | Promise<BoardServerPlugin>;

// --- Navegador -------------------------------------------------------------------------------------------------------
// Os slots devolvem descrições (etiquetas, campos, botões) e o quadro as desenha no estilo dele. Só os painéis
// (`panels`) e a faixa do topo (`headerBar`) montam o próprio DOM, com os helpers do `ctx`.

/** Uma etiqueta pequena (no card, numa linha de filho, num MR). */
export interface PluginTag {
  text: string;
  color?: BoardColor;
  /** Texto para leitores de tela e para o `title`. */
  hint?: string;
  /** Tracejada (como o status local). */
  dashed?: boolean;
}

/** Uma linha de "rótulo: valor" no modal. */
export interface PluginField {
  label: string;
  /** Texto simples, ou um link. */
  value: string | { text: string; href: string };
  tag?: PluginTag;
}

export interface PluginAction {
  label: string;
  /** Abre o endereço em outra aba. */
  href?: string;
  /** Ou roda algo (ex.: chamar uma rota do plugin). */
  run?(): void | Promise<void>;
  primary?: boolean;
}

/** Como o MR aparece no lugar do status do núcleo. */
export interface PluginMrStatus {
  text: string;
  color: BoardColor;
  /** true = ainda conta como pendente (não vai para "finalizados"). */
  pending: boolean;
  /**
   * true = pede uma ação minha agora (entra no selo da aba de MRs); false = pendente, mas só esperando. Sem ele, vale
   * o `pending`.
   */
  attention?: boolean;
  /** Ordem dentro dos pendentes (menor primeiro). */
  order?: number;
}

export interface PluginMrFilter {
  id: string;
  label: string;
  /** Mostra um contador ao lado do filtro. */
  count?: boolean;
  match(mr: MergeRequestView, extras: unknown): boolean;
}

export interface PluginElementProps {
  class?: string;
  text?: string;
  title?: string;
  attrs?: Record<string, string>;
  style?: Partial<CSSStyleDeclaration>;
  on?: Record<string, (ev: Event) => void>;
}

export interface PluginClientContext {
  id: string;
  /** Cria um elemento: h('div', {class: 'x', text: 'y'}, filho1, filho2). */
  h(tag: string, props?: PluginElementProps, ...children: (Node | string | null | undefined)[]): HTMLElement;
  /** Uma etiqueta no estilo do quadro. */
  tag(tag: PluginTag): HTMLElement;
  /** Um botão no estilo do quadro. */
  button(label: string, onClick: () => void, opts?: { primary?: boolean; small?: boolean }): HTMLButtonElement;
  /** Chama uma rota do próprio plugin: api('GET', '/hours?x=1') -> /api/board/p/<id>/hours?x=1. */
  api<T = unknown>(method: string, path: string, body?: unknown): Promise<T>;
  /** Os cards do quadro agora. */
  cards(): BoardCard[];
  /** Abre os detalhes de um card. */
  openCard(id: string): void;
  /** Dispara o sync de uma fonte do plugin (id curto) e espera terminar. */
  sync(sourceId: string): Promise<void>;
  /** Pede ao quadro para redesenhar (os slots são chamados de novo). */
  refresh(): void;
  /** Chamado quando os dados do quadro mudam (rev novo). Devolve como cancelar. */
  onChange(fn: () => void): () => void;
  /** Texto na língua da página (a chave é o texto em PT; os plugins podem passar os próprios dicionários). */
  tr(text: string, args?: (string | number)[]): string;
  /** "1h30", "45min". */
  formatMinutes(minutes: number): string;
  /** Data de hoje ("2026-12-02") no fuso da página. */
  today(): string;
}

/** Contexto da faixa do topo do quadro: o dia de referência (hoje, ou o escolhido em ?dia=). */
export interface PluginHeaderContext {
  day: string;
  setDay(day: string | null): void;
}

export interface PluginPanel {
  id: string;
  /** Rótulo da aba (PT). */
  label: string;
  /** Monta o painel dentro de `root`. Devolve como desmontar. */
  mount(root: HTMLElement): (() => void) | void;
}

export interface BoardClientPlugin {
  /** Etiquetas no rodapé do card. `extras` = card.plugins[<id>]. */
  cardTags?(card: BoardCard, extras: unknown, header: PluginHeaderContext): PluginTag[];
  /** Etiquetas numa linha de filho (lista de filhos de uma história). */
  childTags?(child: { id: string; ref: string }, extras: unknown, header: PluginHeaderContext): PluginTag[];
  /** Linhas a mais na tabela de dados do modal do card. */
  cardFields?(card: BoardCard, extras: unknown): PluginField[];
  /** Faixa acima das colunas (ex.: a barra de horas do dia). Chamado a cada redesenho; devolver null esconde. */
  headerBar?(header: PluginHeaderContext): HTMLElement | null;
  /** Abas a mais na tela do quadro. */
  panels?: PluginPanel[];
  /** Troca o status mostrado de um MR. Devolver null mantém o do núcleo. */
  mrStatus?(mr: MergeRequestView, extras: unknown): PluginMrStatus | null;
  /** Etiquetas e campos a mais num MR. */
  mrTags?(mr: MergeRequestView, extras: unknown): PluginTag[];
  mrFields?(mr: MergeRequestView, extras: unknown): PluginField[];
  mrActions?(mr: MergeRequestView, extras: unknown): PluginAction[];
  mrFilters?: PluginMrFilter[];
  /** Dicionários do plugin para ctx.tr: {en: {"texto PT": "text"}, es: {...}, fr: {...}}. */
  locales?: Record<string, Record<string, string>>;
}

export type BoardClientPluginFactory = (ctx: PluginClientContext) => BoardClientPlugin;

/** Ids válidos de plugin e de fonte/tarefa: letras minúsculas, dígitos e hífen. */
export const PLUGIN_ID = /^[a-z][a-z0-9-]{0,31}$/;

export function pluginSyncId(plugin: string, source: string): SyncSourceId {
  return `p:${plugin}:${source}`;
}
