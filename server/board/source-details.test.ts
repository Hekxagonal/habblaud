// Fork (Board): os detalhes de um card lidos da fonte (com a saída das CLIs de mentira) e o cache deles.
import { describe, expect, it } from 'vitest';
import { getItem } from './cards';
import { BoardError } from './ctx';
import { getCachedDetails, getSourceDetails, itemSourceResponse, wantsRefresh } from './source-cache';
import { detailsForAgents, fetchDetailsByUrl, fetchSourceDetails, htmlToText } from './source-details';
import { createTestCtx, type TestCliHandler } from './test-ctx';
import { insertItem, TEST_CONFIG } from './test-items';

const NOW = new Date('2026-03-20T12:00:00.000Z');

const WORK_ITEM = {
  id: 158,
  fields: {
    'System.Title': 'Erro no login',
    'System.State': 'Active',
    'System.WorkItemType': 'Bug',
    'System.TeamProject': 'Loja',
    'System.ChangedDate': '2026-03-05T10:00:00Z',
    'System.AssignedTo': { displayName: 'Ana Souza', uniqueName: 'ana@example.com' },
    'System.Description': '<p>Ao entrar&nbsp;dá erro</p><p>e trava</p>',
    'Microsoft.VSTS.Common.AcceptanceCriteria': '   ',
    'Microsoft.VSTS.TCM.ReproSteps': '1. abrir &gt; entrar',
  },
  relations: [
    { rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'https://dev.azure.com/acme/_apis/wit/workItems/100', attributes: { name: 'Parent' } },
    { rel: 'System.LinkTypes.Related', url: 'https://dev.azure.com/acme/_apis/wit/workItems/300', attributes: { name: 'Related' } },
    { rel: 'Custom.Link', url: 'https://dev.azure.com/acme/_apis/wit/workItems/301', attributes: { name: 'Depende de' } },
    { rel: 'ArtifactLink', url: 'vstfs:///Git/PullRequestId/proj-1%2FREPO-1%2F77', attributes: { name: 'Pull Request' } },
    { rel: 'ArtifactLink', url: 'vstfs:///Git/Commit/proj-1%2Frepo-1%2Fabcdef1234567890', attributes: { name: 'Fixed in Commit' } },
    { rel: 'ArtifactLink', url: 'vstfs:///Git/Ref/proj-1%2Frepo-9%2FGBfeature%2Flogin', attributes: { name: 'Branch' } },
    { rel: 'ArtifactLink', url: 'vstfs:///Build/Build/123', attributes: { name: 'Build' } },
    { rel: 'AttachedFile', url: 'https://dev.azure.com/acme/_apis/wit/attachments/abc', attributes: { name: 'tela.png' } },
    { rel: 'Hyperlink', url: 'https://example.com/doc', attributes: { comment: 'Documento' } },
    { rel: 'quebrada' },
  ],
};

const COMMENTS = {
  totalCount: 5,
  comments: [
    { text: '<div>Segundo, com <b>negrito</b></div>', createdDate: '2026-03-04T10:00:00Z', createdBy: { displayName: 'Bruno Lima' } },
    { text: '**primeiro**', format: 'markdown', createdDate: '2026-03-03T10:00:00Z', createdBy: { displayName: 'Ana Souza' } },
    { text: 'apagado', createdDate: '2026-03-02T10:00:00Z', isDeleted: true, createdBy: { displayName: 'Ana Souza' } },
    { text: '   ', createdDate: '2026-03-01T10:00:00Z' },
  ],
};

const TITLES = [{ id: 300, fields: { 'System.Title': 'Outra tarefa', 'System.WorkItemType': 'Task', 'System.State': 'New' } }];

