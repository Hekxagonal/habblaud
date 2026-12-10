// Fork (Board): o quadro no modo demonstração (?mock=1). Tudo aqui é de mentira (organização "acme", projeto "Loja",
// Ana Souza e Bruno Lima, gitlab.example.com) e mora na memória da página: nada vai ao servidor. Os cards cobrem cada
// estado visual (as três fontes, as cinco colunas, história com e sem filhos, os selos do agente, status manual,
// fixado, anotações, prioridade, checklist, estado sem mapa, sem pasta) e um plugin pequeno usa todos os pontos da API.
import { SOURCE_STATUSES, type BoardCard, type BoardPluginInfo, type BoardResponse, type BoardSettingsResponse, type BoardSource, type BoardSummary, type CardRepo, type ChildSummary, type ClaudeStatus, type ItemDetails, type ItemSourceResponse, type LocalStatus, type MergeRequestView, type MergeRequestsResponse, type MrEditRequest, type MrMergeCheckResponse, MrWriteResponse, type SourceComment, type SourceStatus, type SyncResult, type SyncSourceId, type SyncSourceState, type SyncStatusResponse } from '../../../shared/board';
import type { BoardClientPlugin, BoardClientPluginFactory } from '../../../shared/board-plugin';
import type { BoardApi, NewLocalCard } from './api';
import { MOCK_IRIS_NOTE, mockItemDetails, mockItemSource } from './modal-mock';
import { MOCK_MR_DESCRIPTION, mockMoreMrs, mockMrComments, mockMrSyncs } from './mrs-mock';
import { MockSettings } from './settings-mock';

const HOUR = 3_600_000;
const GITLAB_HOST = 'gitlab.example.com';
const REPOS_ROOT = 'C:/code';
export const MOCK_PLUGIN_ID = 'demo';

const iso = (now: number, hoursAgo: number): string => new Date(now - hoursAgo * HOUR).toISOString();

function local(claude: ClaudeStatus | null = null, manual: string | null = null, now = 0): LocalStatus {
  return {
    claude,
    claudeTaskId: claude ? 'tarefa-demo' : null,
    agent: claude ? { status: claude, title: 'Tarefa de demonstração', taskId: 'tarefa-demo', updatedAt: iso(now, 0.2) } : null,
    manual,
  };
}

type Seed = Partial<BoardCard> & Pick<BoardCard, 'ref' | 'title' | 'type' | 'sourceState' | 'sourceStatus'> & { n: number | string; hours?: number; minutes?: number };

const mockRepos = (...folders: (string | null)[]): CardRepo[] => folders.flatMap((folder) => (folder ? [{ folder, path: `${REPOS_ROOT}/${folder}` }] : []));

/** Monta um card inteiro a partir do que muda de um para o outro. */
function make(now: number, source: BoardSource, project: string, projectShort: string, s: Seed): BoardCard {
  const { n, hours = 6, minutes, ...rest } = s;
  const origin = source === 'azure' ? 'acme' : source === 'gitlab' ? GITLAB_HOST : 'local';
  const id = source === 'azure' ? `ado:${n}` : source === 'gitlab' ? `gitlab:${GITLAB_HOST}:${n}` : `local:${n}`;
  const url = source === 'azure' ? `https://dev.azure.com/acme/Loja/_workitems/edit/${n}` : source === 'gitlab' ? `https://${GITLAB_HOST}/${project}/-/issues/${n}` : '';
  const repoFolder = rest.repoFolder ?? null;
  return {
    id,
    source,
    origin,
    url,
    project,
    projectShort,
    roles: ['assignee'],
    sourceStatusMapped: true,
    local: local(null, null, now),
    createdByClaude: false,
    hiddenUnlessFiltered: false,
    priority: null,
    tags: [],
    iteration: null,
    checklist: null,
    updatedAt: iso(now, hours),
    pinned: false,
    note: null,
    inboxCount: 0,
    analysis: null,
    repos: mockRepos(repoFolder),
    repoFolderSource: repoFolder ? 'remote' : null,
    repoPath: repoFolder ? `${REPOS_ROOT}/${repoFolder}` : null,
    parent: null,
    children: [],
    ...(minutes ? { plugins: { [MOCK_PLUGIN_ID]: { minutes } } } : {}),
    ...rest,
    repoFolder,
  };
}

function child(now: number, n: number, type: string, title: string, sourceState: string, sourceStatus: SourceStatus, extra: Partial<ChildSummary> = {}): ChildSummary {
  const prefix = type === 'Bug' ? 'BUG' : 'TASK';
  return { id: `ado:${n}`, ref: `${prefix}#${n}`, title, type, sourceState, sourceStatus, local: local(null, null, now), mine: false, ...extra };
}

