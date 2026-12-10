// Fork (Board): o que a aba "Merge requests" lê no servidor de mentira (?mock=1), além dos quatro MRs de board/mock.ts:
// mais MRs e PRs (cada estado que a aba desenha: rascunho, conflito, pipeline rodando, votos do Azure, fechado, card
// ligado que não está no quadro), o estado do sync por origem (com uma que falhou), descrições em Markdown e em HTML e
// os comentários "lidos da fonte". Tudo fictício (organização "acme", Ana Souza, Bruno Lima, gitlab.example.com).
// O `MockApi` (board/mock.ts) só repassa para cá.
import type { MergeRequestView, MrCommentsResponse, MrSyncState, SourceComment } from '../../../shared/board';

const HOUR = 3_600_000;
const GITLAB_HOST = 'gitlab.example.com';
const AZURE_ORG = 'acme';

const iso = (now: number, hoursAgo: number): string => new Date(now - hoursAgo * HOUR).toISOString();

/** A descrição (Markdown) do MR api!88, com o que um MR de verdade costuma trazer. */
export const MOCK_MR_DESCRIPTION = [
  '## O que muda',
  '',
  'O catálogo passa a guardar o resultado **por categoria**, em vez de uma chave só para a loja inteira.',
  '',
  '- chave nova: `catalogo:<categoria>:<pagina>`',
  '- a troca de preço limpa só a categoria do produto',
  '- sem categoria, vale a chave `catalogo:todas`',
  '',
  '## Como testar',
  '',
  '1. Abrir duas categorias diferentes',
  '2. Mudar o preço de um produto',
  '3. Conferir que só a categoria dele é lida de novo',
  '',
  '```ts',
  "const chave = `catalogo:${categoria ?? 'todas'}:${pagina}`;",
  '```',
  '',
  `Fecha a issue [api#199](https://${GITLAB_HOST}/acme/loja/api/-/issues/199).`,
].join('\n');

/**
 * A descrição de um PR do Azure (Markdown, como a de um MR), com o que não pode virar página: HTML solto fica como
 * texto e um endereço que não é http(s) não vira link.
 */
const AZURE_DESCRIPTION = [
  'A busca passa a ignorar acentos e maiúsculas nos dois lados da comparação.',
  '',
  '- normaliza o termo digitado',
  '- normaliza o nome do produto no índice',
  '',
  '| Termo | Antes | Depois |',
  '| --- | --- | --- |',
  '| `cafe` | 0 produtos | 12 produtos |',
  '| `Açúcar` | 3 produtos | 3 produtos |',
  '',
  '> Depois do deploy o índice precisa ser refeito.',
  '',
  'Detalhes no [wiki da busca](https://dev.azure.com/acme/Loja/_wiki/wikis/Loja.wiki/12/Busca).',
  '',
  '<script>window.alert("não pode rodar")</script>',
  '',
  '[link que não pode ficar clicável](javascript:alert(1))',
].join('\n');

/** O estado do sync dos MRs por origem (o servidor manda "azure:<org>" e "gitlab:<host>"): a do GitLab falhou. */
export function mockMrSyncs(now: number): MrSyncState[] {
  return [
    { origin: `azure:${AZURE_ORG}`, last: { startedAt: iso(now, 0.5), ok: true, error: null }, lastOkAt: iso(now, 0.5) },
    { origin: 'github:acme', last: { startedAt: iso(now, 0.5), ok: true, error: null }, lastOkAt: iso(now, 0.5) },
    { origin: `gitlab:${GITLAB_HOST}`, last: { startedAt: iso(now, 0.5), ok: false, error: `glab: a sessão em ${GITLAB_HOST} venceu (401). Rode "glab auth login".` }, lastOkAt: iso(now, 26) },
  ];
}