/** A CLI `az` de mentira: responde pelo subcomando. `fail` derruba um deles. */
function azCli(fail: { show?: boolean; comments?: boolean; query?: boolean } = {}): TestCliHandler {
  return (cli, args) => {
    expect(cli).toBe('az');
    const command = args.slice(0, 3).join(' ');
    if (command === 'boards work-item show') {
      if (fail.show) throw new Error('VPN desligada');
      return JSON.stringify(WORK_ITEM);
    }
    if (command.startsWith('devops invoke')) {
      if (fail.comments) throw new Error('sem comentários');
      return JSON.stringify(COMMENTS);
    }
    if (command.startsWith('boards query')) {
      if (fail.query) throw new Error('sem consulta');
      return JSON.stringify(TITLES);
    }
    throw new Error(`comando inesperado: ${args.join(' ')}`);
  };
}

function azureCtx(cli: TestCliHandler) {
  const ctx = createTestCtx({ config: TEST_CONFIG, now: NOW, cli });
  insertItem(ctx, { id: 'ado:158', ref: 'BUG#158', project: 'Loja', updatedAt: '2026-03-05T10:00:00Z' });
  insertItem(ctx, { id: 'ado:100', ref: 'US#100', title: 'História', type: 'User Story', sourceState: 'Active' });
  ctx.db.run("INSERT INTO azure_repos (id, org, project, name, remote_key, fetched_at) VALUES ('repo-1', 'https://dev.azure.com/acme', 'Loja Web', 'loja-web', 'azure/acme/loja web/loja-web', ?)", NOW.toISOString());
  ctx.db.run(
    `INSERT INTO merge_requests (id, source, origin, ref, title, url, project, repo, status, source_state, draft, author, roles, reviewers, source_branch,
       target_branch, links, created_at, updated_at, synced_at)
     VALUES ('azure:acme:77', 'azure', 'acme', 'loja-web!77', 'Corrige o login', '', 'Loja Web', 'loja-web', 'merged', 'completed', 0, 'Ana Souza', '[]', '[]', 'fix', 'main',
       '[]', ?, ?, ?)`,
    NOW.toISOString(),
    NOW.toISOString(),
    NOW.toISOString(),
  );
  return ctx;
}

describe('htmlToText', () => {
  it('troca o HTML por texto, mantendo quebras, listas, links e imagens', () => {
    expect(htmlToText('<p>Olá&nbsp;mundo</p><p>fim</p>')).toBe('Olá mundo\nfim');
    expect(htmlToText('<ul><li>um</li><li>dois &amp; três</li></ul>')).toBe('- um\n\n- dois & três');
    expect(htmlToText('<div>veja <a href="https://example.com/x">aqui</a><br>e <img src="a.png" alt="a tela"></div>')).toBe('veja aqui (https://example.com/x)\ne [imagem: a tela]');
    expect(htmlToText('<p>a</p><p></p><p></p><p>b</p>')).toBe('a\n\nb');
  });

  it('deixa o Markdown como está, limpando só as entidades e o <br> solto', () => {
    expect(htmlToText('| a<br>b | c &gt; d |')).toBe('| a b | c > d |');
    expect(htmlToText('  **negrito** e <a href="x">link</a>  ')).toBe('**negrito** e <a href="x">link</a>');
    // Um comentário que a fonte diz ser HTML, mesmo só com tags soltas.
    expect(htmlToText('oi <b>Ana</b>', true)).toBe('oi Ana');
  });
});