/** Os cards de demonstração. `now` ancora as datas ("há 2 h"). */
export function mockCards(now: number): BoardCard[] {
  const az = (s: Seed) => make(now, 'azure', 'Loja', 'Loja', s);
  const azLog = (s: Seed) => make(now, 'azure', 'Logística', 'Logística', s);
  const api = (s: Seed) => make(now, 'gitlab', 'acme/loja/api', 'loja/api', s);
  const app = (s: Seed) => make(now, 'gitlab', 'acme/loja/app-mobile', 'loja/app-mobile', s);
  const loc = (project: string, s: Seed) => make(now, 'local', project, project, s);

  const storyLink = { id: 'ado:4101', ref: 'US#4101', title: 'Checkout em uma página', type: 'User Story' };
  const story = az({
    n: 4101,
    ref: 'US#4101',
    title: 'Checkout em uma página',
    type: 'User Story',
    sourceState: 'Active',
    sourceStatus: 'doing',
    priority: 2,
    tags: ['checkout', 'conversão'],
    iteration: 'Sprint 31',
    repoFolder: 'loja/web',
    repoFolderSource: 'children',
    repos: mockRepos('loja/web', 'loja/api'),
    hours: 3,
    minutes: 150,
    children: [
      child(now, 4107, 'Task', 'Juntar endereço e pagamento na mesma tela', 'Active', 'doing', { mine: true, local: local('working', null, now), plugins: { [MOCK_PLUGIN_ID]: { minutes: 90 } } }),
      child(now, 4108, 'Task', 'Validar o CEP enquanto digita', 'New', 'todo', { mine: true }),
      child(now, 4109, 'Bug', 'Botão "Finalizar" some no celular deitado', 'Code Review', 'review', { local: local(null, 'Foco', now) }),
      child(now, 4110, 'Task', 'Resumo do pedido fixo na lateral', 'New', 'todo'),
      child(now, 4111, 'Task', 'Medir o abandono por etapa', 'New', 'todo'),
      child(now, 4112, 'Task', 'Texto dos erros de cartão', 'New', 'todo', { mine: true }),
      child(now, 4104, 'Task', 'Protótipo navegável', 'Closed', 'done'),
      child(now, 4105, 'Task', 'Pesquisa com clientes', 'Closed', 'done'),
    ],
  });

  return [
    // --- Azure DevOps
    story,
    az({ n: 4107, ref: 'TASK#4107', title: 'Juntar endereço e pagamento na mesma tela', type: 'Task', sourceState: 'Active', sourceStatus: 'doing', parent: storyLink, local: local('working', null, now), repoFolder: 'loja/web', hours: 1, minutes: 90 }),
    az({ n: 4108, ref: 'TASK#4108', title: 'Validar o CEP enquanto digita', type: 'Task', sourceState: 'New', sourceStatus: 'todo', parent: storyLink, repoFolder: 'loja/web', hours: 30 }),
    az({ n: 4120, ref: 'US#4120', title: 'Cupom de desconto no carrinho', type: 'User Story', sourceState: 'New', sourceStatus: 'todo', priority: 3, iteration: 'Sprint 32', tags: ['carrinho'], repoFolder: 'loja/web', hours: 50 }),
    az({
      n: 4133,
      ref: 'BUG#4133',
      title: 'Total do pedido arredonda errado com frete grátis',
      type: 'Bug',
      sourceState: 'Active',
      sourceStatus: 'doing',
      priority: 1,
      pinned: true,
      tags: ['pagamento', 'urgente', 'produção', 'regressão'],
      iteration: 'Sprint 31',
      local: local('working', null, now),
      repoFolder: 'loja/web',
      hours: 0.4,
      minutes: 45,
      note: MOCK_IRIS_NOTE,
      analysis: { lastAnalyzedAt: iso(now, 20) },
    }),
    az({ n: 4160, ref: 'BUG#4160', title: 'Busca não acha produto com acento', type: 'Bug', sourceState: 'Active', sourceStatus: 'doing', priority: 2, local: local('waiting', null, now), inboxCount: 2, repoFolder: 'loja/web', hours: 0.1 }),
    az({ n: 4098, ref: 'BUG#4098', title: 'Imagem do produto some no modo escuro', type: 'Bug', sourceState: 'Code Review', sourceStatus: 'review', roles: ['reviewer'], priority: 3, repoFolder: 'loja/web', hours: 20 }),
    az({ n: 4140, ref: 'TASK#4140', title: 'Exportar pedidos do mês em planilha', type: 'Task', sourceState: 'QA Test', sourceStatus: 'validation', local: local('done', null, now), checklist: { done: 4, total: 4 }, repoFolder: 'loja/web', hours: 9 }),
    az({ n: 4077, ref: 'BUG#4077', title: 'E-mail de confirmação chega duas vezes', type: 'Bug', sourceState: 'Closed', sourceStatus: 'done', priority: 2, repoFolder: 'loja/web', hours: 70 }),
    az({ n: 4150, ref: 'TASK#4150', title: 'Trocar o fornecedor do cálculo de frete', type: 'Task', sourceState: 'Blocked by Vendor', sourceStatus: 'todo', sourceStatusMapped: false, tags: ['frete'], hours: 96 }),
    azLog({ n: 5012, ref: 'FEAT#5012', title: 'Rastreio do pedido dentro da loja', type: 'Feature', sourceState: 'New', sourceStatus: 'todo', roles: ['assignee', 'frontend'], local: local(null, 'Bloqueado', now), priority: 4, hours: 120 }),
    azLog({ n: 5020, ref: 'TASK#5020', title: 'Etiqueta de envio em PDF', type: 'Task', sourceState: 'QA Approved', sourceStatus: 'validation', roles: ['author'], repoFolder: 'logistica/etiquetas', repoFolderSource: 'rule', hours: 28 }),

    // --- GitLab
    api({ n: 212, ref: 'api#212', title: 'Paginar a listagem de pedidos', type: 'Issue', sourceState: 'opened', sourceStatus: 'todo', priority: 3, tags: ['backend', 'desempenho'], iteration: 'v2.4', repoFolder: 'loja/api', hours: 26 }),
    api({ n: 215, ref: 'api#215', title: 'Limite de tentativas no login', type: 'Issue', sourceState: 'opened', sourceStatus: 'todo', roles: ['author'], local: local(null, 'Foco', now), priority: 2, tags: ['segurança'], repoFolder: 'loja/api', hours: 4 }),
    api({ n: 208, ref: 'api#208', title: 'Fila para o envio de e-mails', type: 'Issue', sourceState: 'Development::Em andamento', sourceStatus: 'doing', checklist: { done: 3, total: 7 }, local: local('failed', null, now), tags: ['backend'], iteration: 'v2.4', repoFolder: 'loja/api', hours: 2, minutes: 200 }),
    api({ n: 199, ref: 'api#199', title: 'Cache do catálogo por categoria', type: 'Issue', sourceState: 'Development::Em revisão', sourceStatus: 'review', priority: 3, pinned: true, repoFolder: 'loja/api', repoFolderSource: 'link', hours: 12 }),
    api({ n: 187, ref: 'api#187', title: 'Webhook de pagamento aprovado', type: 'Issue', sourceState: 'Development::Em validação', sourceStatus: 'validation', priority: 1, tags: ['pagamento'], repoFolder: 'loja/api', hours: 33 }),
    api({ n: 176, ref: 'api#176', title: 'Documentar a rota de estoque', type: 'Issue', sourceState: 'closed', sourceStatus: 'done', tags: ['docs'], repoFolder: 'loja/api', hours: 150 }),
    app({
      n: 64,
      ref: 'app-mobile#64',
      title: 'Notificação quando o pedido sai para entrega',
      type: 'Issue',
      sourceState: 'Development::Em andamento',
      sourceStatus: 'doing',
      tags: ['push'],
      analysis: { status: 'running', since: iso(now, 0.05) },
      inboxCount: 1,
      repoFolder: 'loja/app-mobile',
      repoPath: null,
      hours: 7,
    }),
    app({ n: 61, ref: 'app-mobile#61', title: 'Tela de favoritos vazia depois de sair da conta', type: 'Issue', sourceState: 'opened', sourceStatus: 'todo', priority: 4, hours: 200 }),

    // --- cards locais
    loc('loja/api', { n: 12, ref: 'L-12', title: 'Estudar fila de mensagens para os pedidos', type: 'Local', sourceState: 'Em andamento', sourceStatus: 'doing', createdByClaude: true, local: local('working', null, now), repoFolder: 'loja/api', repoFolderSource: 'agent', hours: 0.3, minutes: 30 }),
    loc('Pessoal', { n: 9, ref: 'L-9', title: 'Organizar as anotações da reunião de planejamento', type: 'Local', sourceState: 'A fazer', sourceStatus: 'todo', hours: 40 }),
    loc('loja/web', { n: 14, ref: 'L-14', title: 'Rascunho do guia de componentes', type: 'Local', sourceState: 'Em revisão', sourceStatus: 'review', pinned: true, checklist: { done: 1, total: 3 }, repoFolder: 'loja/web', repoFolderSource: 'manual', hours: 18 }),
    loc('Pessoal', { n: 11, ref: 'L-11', title: 'Curso de testes de carga', type: 'Local', sourceState: 'A fazer', sourceStatus: 'todo', local: local(null, 'Depois', now), analysis: { status: 'pending', reason: 'a Iris está fora do ar' }, inboxCount: 1, hours: 300 }),
    loc('loja/api', { n: 7, ref: 'L-7', title: 'Script para popular o banco de testes', type: 'Local', sourceState: 'Concluído', sourceStatus: 'done', createdByClaude: true, hiddenUnlessFiltered: true, repoFolder: 'loja/api', repoFolderSource: 'agent', hours: 90 }),
    loc('loja/web', { n: 4, ref: 'L-4', title: 'Comparar provedores de e-mail', type: 'Local', sourceState: 'Concluído', sourceStatus: 'done', hours: 600 }),
    loc('loja/web', { n: 15, ref: 'L-15', title: 'Conferir o contraste das cores novas', type: 'Local', sourceState: 'Em validação', sourceStatus: 'validation', createdByClaude: true, local: local('done', null, now), repoFolder: 'loja/web', repoFolderSource: 'agent', hours: 5 }),
  ];
}