/** Os MRs e PRs a mais (os quatro primeiros ficam em board/mock.ts). `pluginId`: de quem são os dados em `plugins`. */
export function mockMoreMrs(now: number, pluginId: string): MergeRequestView[] {
  const base = (n: number, title: string): MergeRequestView => ({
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
    createdAt: iso(now, 60),
    updatedAt: iso(now, 4),
    closedAt: null,
    syncedAt: iso(now, 0.5),
    mergeCommit: null,
    plugins: { [pluginId]: { deployed: false } },
  });
  const gitlab = (n: number, title: string, extra: Partial<MergeRequestView>): MergeRequestView => ({ ...base(n, title), ...extra });
  const azure = (n: number, title: string, extra: Partial<MergeRequestView>): MergeRequestView => ({
    ...base(n, title),
    id: `azure:${AZURE_ORG}:${n}`,
    source: 'azure',
    origin: AZURE_ORG,
    ref: `PR#${n}`,
    url: `https://dev.azure.com/acme/Loja/_git/web/pullrequest/${n}`,
    project: 'Loja',
    repo: 'web',
    sourceState: 'active',
    mergeStatus: 'succeeded',
    ...extra,
  });
  return [
    gitlab(93, 'Limite de tentativas no login', {
      description: 'Bloqueia o login por 15 minutos depois de 5 senhas erradas seguidas.\n\n- [x] contador por conta\n- [ ] aviso por e-mail',
      sourceBranch: 'feat/limite-de-tentativas-no-login',
      mergeStatus: 'conflict',
      reviewers: [
        { name: 'Bruno Lima', vote: null, required: true },
        { name: 'Ana Souza', vote: null, required: false },
      ],
      links: [{ itemId: `gitlab:${GITLAB_HOST}:215`, ref: 'api#215', title: 'Limite de tentativas no login', type: 'Issue', state: 'opened', url: null, stored: true }],
      updatedAt: iso(now, 7),
    }),
    gitlab(90, 'Paginar a listagem de pedidos', {
      author: 'Bruno Lima',
      roles: ['reviewer', 'assignee'],
      reviewers: [{ name: 'Ana Souza', vote: null, required: true }],
      sourceBranch: 'feat/212-paginar-a-listagem-de-pedidos-com-cursor-em-vez-de-offset',
      targetBranch: 'release/2.4',
      mergeStatus: 'ci_still_running',
      links: [{ itemId: `gitlab:${GITLAB_HOST}:212`, ref: 'api#212', title: 'Paginar a listagem de pedidos', type: 'Issue', state: 'opened', url: null, stored: true }],
      updatedAt: iso(now, 0.3),
    }),
    gitlab(41, 'Avaliação do pedido com estrelas', {
      ref: 'app-mobile!41',
      url: `https://${GITLAB_HOST}/acme/loja/app-mobile/-/merge_requests/41`,
      project: 'acme/loja/app-mobile',
      repo: 'app-mobile',
      status: 'merged',
      sourceState: 'merged',
      mergeStatus: 'not_open',
      sourceBranch: 'feat/avaliacao-com-estrelas',
      targetBranch: 'develop',
      closedAt: iso(now, 9),
      updatedAt: iso(now, 9),
      mergeCommit: 'a81c03e',
    }),
    gitlab(79, 'Trocar o cliente HTTP da integração de frete', {
      status: 'closed',
      sourceState: 'closed',
      mergeStatus: 'not_open',
      sourceBranch: 'chore/cliente-http',
      closedAt: iso(now, 140),
      updatedAt: iso(now, 140),
      createdAt: iso(now, 300),
    }),
    azure(119, 'Busca acha produto com acento', {
      description: AZURE_DESCRIPTION,
      sourceBranch: 'fix/busca-com-acento',
      mergeStatus: 'conflicts',
      reviewers: [
        { name: 'Bruno Lima', vote: 'aguardando autor', required: true },
        { name: '[Loja]\\Revisores', vote: 'rejeitou', required: false },
      ],
      links: [{ itemId: 'ado:4160', ref: 'BUG#4160', title: 'Busca não acha produto com acento', type: 'Bug', state: 'Active', url: null, stored: true }],
      updatedAt: iso(now, 2),
    }),
    azure(112, 'E-mail de confirmação não repete', {
      status: 'merged',
      sourceState: 'completed',
      author: 'Bruno Lima',
      roles: ['reviewer'],
      reviewers: [
        { name: 'Ana Souza', vote: 'aprovou', required: true },
        { name: 'Bruno Lima', vote: 'aprovou com sugestões', required: false },
      ],
      sourceBranch: 'fix/email-duplicado',
      links: [
        { itemId: 'ado:4077', ref: 'BUG#4077', title: 'E-mail de confirmação chega duas vezes', type: 'Bug', state: 'Closed', url: null, stored: true },
        { itemId: 'ado:3990', ref: 'US#3990', title: 'Fila única para os e-mails da loja', type: 'User Story', state: 'Closed', url: 'https://dev.azure.com/acme/Loja/_workitems/edit/3990', stored: false },
        { itemId: 'ado:3991', ref: 'TASK#3991', title: 'Guardar o id do envio', type: 'Task', state: 'Closed', url: 'https://dev.azure.com/acme/Loja/_workitems/edit/3991', stored: false },
        { itemId: 'ado:3992', ref: 'TASK#3992', title: 'Teste do envio repetido', type: 'Task', state: 'Closed', url: null, stored: false },
      ],
      closedAt: iso(now, 52),
      updatedAt: iso(now, 52),
      mergeCommit: '9d04b7f2',
      plugins: { [pluginId]: { deployed: true } },
    }),
  ];
}