describe('detalhes do Azure DevOps', () => {
  it('lê o work item, os comentários e os vínculos', async () => {
    const ctx = azureCtx(azCli());
    const details = (await fetchSourceDetails(ctx, getItem(ctx, 'ado:158')!))!;

    expect(details).toMatchObject({
      title: 'Erro no login',
      state: 'Active',
      type: 'Bug',
      assignedTo: 'Ana Souza',
      url: 'https://dev.azure.com/acme/Loja/_workitems/edit/158',
      changedAt: '2026-03-05T10:00:00Z',
      note: 'Só os 4 comentários mais recentes de 5; o resto está no link.',
    });
    // As seções em texto; a vazia fica de fora.
    expect(details.sections).toEqual([
      { title: 'Descrição', text: 'Ao entrar dá erro\ne trava' },
      { title: 'Passos para reproduzir', text: '1. abrir > entrar' },
    ]);
    // Sem os apagados e os vazios, do mais antigo para o mais novo, cada um no formato dele.
    expect(details.comments).toEqual([
      { author: 'Ana Souza', at: '2026-03-03T10:00:00Z', format: 'markdown', content: '**primeiro**' },
      { author: 'Bruno Lima', at: '2026-03-04T10:00:00Z', format: 'html', content: '<div>Segundo, com <b>negrito</b></div>' },
    ]);
    expect(details.links).toEqual([
      // Um card guardado aqui: o título sai do banco e o vínculo abre no quadro.
      { group: 'item', label: 'Pai', ref: '#100', title: 'User Story: História', state: 'Active', url: 'https://dev.azure.com/acme/_workitems/edit/100', itemId: 'ado:100' },
      // Os que não estão aqui: o título vem de uma consulta só; o que ela não trouxe sai só com o número.
      { group: 'item', label: 'Relacionado', ref: '#300', title: 'Task: Outra tarefa', state: 'New', url: 'https://dev.azure.com/acme/_workitems/edit/300', itemId: null },
      { group: 'item', label: 'Depende de', ref: '#301', title: null, state: null, url: 'https://dev.azure.com/acme/_workitems/edit/301', itemId: null },
      { group: 'code', label: 'Pull request', ref: 'loja-web!77', title: 'Corrige o login', state: 'merged', url: 'https://dev.azure.com/acme/Loja%20Web/_git/loja-web/pullrequest/77', itemId: null },
      { group: 'code', label: 'Commit', ref: 'loja-web@abcdef12', title: null, state: null, url: 'https://dev.azure.com/acme/Loja%20Web/_git/loja-web/commit/abcdef1234567890', itemId: null },
      // Repositório que o quadro não conhece: sem endereço.
      { group: 'code', label: 'Branch', ref: 'branch:feature/login', title: null, state: null, url: null, itemId: null },
      { group: 'code', label: 'Build', ref: null, title: null, state: null, url: null, itemId: null },
      { group: 'file', label: 'Anexo', ref: null, title: 'tela.png', state: null, url: 'https://dev.azure.com/acme/_apis/wit/attachments/abc', itemId: null },
      { group: 'web', label: 'Link', ref: null, title: 'Documento', state: null, url: 'https://example.com/doc', itemId: null },
    ]);

    // Três chamadas, todas de leitura: o work item, os comentários (no projeto do card) e os títulos que faltavam.
    const commands = ctx.calls.map((c) => c.args.slice(0, 3).join(' ')).sort();
    expect(commands).toEqual(['boards query --org', 'boards work-item show', 'devops invoke --org']);
    const invoke = ctx.calls.find((c) => c.args[0] === 'devops')!.args;
    expect(invoke.slice(invoke.indexOf('--route-parameters'))).toEqual(['--route-parameters', 'project=Loja', 'workItemId=158']);
    expect(invoke).toEqual(expect.arrayContaining(['--http-method', 'GET', '--area', 'wit', '--resource', 'comments']));
    const wiql = ctx.calls.find((c) => c.args[1] === 'query')!.args;
    expect(wiql[wiql.indexOf('--wiql') + 1]).toContain('[System.Id] IN (300, 301)');
  });

  it('para os agentes, os comentários vão em texto simples', async () => {
    const ctx = azureCtx(azCli());
    const details = detailsForAgents((await fetchSourceDetails(ctx, getItem(ctx, 'ado:158')!))!);
    expect(details.comments).toEqual([
      { author: 'Ana Souza', at: '2026-03-03T10:00:00Z', text: '**primeiro**' },
      { author: 'Bruno Lima', at: '2026-03-04T10:00:00Z', text: 'Segundo, com negrito' },
    ]);
    expect(details.sections).toHaveLength(2);
    expect(details.links).toHaveLength(9);
  });

  it('os títulos dos vínculos são um agrado: sem a consulta, os vínculos saem com os números', async () => {
    const ctx = azureCtx(azCli({ query: true }));
    const details = (await fetchSourceDetails(ctx, getItem(ctx, 'ado:158')!))!;
    expect(details.links.filter((l) => l.group === 'item').map((l) => [l.ref, l.title])).toEqual([
      ['#100', 'User Story: História'],
      ['#300', null],
      ['#301', null],
    ]);
  });

  it('falha se o work item ou os comentários não vêm, ou se a resposta não é a esperada', async () => {
    const item = (ctx: ReturnType<typeof azureCtx>) => getItem(ctx, 'ado:158')!;
    const down = azureCtx(azCli({ show: true }));
    await expect(fetchSourceDetails(down, item(down))).rejects.toThrow('VPN desligada');
    const noComments = azureCtx(azCli({ comments: true }));
    await expect(fetchSourceDetails(noComments, item(noComments))).rejects.toThrow('sem comentários');
    const odd = azureCtx(() => '[]');
    await expect(fetchSourceDetails(odd, item(odd))).rejects.toThrow('resposta inesperada da fonte');
    const notJson = azureCtx(() => 'ERRO');
    await expect(fetchSourceDetails(notJson, item(notJson))).rejects.toThrow('JSON');

    const noAzure = createTestCtx({ cli: azCli() });
    insertItem(noAzure, { id: 'ado:158' });
    await expect(fetchSourceDetails(noAzure, getItem(noAzure, 'ado:158')!)).rejects.toThrow('Azure DevOps não configurado');
  });

  it('pelo endereço (card fora do quadro), o projeto dos comentários sai do próprio work item', async () => {
    const ctx = azureCtx(azCli());
    const url = 'https://dev.azure.com/acme/Loja/_workitems/edit/999';
    const details = (await fetchDetailsByUrl(ctx, url))!;
    expect(details).toMatchObject({ title: 'Erro no login', url });
    expect(ctx.calls.find((c) => c.args[1] === 'work-item')!.args).toEqual(expect.arrayContaining(['--id', '999']));
    expect(ctx.calls.find((c) => c.args[0] === 'devops')!.args).toEqual(expect.arrayContaining(['project=Loja', 'workItemId=999']));
    expect(await fetchDetailsByUrl(ctx, 'https://example.com/qualquer')).toBeNull();
  });
});