export function mockBoard(now: number): BoardResponse {
  return {
    cards: mockCards(now),
    localStatusOptions: [
      { label: 'Foco', color: 'magenta' },
      { label: 'Bloqueado', color: 'red' },
      { label: 'Depois', color: 'gray' },
    ],
    repoFolders: ['logistica/etiquetas', 'loja/api', 'loja/app-mobile', 'loja/web', 'pessoal/estudos'],
    doneWindowDays: 14,
    hiddenChildStates: ['closed', 'canceled'],
    roleLabels: { frontend: 'Frontend', backend: 'Backend' },
    generatedAt: new Date(now).toISOString(),
  };
}

function syncSource(now: number, id: SyncSourceId, label: string, ok: boolean, error: string | null = null): SyncSourceState {
  return {
    id,
    label,
    running: false,
    queued: false,
    last: { startedAt: iso(now, 0.52), finishedAt: iso(now, 0.5), ok, error },
    lastOkAt: ok ? iso(now, 0.5) : iso(now, 26),
    nextAutoAt: new Date(now + (ok ? 4.5 : 0.4) * HOUR).toISOString(),
  };
}

/** O estado do sync, com uma fonte que falhou. */
export function mockSyncStatus(now: number): SyncStatusResponse {
  return {
    running: false,
    queued: false,
    autoSync: true,
    sources: [
      syncSource(now, 'azure', 'Azure', true),
      syncSource(now, 'gitlab', 'GitLab', false, `glab: a sessão em ${GITLAB_HOST} venceu (401). Rode "glab auth login".`),
      syncSource(now, 'mrs', 'MRs', true),
      syncSource(now, `p:${MOCK_PLUGIN_ID}:horas`, 'Horas', true),
    ],
  };
}

export const MOCK_PLUGIN_INFO: BoardPluginInfo = { id: MOCK_PLUGIN_ID, name: 'Plugin de demonstração', version: '1.0.0', enabled: true, client: true, rev: 'demo-1' };