/** Os comentários "lidos da fonte" de um MR: threads em aberto e resolvidas, em Markdown (GitLab) e em HTML (Azure). */
function comments(mr: Pick<MergeRequestView, 'source' | 'status' | 'ref'>, now: number): SourceComment[] {
  if (mr.status === 'closed') return [];
  if (mr.source === 'azure') {
    return [
      { author: 'Bruno Lima', at: iso(now, 6), format: 'html', content: '<div>O índice antigo precisa ser refeito depois do deploy, senão a busca continua com acento.</div>', context: '/src/busca/indice.ts', status: 'ativo' },
      { author: 'Ana Souza', at: iso(now, 5), format: 'html', content: '<div>Boa. Vou pôr um passo de <b>reindexar</b> na publicação.</div><img src="https://dev.azure.com/acme/_apis/imagem.png" alt="tela da busca">', context: '/src/busca/indice.ts', status: 'ativo' },
      { author: 'Bruno Lima', at: iso(now, 30), format: 'html', content: '<div>Pode trocar o nome da função para <code>semAcento</code>?</div>', context: '/src/busca/texto.ts', status: 'resolvido' },
      { author: 'Ana Souza', at: iso(now, 28), format: 'html', content: '<div>Não vamos mexer no componente antigo neste PR.</div>', status: 'não será corrigido' },
    ];
  }
  return [
    { author: 'Bruno Lima', at: iso(now, 2), format: 'markdown', content: 'Faltou cobrir o caso **sem categoria**:\n\n```ts\ncatalogo(undefined, 1)\n```', context: 'src/catalogo.ts:42', status: 'aberto' },
    { author: 'Ana Souza', at: iso(now, 1.5), format: 'markdown', content: 'Verdade, vou pôr um teste. Fica na chave `catalogo:todas`.', context: 'src/catalogo.ts:42', status: 'aberto' },
    { author: 'Bruno Lima', at: iso(now, 20), format: 'markdown', content: 'O tempo de vida de 10 minutos está bom para começar.', context: 'src/cache.ts:8', status: 'resolvido' },
    { author: 'Ana Souza', at: iso(now, 44), format: 'markdown', content: `Abri o MR. Os números de antes e depois estão [na issue](https://${GITLAB_HOST}/acme/loja/api/-/issues/199).` },
  ];
}

/**
 * GET /merge-requests/:id/comments de mentira. A primeira leitura vem da cópia guardada; com `refresh`, relê "na
 * fonte": no GitLab a fonte não responde (a sessão venceu, como no sync) e volta a última cópia com o erro; no Azure
 * chega um comentário novo.
 */
export function mockMrComments(mr: MergeRequestView, now: number, refresh: boolean): MrCommentsResponse {
  const head = { id: mr.id, ref: mr.ref, title: mr.title, url: mr.url, status: mr.status };
  const list = comments(mr, now);
  if (!refresh) return { mr: head, comments: list, fetchedAt: iso(now, 3), cached: true };
  if (mr.source === 'gitlab') return { mr: head, comments: list, fetchedAt: iso(now, 3), cached: true, error: `glab: a sessão em ${GITLAB_HOST} venceu (401)` };
  const fresh: SourceComment = { author: 'Bruno Lima', at: iso(now, 0.05), format: 'html', content: '<div>Reli agora: por mim pode seguir.</div>' };
  return { mr: head, comments: mr.status === 'closed' ? list : [fresh, ...list], fetchedAt: iso(now, 0), cached: false };
}