describe('detalhes do GitLab', () => {
  const ISSUE = {
    title: 'Tela de busca',
    state: 'opened',
    labels: ['bug', 'Development::Em revisão'],
    description: '  ## Busca\n- [ ] filtro  ',
    web_url: 'https://gitlab.example.com/grupo/app/-/issues/7',
    updated_at: '2026-03-06T10:00:00.000Z',
    issue_type: 'incident',
    assignees: [{ name: 'Ana Souza' }, { name: 'Bruno Lima' }],
  };
  const NOTES = [
    { body: 'Posso pegar', system: false, created_at: '2026-03-02T10:00:00.000Z', author: { name: 'Bruno Lima' } },
    { body: 'changed the description', system: true, created_at: '2026-03-03T10:00:00.000Z', author: { name: 'Ana Souza' } },
    { body: '  ', system: false, created_at: '2026-03-04T10:00:00.000Z', author: { name: 'Ana Souza' } },
  ];
  const LINKS = [
    { id: 900, title: 'API da busca', state: 'opened', web_url: 'https://gitlab.example.com/grupo/sub/api/-/issues/948', link_type: 'is_blocked_by', references: { full: 'grupo/sub/api#948' } },
    { id: 901, title: 'Outra', state: 'closed', web_url: 'https://gitlab.example.com/grupo/app/-/issues/3', link_type: 'novo_tipo' },
  ];
  const MRS = [{ id: 55, title: 'Busca: filtro', state: 'merged', web_url: 'https://gitlab.example.com/grupo/app/-/merge_requests/12', references: { full: 'grupo/app!12' } }];

  const glabCli =
    (issue: unknown = ISSUE, fail: { links?: boolean; notes?: boolean } = {}): TestCliHandler =>
    (cli, args) => {
      expect(cli).toBe('glab');
      expect(args.slice(0, 3)).toEqual(['api', '--hostname', 'gitlab.example.com']);
      const endpoint = args[3]!;
      expect(endpoint.startsWith('projects/grupo%2Fapp/issues/7')).toBe(true);
      if (endpoint.endsWith('/notes?sort=asc&per_page=100')) {
        if (fail.notes) throw new Error('sem notas');
        return JSON.stringify(NOTES);
      }
      if (endpoint.endsWith('/links')) {
        if (fail.links) throw new Error('404');
        return JSON.stringify(LINKS);
      }
      if (endpoint.endsWith('/related_merge_requests?per_page=50')) {
        if (fail.links) return '{"message":"404"}';
        return JSON.stringify(MRS);
      }
      return JSON.stringify(issue);
    };

  const gitlabCtx = (cli: TestCliHandler, config: unknown = TEST_CONFIG) => {
    const ctx = createTestCtx({ config, now: NOW, cli });
    insertItem(ctx, { id: 'gitlab:gitlab.example.com:70', ref: 'app#7', project: 'grupo/app', updatedAt: '2026-03-06T10:00:00.000Z' });
    insertItem(ctx, { id: 'gitlab:gitlab.example.com:900', ref: 'api#948', project: 'grupo/sub/api' });
    return ctx;
  };

  it('lê a issue, as notas, os vínculos e os MRs relacionados', async () => {
    const ctx = gitlabCtx(glabCli());
    const details = (await fetchSourceDetails(ctx, getItem(ctx, 'gitlab:gitlab.example.com:70')!))!;
    expect(details).toEqual({
      title: 'Tela de busca',
      // A scoped label de status do host (board.json `statusLabelPrefix`).
      state: 'Development::Em revisão',
      type: 'incident',
      assignedTo: 'Ana Souza, Bruno Lima',
      url: 'https://gitlab.example.com/grupo/app/-/issues/7',
      changedAt: '2026-03-06T10:00:00.000Z',
      sections: [{ title: 'Descrição', text: '## Busca\n- [ ] filtro' }],
      // Sem as notas de sistema e as vazias.
      comments: [{ author: 'Bruno Lima', at: '2026-03-02T10:00:00.000Z', format: 'markdown', content: 'Posso pegar' }],
      links: [
        { group: 'item', label: 'Bloqueado por', ref: 'api#948', title: 'API da busca', state: 'opened', url: 'https://gitlab.example.com/grupo/sub/api/-/issues/948', itemId: 'gitlab:gitlab.example.com:900' },
        { group: 'item', label: 'Relacionado', ref: null, title: 'Outra', state: 'closed', url: 'https://gitlab.example.com/grupo/app/-/issues/3', itemId: null },
        { group: 'code', label: 'Merge request', ref: 'app!12', title: 'Busca: filtro', state: 'merged', url: 'https://gitlab.example.com/grupo/app/-/merge_requests/12', itemId: null },
      ],
    });
    expect(ctx.calls).toHaveLength(4);
  });

  it('o estado: fechada é "closed"; sem a label de status (ou sem o prefixo no board.json), o estado da issue', async () => {
    const item = (ctx: ReturnType<typeof gitlabCtx>) => getItem(ctx, 'gitlab:gitlab.example.com:70')!;
    const closed = gitlabCtx(glabCli({ ...ISSUE, state: 'closed' }));
    expect((await fetchSourceDetails(closed, item(closed)))!.state).toBe('closed');
    const unlabeled = gitlabCtx(glabCli({ ...ISSUE, labels: ['bug'], description: null, assignees: [], issue_type: undefined }));
    expect(await fetchSourceDetails(unlabeled, item(unlabeled))).toMatchObject({ state: 'opened', type: 'issue', assignedTo: null, sections: [] });
    const noPrefix = gitlabCtx(glabCli(), { gitlab: [{ host: 'gitlab.example.com', me: TEST_CONFIG.gitlab[0]!.me }] });
    expect((await fetchSourceDetails(noPrefix, item(noPrefix)))!.state).toBe('opened');
  });

  it('os vínculos são um agrado (um GitLab antigo não tem as rotas); a issue e as notas, não', async () => {
    const ctx = gitlabCtx(glabCli(ISSUE, { links: true }));
    const details = (await fetchSourceDetails(ctx, getItem(ctx, 'gitlab:gitlab.example.com:70')!))!;
    expect(details.links).toEqual([]);
    expect(details.comments).toHaveLength(1);

    const noNotes = gitlabCtx(glabCli(ISSUE, { notes: true }));
    await expect(fetchSourceDetails(noNotes, getItem(noNotes, 'gitlab:gitlab.example.com:70')!)).rejects.toThrow('sem notas');
    const odd = gitlabCtx(glabCli({ message: '404 Not found' }));
    await expect(fetchSourceDetails(odd, getItem(odd, 'gitlab:gitlab.example.com:70')!)).rejects.toThrow('resposta inesperada da fonte');
  });

  it('pelo endereço, e só nos hosts do board.json (a CLI recusa os outros)', async () => {
    const ctx = gitlabCtx(glabCli());
    expect(await fetchDetailsByUrl(ctx, 'https://GitLab.example.com/grupo/app/-/work_items/7')).toMatchObject({ title: 'Tela de busca' });
    await expect(fetchDetailsByUrl(ctx, 'https://outro.example.com/grupo/app/-/issues/7')).rejects.toThrow('Comando bloqueado');
    expect(ctx.calls).toHaveLength(4);
  });
});