export function mockSettings(now: number, board: BoardResponse): BoardSettingsResponse {
  const states = new Map<string, { source: 'azure' | 'gitlab' | 'jira'; sourceState: string; sourceStatus: SourceStatus | null; cardCount: number }>();
  for (const c of board.cards) {
    if (c.source === 'local') continue;
    const key = `${c.source}:${c.sourceState}`;
    const row = states.get(key) ?? { source: c.source, sourceState: c.sourceState, sourceStatus: c.sourceStatusMapped ? c.sourceStatus : null, cardCount: 0 };
    row.cardCount++;
    states.set(key, row);
  }
  return {
    autoSync: true,
    intervals: [
      { key: 'cards', label: 'Cards e MRs', seconds: 5 * 3_600, min: 300, max: 24 * 3_600 },
      { key: 'openMrs', label: 'MRs abertos', seconds: 600, min: 60, max: 3_600 },
      { key: `p:${MOCK_PLUGIN_ID}:horas`, label: 'Horas', seconds: 3_600, min: 300, max: 24 * 3_600 },
    ],
    statusRows: [...states.values()],
    localStatusOptions: board.localStatusOptions,
    reposRoot: REPOS_ROOT,
    repos: board.repoFolders.map((folder) => ({ folder, absPath: `${REPOS_ROOT}/${folder}`, remoteUrl: folder.startsWith('loja/') ? `https://${GITLAB_HOST}/acme/${folder}.git` : null, scannedAt: iso(now, 2) })),
    repoRules: [{ source: 'azure', match: 'etiqueta', folder: 'logistica/etiquetas' }],
    sources: [
      { source: 'azure', origin: 'acme', label: 'Azure · acme' },
      { source: 'gitlab', origin: GITLAB_HOST, label: `GitLab · ${GITLAB_HOST}` },
    ],
    plugins: [MOCK_PLUGIN_INFO],
    storage: { dbBytes: 1_480_000, freeBytes: 182_000_000_000, tables: [{ name: 'items', rows: board.cards.length }, { name: 'merge_requests', rows: 3 }] },
    mrWrite: { available: ['acme/loja-web', 'acme/loja-api'], repos: [] },
  };
}

export function mockMergeRequests(now: number): MergeRequestsResponse {
  const mr = (n: number, title: string, extra: Partial<MergeRequestView>): MergeRequestView => ({
    id: `gitlab:${GITLAB_HOST}:${n}`,
    source: 'gitlab',
    origin: GITLAB_HOST,
    ref: `api!${n}`,
    title,
    description: null,
    url: `https://${GITLAB_HOST}/acme/loja/api/-/merge_requests/${n}`,
    project: 'acme/loja/api',
    repo: 'api',
    status: 'open',
    sourceState: 'opened',
    draft: false,
    author: 'Ana Souza',
    roles: ['author'],
    reviewers: [{ name: 'Bruno Lima', vote: null, required: true }],
    sourceBranch: `feat/${n}`,
    targetBranch: 'main',
    mergeStatus: 'mergeable',
    links: [],
    createdAt: iso(now, 50),
    updatedAt: iso(now, 3),
    closedAt: null,
    syncedAt: iso(now, 0.5),
    mergeCommit: null,
    plugins: { [MOCK_PLUGIN_ID]: { deployed: n % 2 === 0 } },
    ...extra,
  });
  return {
    mergeRequests: [
      mr(88, 'Cache do catálogo por categoria', { description: MOCK_MR_DESCRIPTION, links: [{ itemId: `gitlab:${GITLAB_HOST}:199`, ref: 'api#199', title: 'Cache do catálogo por categoria', type: 'Issue', state: 'Development::Em revisão', url: null, stored: true }] }),
      mr(91, 'Fila para o envio de e-mails', { draft: true, sourceBranch: 'feat/fila-emails', updatedAt: iso(now, 1) }),
      mr(84, 'Webhook de pagamento aprovado', { status: 'merged', sourceState: 'merged', author: 'Bruno Lima', roles: ['reviewer'], reviewers: [{ name: 'Ana Souza', vote: 'approved', required: true }], closedAt: iso(now, 30), mergeCommit: '4f2a9c1' }),
      {
        ...mr(12, 'Corrige o cálculo do frete', { description: 'Fecha a task do frete.', updatedAt: iso(now, 0.4), reviewers: [], mergeStatus: 'clean', plugins: {} }),
        id: 'github:acme:9001',
        source: 'github',
        origin: 'acme',
        ref: 'loja-web#12',
        url: 'https://github.com/acme/loja-web/pull/12',
        project: 'acme/loja-web',
        repo: 'loja-web',
        sourceState: 'open',
        sourceBranch: 'corrige-frete',
        headSha: '3f9c2a7d1b4e5f60718293a4b5c6d7e8f9012345',
      },
      {
        ...mr(117, 'Total do pedido com frete grátis', { updatedAt: iso(now, 0.6) }),
        id: 'azure:acme:117',
        source: 'azure',
        origin: 'acme',
        ref: 'PR#117',
        url: 'https://dev.azure.com/acme/Loja/_git/web/pullrequest/117',
        project: 'Loja',
        repo: 'web',
        sourceState: 'active',
        sourceBranch: 'fix/total-frete-gratis',
        links: [{ itemId: 'ado:4133', ref: 'BUG#4133', title: 'Total do pedido arredonda errado com frete grátis', type: 'Bug', state: 'Active', url: null, stored: true }],
      },
      // Os outros estados que a aba de MRs desenha (board/mrs-mock.ts).
      ...mockMoreMrs(now, MOCK_PLUGIN_ID),
    ],
    days: 30,
    running: false,
    // Por origem, como o servidor manda ("azure:<org>", "gitlab:<host>"); a do GitLab falhou.
    syncs: mockMrSyncs(now),
  };
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * O servidor de mentira: guarda o quadro na memória e aplica as mudanças nele. `changed` avisa o BoardStore (como o
 * `rev` do snapshot faria).
 */
export class MockApi implements BoardApi {
  private board: BoardResponse;
  private status: SyncStatusResponse;
  private seq = 20;
  /** Os cards ocultos (GET /items?hidden=1), com um já oculto para a lista das Configurações não começar vazia. */
  private hidden: BoardCard[];
  /** O que a aba Configurações salvou (board/settings-mock.ts). */
  private readonly config = new MockSettings();
  private sourceReads = 0;
  /** Sobe a cada mudança (o `rev` do resumo). */
  rev = 1;
  syncing: SyncSourceId[] = [];

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly changed: () => void = () => undefined,
    /** Quanto dura o sync de mentira. */
    private readonly syncMs = 1_600,
  ) {
    this.board = mockBoard(this.now());
    this.status = mockSyncStatus(this.now());
    this.hidden = [make(this.now(), 'azure', 'Loja', 'Loja', { n: 4031, ref: 'TASK#4031', title: 'Trocar o ícone do carrinho', type: 'Task', sourceState: 'New', sourceStatus: 'todo', hours: 400 })];
  }

  private bump(): void {
    this.rev++;
    this.board = { ...this.board, generatedAt: new Date(this.now()).toISOString() };
    this.changed();
  }

  private find(id: string): BoardCard {
    const card = this.board.cards.find((c) => c.id === id);
    if (!card) throw new Error('card não encontrado');
    return card;
  }

  private replace(id: string, next: BoardCard | null): void {
    this.board = { ...this.board, cards: this.board.cards.flatMap((c) => (c.id === id ? (next ? [next] : []) : [c])) };
    this.bump();
  }

  async items(): Promise<BoardResponse> {
    return this.board;
  }

  async hiddenItems(): Promise<BoardResponse> {
    return { ...this.board, cards: this.hidden };
  }

  /** Um card do quadro, um oculto ou um filho de contexto (os detalhes abrem para os três). */
  private anyCard(id: string): BoardCard {
    return this.board.cards.find((c) => c.id === id) ?? this.hidden.find((c) => c.id === id) ?? this.contextCard(id) ?? this.find(id);
  }

  /** Um filho que não é card do quadro (veio só como contexto da história): vira um card para os detalhes. */
  private contextCard(id: string): BoardCard | null {
    for (const parent of this.board.cards) {
      const kid = parent.children.find((c) => c.id === id);
      if (!kid) continue;
      const { children: _children, plugins: _plugins, ...base } = parent;
      return { ...base, id: kid.id, ref: kid.ref, title: kid.title, type: kid.type, sourceState: kid.sourceState, sourceStatus: kid.sourceStatus, local: kid.local, url: parent.url.replace(/\d+$/, kid.id.split(':').pop() ?? ''), roles: kid.mine ? ['assignee'] : [], tags: [], checklist: null, pinned: false, note: null, inboxCount: 0, analysis: null, parent: { id: parent.id, ref: parent.ref, title: parent.title, type: parent.type }, children: [], ...(kid.plugins ? { plugins: kid.plugins } : {}) };
    }
    return null;
  }

  async item(id: string): Promise<ItemDetails> {
    return mockItemDetails(this.anyCard(id), this.now());
  }

  async patchItem(id: string, patch: Parameters<BoardApi['patchItem']>[1]): Promise<void> {
    const wasHidden = this.hidden.find((c) => c.id === id);
    if (wasHidden) {
      // "Mostrar de novo": o card volta para o quadro.
      if (patch.hidden !== false) return;
      this.hidden = this.hidden.filter((c) => c.id !== id);
      this.board = { ...this.board, cards: [...this.board.cards, wasHidden] };
      return this.bump();
    }
    const card = this.find(id);
    if (patch.hidden) {
      this.hidden = [...this.hidden, card];
      return this.replace(id, null);
    }
    const next: BoardCard = { ...card, local: { ...card.local } };
    if (patch.manualStatus !== undefined) next.local.manual = patch.manualStatus;
    if (patch.pinned !== undefined) next.pinned = patch.pinned;
    if (patch.note !== undefined) next.note = patch.note;
    if (patch.repoFolder !== undefined) {
      next.repos = mockRepos(patch.repoFolder);
      next.repoFolder = patch.repoFolder;
      next.repoFolderSource = patch.repoFolder ? 'manual' : null;
      next.repoPath = patch.repoFolder ? `${REPOS_ROOT}/${patch.repoFolder}` : null;
    }
    this.replace(id, next);
  }

  async itemSource(id: string, refresh?: boolean): Promise<ItemSourceResponse> {
    await wait(refresh ? 500 : 150);
    return mockItemSource(this.anyCard(id), this.now(), !!refresh, ++this.sourceReads);
  }

  async requestAnalysis(id: string): Promise<Awaited<ReturnType<BoardApi['requestAnalysis']>>> {
    const card = this.find(id);
    if (card.analysis?.status === 'running') throw new Error('a Iris já está analisando este card');
    if (!card.inboxCount && !card.note) throw new Error('não há anotações para analisar');
    const next: BoardCard = { ...card, analysis: { ...card.analysis, status: 'requested', since: new Date(this.now()).toISOString() } };
    this.replace(id, next);
    return { id, ref: card.ref, title: card.title, project: card.project, note: card.note, inbox: [], analysis: next.analysis };
  }

  async localCards(): Promise<Awaited<ReturnType<BoardApi['localCards']>>> {
    return this.board.cards.filter((c) => c.source === 'local').map((c) => ({ id: c.id, ref: c.ref, title: c.title, project: c.project, column: c.sourceState, updatedAt: c.updatedAt }));
  }

  async createLocalCard(input: NewLocalCard): Promise<{ id: string; ref: string }> {
    const title = input.title.trim();
    if (!title) throw new Error('Informe o título');
    const n = ++this.seq;
    const folder = input.repoFolder ?? null;
    const project = input.project?.trim() || folder || 'Local';
    const card = make(this.now(), 'local', project, project, { n, ref: `L-${n}`, title, type: 'Local', sourceState: 'A fazer', sourceStatus: 'todo', repoFolder: folder, repoFolderSource: folder ? 'manual' : null, hours: 0 });
    this.board = { ...this.board, cards: [...this.board.cards, card] };
    this.bump();
    return { id: card.id, ref: card.ref };
  }

  async updateLocalCard(id: string, patch: Parameters<BoardApi['updateLocalCard']>[1]): Promise<{ linkedTo?: string }> {
    const card = this.find(id);
    if (patch.linkTo) {
      this.replace(id, null);
      return { linkedTo: patch.linkTo };
    }
    this.replace(id, { ...card, ...(patch.title ? { title: patch.title } : {}), ...(patch.status ? { sourceStatus: patch.status, sourceState: patch.status } : {}) });
    return {};
  }

  /** O que as escritas de mentira mudaram nos PRs, e os comentários que elas criaram. */
  private mrPatches = new Map<string, Partial<MergeRequestView>>();
  private mrNewComments = new Map<string, SourceComment[]>();

  async mergeRequests(): Promise<MergeRequestsResponse> {
    const data = mockMergeRequests(this.now());
    const writable = new Set(this.config.mrWriteRepos.map((r) => r.toLowerCase()));
    return {
      ...data,
      mergeRequests: data.mergeRequests.map((m) => ({ ...m, ...this.mrPatches.get(m.id), ...(m.source === 'github' && writable.has(m.project.toLowerCase()) ? { writable: true } : {}) })),
    };
  }

  /** Uma escrita de mentira: as mesmas recusas do servidor que a tela pode provocar. */
  private async mrWrite(id: string, change: (mr: MergeRequestView) => Partial<MergeRequestView>): Promise<MrWriteResponse> {
    await wait(400);
    const find = async () => (await this.mergeRequests()).mergeRequests.find((m) => m.id === id);
    const mr = await find();
    if (!mr) throw new Error('MR não encontrado');
    if (!mr.writable) throw new Error(`repositório fora da lista de escrita: ${mr.project} (a lista fica na aba Configurações do quadro)`);
    this.mrPatches.set(id, { ...this.mrPatches.get(id), ...change(mr), updatedAt: new Date(this.now()).toISOString() });
    this.bump();
    return { mr: (await find())!, url: mr.url };
  }

  mrComment(id: string, body: string): Promise<MrWriteResponse> {
    return this.mrWrite(id, () => {
      this.mrNewComments.set(id, [...(this.mrNewComments.get(id) ?? []), { author: 'Ana Souza', at: new Date(this.now()).toISOString(), format: 'markdown', content: body }]);
      return {};
    });
  }

  mrEdit(id: string, patch: MrEditRequest): Promise<MrWriteResponse> {
    return this.mrWrite(id, () => ({
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.targetBranch !== undefined ? { targetBranch: patch.targetBranch } : {}),
      ...(patch.state === 'closed' ? { status: 'closed' as const, sourceState: 'closed', closedAt: new Date(this.now()).toISOString(), mergeStatus: null } : {}),
      ...(patch.state === 'open' ? { status: 'open' as const, sourceState: 'open', closedAt: null, mergeStatus: 'clean' } : {}),
    }));
  }

  /** Na demonstração nenhum job de versão está rodando. */
  async mrMergeCheck(): Promise<MrMergeCheckResponse> {
    await wait(150);
    return { blocked: null };
  }

  mrMerge(id: string, sha: string): Promise<MrWriteResponse> {
    return this.mrWrite(id, (mr) => {
      if (mr.headSha !== sha) throw new Error(`o GitHub recusou (${mr.ref}): Head branch was modified. Review and try the merge again.`);
      return { status: 'merged' as const, sourceState: 'merged', closedAt: new Date(this.now()).toISOString(), mergeStatus: null, mergeCommit: '9a8b7c6d5e4f30211203f4e5d6c7b8a901234567' };
    });
  }

  async mrComments(id: string, refresh = false): Promise<Awaited<ReturnType<BoardApi['mrComments']>>> {
    const mr = (await this.mergeRequests()).mergeRequests.find((m) => m.id === id);
    if (!mr) throw new Error('MR não encontrado');
    // Ler "na fonte" demora um pouco, como de verdade.
    await wait(refresh ? 700 : 150);
    const data = mockMrComments(mr, this.now(), refresh);
    return { ...data, comments: [...data.comments, ...(this.mrNewComments.get(id) ?? [])] };
  }

  async syncStatus(): Promise<SyncStatusResponse> {
    const running = this.syncing;
    return { ...this.status, running: running.length > 0, sources: this.status.sources.map((s) => ({ ...s, running: running.includes(s.id) })) };
  }

  /** Um sync de mentira: demora um pouco, o GitLab falha de novo e o resto passa. */
  async sync(sources?: SyncSourceId[]): Promise<SyncResult> {
    const ids = sources?.length ? sources : this.status.sources.filter((s) => !s.id.startsWith('p:')).map((s) => s.id);
    this.syncing = ids;
    this.changed();
    await wait(this.syncMs);
    const at = new Date(this.now()).toISOString();
    const results: SyncResult['sources'] = {};
    for (const id of ids) {
      results[id] = id === 'gitlab' ? { ok: false, error: this.status.sources.find((s) => s.id === id)?.last?.error ?? 'falhou' } : { ok: true };
    }
    this.status = {
      ...this.status,
      sources: this.status.sources.map((s) => {
        const r = results[s.id];
        return r ? { ...s, last: { startedAt: at, finishedAt: at, ok: r.ok, error: r.ok ? null : (r.error ?? null) }, lastOkAt: r.ok ? at : s.lastOkAt } : s;
      }),
    };
    this.syncing = [];
    this.bump();
    return { ok: Object.values(results).every((r) => r?.ok), sources: results };
  }

  private baseSettings(): BoardSettingsResponse {
    return { ...mockSettings(this.now(), this.board), autoSync: this.status.autoSync };
  }

  async settings(): Promise<BoardSettingsResponse> {
    return this.config.view(this.baseSettings());
  }

  async saveSettings(update: Parameters<BoardApi['saveSettings']>[0]): Promise<BoardSettingsResponse> {
    this.config.save(update, this.baseSettings());
    if (update.autoSync !== undefined) this.status = { ...this.status, autoSync: update.autoSync };
    if (update.localStatusOptions) this.board = { ...this.board, localStatusOptions: update.localStatusOptions };
    // O mapa novo vale para os cards na hora (o servidor refaz a coluna de cada um ao salvar).
    if (update.statusMap) this.board = { ...this.board, cards: this.board.cards.map((c) => this.config.applyStatus(c)) };
    // A lista de escrita muda o que a lista de MRs marca: o `rev` sobe, como no servidor (o banco mudou).
    if (update.localStatusOptions || update.statusMap || update.mrWriteRepos) this.bump();
    else this.changed();
    return this.settings();
  }

  async scanRepos(): Promise<unknown> {
    await wait(400);
    this.config.scan(this.now());
    return { root: REPOS_ROOT, count: this.board.repoFolders.length, withRemote: this.board.repoFolders.filter((f) => f.startsWith('loja/')).length };
  }

  async storage(): Promise<Awaited<ReturnType<BoardApi['storage']>>> {
    return { ...this.config.storage(this.baseSettings(), this.now()) };
  }

  async storageCleanup(body?: unknown): Promise<unknown> {
    return this.config.cleanup(body, this.now());
  }

  async storageVacuum(): Promise<unknown> {
    await wait(400);
    return this.config.vacuum();
  }

  async plugins(): Promise<BoardPluginInfo[]> {
    return [MOCK_PLUGIN_INFO];
  }

  /** As rotas do plugin de demonstração: GET /hours devolve os minutos do dia. */
  async plugin<T = unknown>(id: string, method: string, path: string): Promise<T> {
    if (id !== MOCK_PLUGIN_ID || method.toUpperCase() !== 'GET' || !path.startsWith('/hours')) throw new Error('rota desconhecida');
    const minutes = this.board.cards.reduce((sum, c) => sum + (((c.plugins?.[MOCK_PLUGIN_ID] as { minutes?: number } | undefined)?.minutes ?? 0) || 0), 0);
    return { minutes, goal: 480 } as T;
  }

  /** O resumo que o servidor poria no snapshot. */
  summary(): BoardSummary {
    const cards = this.board.cards.filter((c) => !c.hiddenUnlessFiltered);
    const counts = Object.fromEntries(SOURCE_STATUSES.map((s) => [s, cards.filter((c) => c.sourceStatus === s).length])) as Record<SourceStatus, number>;
    const doing = cards.filter((c) => c.sourceStatus === 'doing');
    const room = (c: BoardCard) => ({ id: c.id, ref: c.ref, title: c.title, source: c.source, sourceStatus: c.sourceStatus, claude: c.local.claude });
    const rooms: BoardSummary['rooms'] = {};
    for (const c of doing) for (const { path } of c.repos) if (path) (rooms[path] ??= []).length < 3 && rooms[path].push(room(c));
    return {
      rev: this.rev,
      syncing: this.syncing.length > 0,
      syncingSources: this.syncing,
      lastSyncAt: this.status.sources.map((s) => s.lastOkAt).filter((v): v is string => !!v).sort().pop() ?? null,
      counts,
      rooms,
      lobby: doing.slice(0, 3).map(room),
      pluginsRev: MOCK_PLUGIN_INFO.rev,
    };
  }
}