describe('cache dos detalhes', () => {
  const setup = () => {
    const state = { fail: false, changedAt: '2026-03-05T10:00:00Z' };
    const base = azCli();
    const ctx = azureCtx((cli, args) => {
      if (state.fail) throw new Error('VPN desligada');
      if (args[1] === 'work-item') return JSON.stringify({ ...WORK_ITEM, fields: { ...WORK_ITEM.fields, 'System.ChangedDate': state.changedAt } });
      return base(cli, args);
    });
    return { ctx, state, item: () => getItem(ctx, 'ado:158')! };
  };

  it('lê da fonte uma vez e depois devolve a cópia, até o card mudar lá', async () => {
    const { ctx, item } = setup();
    expect(getCachedDetails(ctx, item())).toBeNull();
    const first = (await getSourceDetails(ctx, item()))!;
    expect(first).toMatchObject({ cached: false, fetchedAt: NOW.toISOString(), details: { title: 'Erro no login' } });
    expect(first).not.toHaveProperty('error');
    const calls = ctx.calls.length;
    expect(calls).toBe(3);

    ctx.advance(60_000);
    const second = (await getSourceDetails(ctx, item()))!;
    expect(second).toMatchObject({ cached: true, fetchedAt: NOW.toISOString() });
    expect(second.details).toEqual(first.details);
    expect(ctx.calls.length).toBe(calls);

    // O sync viu o card mudar na fonte: a cópia não vale mais.
    ctx.db.run("UPDATE items SET updated_at = '2026-03-10T00:00:00Z' WHERE id = 'ado:158'");
    const third = (await getSourceDetails(ctx, item()))!;
    expect(third).toMatchObject({ cached: false, fetchedAt: new Date(NOW.getTime() + 60_000).toISOString() });
    expect(ctx.calls.length).toBe(calls * 2);

    // `refresh` lê de novo mesmo com a cópia valendo.
    await getSourceDetails(ctx, item());
    expect(ctx.calls.length).toBe(calls * 2);
    expect((await getSourceDetails(ctx, item(), { refresh: true }))!.cached).toBe(false);
    expect(ctx.calls.length).toBe(calls * 3);
  });

  it('guarda a data da própria fonte: uma cópia lida depois do último sync continua valendo depois do próximo', async () => {
    const { ctx, state, item } = setup();
    // A fonte já está em 07/03, mas o sync ainda só viu 05/03.
    state.changedAt = '2026-03-07T10:00:00Z';
    await getSourceDetails(ctx, item());
    expect(ctx.db.get('SELECT fetched_for FROM item_source_cache WHERE item_id = ?', 'ado:158')).toEqual({ fetched_for: '2026-03-07T10:00:00Z' });
    const calls = ctx.calls.length;
    // O sync seguinte traz 07/03: a cópia ainda vale.
    ctx.db.run("UPDATE items SET updated_at = '2026-03-07T10:00:00Z' WHERE id = 'ado:158'");
    expect((await getSourceDetails(ctx, item()))!.cached).toBe(true);
    expect(ctx.calls.length).toBe(calls);
  });

  it('duas leituras ao mesmo tempo do mesmo card dividem uma só', async () => {
    const { ctx, item } = setup();
    const [a, b] = await Promise.all([getSourceDetails(ctx, item()), getSourceDetails(ctx, item())]);
    expect(a).toBe(b);
    expect(ctx.calls.length).toBe(3);
  });

  it('com a fonte fora, vai a última cópia com o erro; sem cópia, falha', async () => {
    const { ctx, state, item } = setup();
    state.fail = true;
    await expect(getSourceDetails(ctx, item())).rejects.toThrow('VPN desligada');

    state.fail = false;
    await getSourceDetails(ctx, item());
    state.fail = true;
    ctx.advance(60_000);
    const kept = (await getSourceDetails(ctx, item(), { refresh: true }))!;
    expect(kept).toMatchObject({ cached: true, fetchedAt: NOW.toISOString(), error: 'VPN desligada', details: { title: 'Erro no login' } });
  });

  it('card local não tem o que ler', async () => {
    const { ctx } = setup();
    insertItem(ctx, { id: 'local:abc123' });
    expect(await getSourceDetails(ctx, getItem(ctx, 'local:abc123')!)).toBeNull();
    expect(ctx.calls).toEqual([]);
  });

  it('GET /items/:id/source: comentários e vínculos, ou o motivo de não haver', async () => {
    const { ctx, state } = setup();
    insertItem(ctx, { id: 'local:abc123' });
    insertItem(ctx, { id: 'ado:200' });
    const rejected = async (p: Promise<unknown>): Promise<BoardError> => p.then(() => Promise.reject(new Error('não lançou')), (err: unknown) => err as BoardError);

    const first = await itemSourceResponse(ctx, 'ado:158');
    expect(first).toMatchObject({ available: true, cached: false, fetchedAt: NOW.toISOString(), note: 'Só os 4 comentários mais recentes de 5; o resto está no link.' });
    expect(first).not.toHaveProperty('error');
    if (!first.available) throw new Error('era para estar disponível');
    expect(first.comments).toHaveLength(2);
    expect(first.links).toHaveLength(9);
    // A resposta do modal não repete o título nem a descrição: só os comentários e os vínculos.
    expect(Object.keys(first).sort()).toEqual(['available', 'cached', 'comments', 'fetchedAt', 'links', 'note']);

    expect(await itemSourceResponse(ctx, 'local:abc123')).toEqual({ available: false, reason: 'Card local: não tem comentários nem vínculos numa fonte.' });

    state.fail = true;
    expect(await itemSourceResponse(ctx, 'ado:158', { refresh: true })).toMatchObject({ available: true, cached: true, error: 'VPN desligada' });
    const down = await rejected(itemSourceResponse(ctx, 'ado:200'));
    expect(down).toBeInstanceOf(BoardError);
    expect(down).toMatchObject({ status: 502, message: 'não foi possível ler da fonte agora: VPN desligada' });
    expect(down.extra).toBeUndefined();
    expect(await rejected(itemSourceResponse(ctx, 'ado:404'))).toMatchObject({ status: 404, message: 'card não encontrado: ado:404' });
  });

  it('o refresh da query: 1, true ou sim', () => {
    expect(['1', 'true', 'TRUE', 'sim'].map(wantsRefresh)).toEqual([true, true, true, true]);
    expect(['0', '', 'não', null, undefined].map(wantsRefresh)).toEqual([false, false, false, false, false]);
  });
});