interface DemoExtras {
  minutes?: number;
  deployed?: boolean;
}
const extrasOf = (v: unknown): DemoExtras => (v && typeof v === 'object' ? (v as DemoExtras) : {});

/**
 * O plugin de demonstração: "horas" de mentira por card. Escrito como um plugin de verdade (só usa o `ctx`), para
 * exercitar cada ponto da API: etiquetas no card e no filho, campo no modal, faixa do topo, uma aba e os pontos dos MRs.
 */
export const mockPluginFactory: BoardClientPluginFactory = (ctx) => {
  const sumOf = (minutes: number | undefined) => (minutes && minutes > 0 ? minutes : 0);
  /** Os MRs que a ação "Conferir a publicação" já viu publicados (fica só na memória da página). */
  const published = new Set<string>();
  const deployed = (mr: MergeRequestView, extras: unknown): boolean => !!extrasOf(extras).deployed || published.has(mr.id);
  return {
    locales: {
      en: { 'Horas: {0}': 'Hours: {0}', 'Horas em {0}: {1} de {2}': 'Hours on {0}: {1} of {2}', 'Dia anterior': 'Previous day', 'Dia seguinte': 'Next day', Hoje: 'Today', 'Resumo das horas': 'Hours summary', 'Em produção': 'In production', 'Só em produção': 'In production only', 'Horas do card': 'Card hours', 'Ver o pipeline': 'View the pipeline', 'Aguardando publicação': 'Waiting for release', Publicado: 'Released', 'Sincronizar horas': 'Sync hours', 'Conferir a publicação': 'Check the release', 'Falta publicar': 'Not released yet' },
      es: { 'Horas: {0}': 'Horas: {0}', 'Horas em {0}: {1} de {2}': 'Horas el {0}: {1} de {2}', 'Dia anterior': 'Día anterior', 'Dia seguinte': 'Día siguiente', Hoje: 'Hoy', 'Resumo das horas': 'Resumen de horas', 'Em produção': 'En producción', 'Só em produção': 'Solo en producción', 'Horas do card': 'Horas de la tarjeta', 'Ver o pipeline': 'Ver el pipeline', 'Aguardando publicação': 'Esperando publicación', Publicado: 'Publicado', 'Sincronizar horas': 'Sincronizar horas', 'Conferir a publicação': 'Comprobar la publicación', 'Falta publicar': 'Falta publicar' },
      fr: { 'Horas: {0}': 'Heures : {0}', 'Horas em {0}: {1} de {2}': 'Heures le {0} : {1} sur {2}', 'Dia anterior': 'Jour précédent', 'Dia seguinte': 'Jour suivant', Hoje: "Aujourd'hui", 'Resumo das horas': 'Résumé des heures', 'Em produção': 'En production', 'Só em produção': 'En production uniquement', 'Horas do card': 'Heures de la carte', 'Ver o pipeline': 'Voir le pipeline', 'Aguardando publicação': 'En attente de publication', Publicado: 'Publié', 'Sincronizar horas': 'Synchroniser les heures', 'Conferir a publicação': 'Vérifier la publication', 'Falta publicar': 'Reste à publier' },
    },
    cardTags(card, extras) {
      // As horas do card e as dos filhos (a história soma as tarefas dela).
      const total = sumOf(extrasOf(extras).minutes) + card.children.reduce((sum, c) => sum + sumOf(extrasOf(c.plugins?.[ctx.id]).minutes), 0);
      return total ? [{ text: ctx.tr('Horas: {0}', [ctx.formatMinutes(total)]), color: 'cyan' }] : [];
    },
    childTags(_child, extras) {
      const minutes = sumOf(extrasOf(extras).minutes);
      return minutes ? [{ text: ctx.formatMinutes(minutes), color: 'cyan' }] : [];
    },
    cardFields(_card, extras) {
      const minutes = sumOf(extrasOf(extras).minutes);
      return minutes ? [{ label: ctx.tr('Horas do card'), value: ctx.formatMinutes(minutes) }] : [];
    },
    headerBar(header) {
      const total = ctx.cards().reduce((sum, c) => sum + sumOf(extrasOf(c.plugins?.[ctx.id]).minutes), 0);
      const move = (days: number) => {
        const [y, m, d] = header.day.split('-').map(Number);
        const next = new Date(y, m - 1, d + days);
        const key = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
        header.setDay(key === ctx.today() ? null : key);
      };
      const day = header.day === ctx.today() ? ctx.tr('Hoje') : header.day.split('-').reverse().join('/');
      return ctx.h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
        ctx.button('‹', () => move(-1), { small: true }),
        ctx.h('span', { text: ctx.tr('Horas em {0}: {1} de {2}', [day, ctx.formatMinutes(total), ctx.formatMinutes(480)]) }),
        ctx.button('›', () => move(1), { small: true }),
        ctx.tag({ text: `${Math.round((total / 480) * 100)}%`, color: total >= 480 ? 'green' : 'gold' }),
      );
    },
    panels: [
      {
        id: 'resumo',
        label: 'Horas (demo)',
        mount(root) {
          const list = ctx.h('ul', { style: { display: 'grid', gap: '6px', margin: '0', padding: '0', listStyle: 'none' } });
          const draw = () => {
            list.replaceChildren(
              ...ctx
                .cards()
                .filter((c) => sumOf(extrasOf(c.plugins?.[ctx.id]).minutes))
                .map((c) =>
                  ctx.h(
                    'li',
                    { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
                    ctx.tag({ text: ctx.formatMinutes(sumOf(extrasOf(c.plugins?.[ctx.id]).minutes)), color: 'cyan' }),
                    ctx.button(c.ref, () => ctx.openCard(c.id), { small: true }),
                    ctx.h('span', { text: c.title }),
                  ),
                ),
            );
          };
          draw();
          const off = ctx.onChange(draw);
          root.append(ctx.h('h3', { text: ctx.tr('Resumo das horas') }), list, ctx.button(ctx.tr('Sincronizar horas'), () => void ctx.sync('horas').then(() => ctx.refresh()), { primary: true }));
          return off;
        },
      },
    ],
    mrStatus(mr, extras) {
      if (mr.status !== 'merged') return null;
      return deployed(mr, extras) ? { text: ctx.tr('Publicado'), color: 'green', pending: false } : { text: ctx.tr('Aguardando publicação'), color: 'gold', pending: true, order: 1 };
    },
    mrTags(mr, extras) {
      return deployed(mr, extras) ? [{ text: ctx.tr('Em produção'), color: 'green' }] : [];
    },
    mrFields(mr) {
      return [{ label: 'Pipeline', value: { text: `#${mr.ref.replace(/\D/g, '')}`, href: `${mr.url}/pipelines` } }];
    },
    mrActions(mr) {
      const actions: ReturnType<NonNullable<BoardClientPlugin['mrActions']>> = [{ label: ctx.tr('Ver o pipeline'), href: `${mr.url}/pipelines` }];
      // Uma ação que roda algo (`run`): "confere" a publicação de um MR mergeado e o status muda.
      if (mr.status === 'merged' && !deployed(mr, mr.plugins?.[ctx.id])) {
        actions.unshift({
          label: ctx.tr('Conferir a publicação'),
          primary: true,
          run: async () => {
            await new Promise((resolve) => setTimeout(resolve, 900));
            published.add(mr.id);
            ctx.refresh();
          },
        });
      }
      return actions;
    },
    mrFilters: [
      { id: 'producao', label: 'Só em produção', count: true, match: (mr, extras) => deployed(mr, extras) },
      { id: 'publicar', label: 'Falta publicar', count: true, match: (mr, extras) => mr.status === 'merged' && !deployed(mr, extras) },
    ],
  };
};
