// Fork (Board): os cards do Azure DevOps, com o `az` de mentira. Tudo aqui é inventado: a organização "acme", o
// projeto "Loja", Ana Souza (eu) e Bruno Lima.
import { describe, expect, it } from 'vitest';
import type { NormalizedItem } from '../../../shared/board';
import { CliError } from '../cli';
import { defaultStatusEntries, createStatusMapper } from '../status';
import { createTestCtx } from '../test-ctx';
import { azureOrgName, fetchAzure, typePrefix } from './azure';
import { refreshAzureLinks, refreshAzureRepos, repoIdFromArtifact } from './azure-links';

const ORG = 'https://dev.azure.com/acme';
const ME = 'ana.souza@acme.example';
const ANA = { displayName: 'Ana Souza', uniqueName: ME };
const BRUNO = { displayName: 'Bruno Lima', uniqueName: 'bruno.lima@acme.example' };

const CONFIG = {
  azure: {
    org: ORG,
    me: { name: 'Ana Souza', user: 'ana.souza', email: ME },
    identityFields: [
      { field: 'System.AssignedTo', role: 'assignee' },
      { field: 'Custom.Frontend', role: 'frontend', label: 'Front-end' },
      { field: 'Custom.QualityOwner', role: 'qa' },
    ],
  },
};

function workItem(id: number, type: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    rev: 3,
    fields: {
      'System.Id': id,
      'System.Title': `Item ${id}`,
      'System.State': 'Active',
      'System.WorkItemType': type,
      'System.TeamProject': 'Loja',
      'System.IterationPath': 'Loja\\Sprint 12',
      'System.ChangedDate': '2026-11-30T10:00:00Z',
      'System.CreatedDate': '2026-11-20T09:00:00Z',
      'System.CreatedBy': BRUNO,
      ...fields,
    },
  };
}

// O que cada consulta devolve: a principal (os meus), os pais (por id) e os filhos das histórias.
const MINE = [
  // Tarefa minha debaixo de uma história do Bruno.
  workItem(101, 'Task', { 'System.AssignedTo': ANA, 'System.Parent': 100, 'System.Tags': 'carrinho; urgente', 'Microsoft.VSTS.Common.Priority': 2 }),
  // Só criei: não puxa a história para o quadro.
  workItem(102, 'Bug', { 'System.CreatedBy': ANA, 'System.AssignedTo': BRUNO, 'System.Parent': 200, 'System.State': 'Resolved' }),
  // Meu nome num campo próprio do time, debaixo de uma Feature (não é história).
  workItem(103, 'Task', { 'Custom.Frontend': ANA, 'System.Parent': 300 }),
  // História minha, em dois campos.
  workItem(105, 'User Story', { 'System.AssignedTo': ANA, 'Custom.Frontend': ANA, 'System.IterationPath': 'Loja', 'System.State': 'Em homologação' }),
];
const PARENTS: Record<number, Record<string, unknown>> = {
  100: workItem(100, 'User Story', { 'System.AssignedTo': BRUNO }),
  200: workItem(200, 'User Story', { 'System.AssignedTo': BRUNO }),
  300: workItem(300, 'Feature', {}),
};
const CHILDREN = [
  workItem(101, 'Task', { 'System.AssignedTo': ANA, 'System.Parent': 100 }),
  workItem(104, 'Task', { 'System.AssignedTo': BRUNO, 'System.Parent': 100, 'System.State': 'Closed' }),
  workItem(106, 'Change Request', { 'Custom.QualityOwner': ANA, 'System.Parent': 105 }),
];

const wiqlOf = (args: string[]): string => args[args.indexOf('--wiql') + 1] ?? '';
const whereOf = (wiql: string): string => wiql.slice(wiql.indexOf(' WHERE ') + 7, wiql.indexOf(' ORDER BY '));
const idsIn = (where: string): number[] => (where.match(/IN \(([^)]*)\)/)?.[1] ?? '').split(',').map((s) => Number(s.trim()));

function azureCtx(over: { mine?: unknown[]; recent?: unknown[]; config?: unknown } = {}) {
  const wiqls: string[] = [];
  const ctx = createTestCtx({
    config: over.config ?? CONFIG,
    cli: (cli, args) => {
      if (cli !== 'az' || args[0] !== 'boards' || args[1] !== 'query') throw new Error(`comando inesperado: ${cli} ${args.join(' ')}`);
      const wiql = wiqlOf(args);
      wiqls.push(wiql);
      const where = whereOf(wiql);
      if (where.startsWith('[System.Id] IN')) return JSON.stringify(idsIn(where).flatMap((id) => PARENTS[id] ?? []));
      if (where.startsWith('[System.Parent] IN')) {
        const ids = idsIn(where);
        return JSON.stringify(CHILDREN.filter((c) => ids.includes((c.fields as Record<string, unknown>)['System.Parent'] as number)));
      }
      if (where.includes('NOT IN')) return JSON.stringify(over.mine ?? MINE);
      return JSON.stringify(over.recent ?? []);
    },
  });
  return { ctx, wiqls };
}

const mapStatus = createStatusMapper(defaultStatusEntries());
const byId = (items: NormalizedItem[]) => new Map(items.map((i) => [i.id, i]));

describe('fetchAzure', () => {
  it('a consulta dos meus usa os campos de identidade do board.json e o CreatedBy', async () => {
    const { ctx, wiqls } = azureCtx();
    await fetchAzure(ctx, ctx.config().azure!, 14, mapStatus);

    const main = wiqls[0]!;
    expect(main).not.toContain('\n');
    // Os campos próprios entram no SELECT, para os papéis.
    for (const field of ['System.Title', 'System.Parent', 'System.Description', 'Custom.Frontend', 'Custom.QualityOwner']) expect(main).toContain(`[${field}]`);
    expect(whereOf(main)).toBe(
      `([System.AssignedTo] = '${ME}' OR [Custom.Frontend] = '${ME}' OR [Custom.QualityOwner] = '${ME}' OR [System.CreatedBy] = '${ME}') AND [System.State] <> 'Removed'` +
        ` AND ([System.State] NOT IN ('Closed', 'Done', 'Canceled', 'Cancelled') OR [System.ChangedDate] >= @Today - 14)`,
    );
    expect(main.endsWith('ORDER BY [System.ChangedDate] DESC')).toBe(true);
    // Só leitura, na organização do board.json.
    expect(ctx.calls.every((c) => c.cli === 'az' && c.args.slice(0, 8).join(' ') === `boards query --org ${ORG} --detect false --output json`)).toBe(true);
  });

  it('sem identityFields no board.json, só o AssignedTo e o CreatedBy', async () => {
    const { ctx, wiqls } = azureCtx({ config: { azure: { org: ORG, me: CONFIG.azure.me } }, mine: [] });
    const result = await fetchAzure(ctx, ctx.config().azure!, 7, mapStatus);
    expect(whereOf(wiqls[0]!)).toContain(`([System.AssignedTo] = '${ME}' OR [System.CreatedBy] = '${ME}') AND`);
    expect(wiqls[0]).not.toContain('Custom.');
    expect(wiqls[0]).toContain('@Today - 7');
    expect(result).toEqual({ source: 'azure', origin: 'acme', items: [] });
    // Sem cards, não há pais nem filhos para buscar.
    expect(wiqls).toHaveLength(1);
  });

  it('a aspa do e-mail é dobrada na WIQL', async () => {
    const config = { azure: { org: ORG, me: { name: "Ana D'Avila", user: 'ana', email: "ana.d'avila@acme.example" } } };
    const { ctx, wiqls } = azureCtx({ config, mine: [] });
    await fetchAzure(ctx, ctx.config().azure!, 14, mapStatus);
    expect(wiqls[0]).toContain("[System.AssignedTo] = 'ana.d''avila@acme.example'");
  });

  it('os papéis saem dos campos de identidade; pais e filhos dos outros vêm só como contexto', async () => {
    const { ctx, wiqls } = azureCtx();
    const result = await fetchAzure(ctx, ctx.config().azure!, 14, mapStatus);
    const items = byId(result.items);

    expect(result.source).toBe('azure');
    expect(result.origin).toBe('acme');
    expect(result.note).toBeUndefined();
    expect([...items.keys()].sort()).toEqual(['ado:100', 'ado:101', 'ado:102', 'ado:103', 'ado:104', 'ado:105', 'ado:106', 'ado:200', 'ado:300']);

    // Os pais que a consulta principal não trouxe são buscados por id; os filhos, pelas histórias.
    expect(idsIn(whereOf(wiqls[1]!)).sort()).toEqual([100, 200, 300]);
    expect(whereOf(wiqls[2]!)).toMatch(/^\[System\.Parent\] IN \(.*\) AND \[System\.State\] <> 'Removed'$/);
    expect(idsIn(whereOf(wiqls[2]!)).sort()).toEqual([100, 105, 200]);

    // Meus.
    expect(items.get('ado:101')).toMatchObject({ roles: ['assignee'], context: false, parentId: 'ado:100' });
    expect(items.get('ado:102')).toMatchObject({ roles: ['author'], context: false, parentId: 'ado:200' });
    expect(items.get('ado:103')).toMatchObject({ roles: ['frontend'], context: false, parentId: 'ado:300' });
    expect(items.get('ado:105')).toMatchObject({ roles: ['assignee', 'frontend'], context: false, parentId: null });

    // A história de uma tarefa minha vai ao quadro com o papel "child".
    expect(items.get('ado:100')).toMatchObject({ roles: ['child'], context: false });
    // Só ter criado o filho não puxa a história; um pai que não é história também não.
    expect(items.get('ado:200')).toMatchObject({ roles: [], context: true });
    expect(items.get('ado:300')).toMatchObject({ roles: [], context: true });
    // Filhos das histórias que a consulta principal não trouxe: contexto (mesmo com um papel meu).
    expect(items.get('ado:104')).toMatchObject({ roles: [], context: true, parentId: 'ado:100' });
    expect(items.get('ado:106')).toMatchObject({ roles: ['qa'], context: true, parentId: 'ado:105' });
  });

  it('normaliza os campos do work item', async () => {
    const { ctx } = azureCtx();
    const items = byId((await fetchAzure(ctx, ctx.config().azure!, 14, mapStatus)).items);

    const task = items.get('ado:101')!;
    expect(task).toMatchObject({
      source: 'azure',
      origin: 'acme',
      ref: 'TASK#101',
      title: 'Item 101',
      url: `${ORG}/Loja/_workitems/edit/101`,
      project: 'Loja',
      projectShort: 'Loja',
      type: 'Task',
      sourceState: 'Active',
      sourceStatus: 'doing',
      sourceStatusMapped: true,
      priority: 2,
      tags: ['carrinho', 'urgente'],
      iteration: 'Sprint 12',
      checklist: null,
      repoFolder: null,
      repoFolderSource: null,
      createdAt: '2026-11-20T09:00:00Z',
      updatedAt: '2026-11-30T10:00:00Z',
    });
    // O payload cru fica guardado inteiro.
    expect((task.raw as { rev: number; fields: Record<string, unknown> }).rev).toBe(3);
    expect((task.raw as { fields: Record<string, unknown> }).fields['System.AssignedTo']).toEqual(ANA);

    expect(items.get('ado:102')).toMatchObject({ ref: 'BUG#102', sourceState: 'Resolved', sourceStatus: 'review', priority: null, tags: [] });
    // Estado fora do mapa: cai em "todo", marcado como não mapeado. Só a raiz do projeto na iteração = sem sprint.
    expect(items.get('ado:105')).toMatchObject({ ref: 'US#105', sourceState: 'Em homologação', sourceStatus: 'todo', sourceStatusMapped: false, iteration: null });
    expect(items.get('ado:106')!.ref).toBe('CR#106');
    expect(items.get('ado:300')!.ref).toBe('FEAT#300');
  });

  it('o prefixo da ref segue o azure.typePrefixes do board.json', async () => {
    const config = { azure: { ...CONFIG.azure, typePrefixes: { 'Change Request': 'CHG', Task: 'TAREFA' } } };
    const { ctx } = azureCtx({ config });
    const items = byId((await fetchAzure(ctx, ctx.config().azure!, 14, mapStatus)).items);
    expect(items.get('ado:101')!.ref).toBe('TAREFA#101');
    expect(items.get('ado:106')!.ref).toBe('CHG#106');
    // O que não está no board.json segue a tabela que vem com o quadro.
    expect(items.get('ado:102')!.ref).toBe('BUG#102');
    expect(items.get('ado:105')!.ref).toBe('US#105');
  });

  it('acima de maxItems, fica só com o que mudou nos últimos recentDays dias, com a nota', async () => {
    const config = { azure: { ...CONFIG.azure, maxItems: 3, recentDays: 10 } };
    const recent = [workItem(105, 'User Story', { 'System.AssignedTo': ANA })];
    const { ctx, wiqls } = azureCtx({ config, recent });
    const result = await fetchAzure(ctx, ctx.config().azure!, 14, mapStatus);

    expect(whereOf(wiqls[1]!)).toMatch(/AND \[System\.State\] <> 'Removed' AND \[System\.ChangedDate\] >= @Today - 10$/);
    expect(result.note).toBe('mais de 3 cards: limitado aos alterados nos últimos 10 dias');
    expect(result.items.filter((i) => !i.context).map((i) => i.id)).toEqual(['ado:105']);
  });

  it('um item fora do formato derruba a consulta (não vira card sumido)', async () => {
    const broken = [workItem(101, 'Task', { 'System.AssignedTo': ANA }), { id: 107, fields: { 'System.Title': 'Sem estado' } }];
    const { ctx } = azureCtx({ mine: broken });
    await expect(fetchAzure(ctx, ctx.config().azure!, 14, mapStatus)).rejects.toThrow(CliError);
    await expect(fetchAzure(ctx, ctx.config().azure!, 14, mapStatus)).rejects.toThrow(/work item 107 sem System\.State/);

    const notList = createTestCtx({ config: CONFIG, cli: () => '{"message": "erro"}' });
    await expect(fetchAzure(notList, notList.config().azure!, 14, mapStatus)).rejects.toThrow(/não devolveu uma lista/);
  });
});

describe('typePrefix e azureOrgName', () => {
  it('prefixo da referência por tipo', () => {
    expect(typePrefix('User Story')).toBe('US');
    expect(typePrefix(' product backlog item ')).toBe('PBI');
    expect(typePrefix('Change Request')).toBe('CR');
    expect(typePrefix('Spike')).toBe('SPIKE');
    expect(typePrefix('')).toBe('WI');
  });

  it('o prefixo do board.json vale antes da tabela do quadro; sem ele, o tipo de um time cai na regra geral', () => {
    const custom = { 'change request': 'CHG', 'user story': 'HIST' };
    expect(typePrefix('Change Request', custom)).toBe('CHG');
    expect(typePrefix(' USER story ', custom)).toBe('HIST');
    expect(typePrefix('Bug', custom)).toBe('BUG');
    // Nada de tipo de uma empresa só na tabela do quadro: uma palavra vira ela mesma, várias viram as iniciais.
    expect(typePrefix('Question')).toBe('QUESTION');
    expect(typePrefix('SOS Incident')).toBe('SI');
    expect(typePrefix('SOS Incident', { 'sos incident': 'SOS' })).toBe('SOS');
    // Um nome de propriedade de objeto não é um tipo configurado.
    expect(typePrefix('constructor')).toBe('CONSTRUCTOR');
    expect(typePrefix('toString', {})).toBe('TOSTRING');
  });

  it('o nome da organização é o primeiro pedaço do endereço', () => {
    expect(azureOrgName('https://dev.azure.com/acme')).toBe('acme');
    expect(azureOrgName('https://dev.azure.com/acme/')).toBe('acme');
    expect(azureOrgName('acme')).toBe('acme');
  });
});

describe('links e repositórios do Azure', () => {
  it('repoIdFromArtifact tira o id do repositório do link', () => {
    expect(repoIdFromArtifact('vstfs:///Git/Commit/PROJ-1%2FREPO-A%2Fabc123')).toBe('repo-a');
    expect(repoIdFromArtifact('vstfs:///Git/PullRequestId/PROJ-1%2fREPO-B%2f42')).toBe('repo-b');
    expect(repoIdFromArtifact('vstfs:///Git/Ref/PROJ-1%2FREPO-A%2FGBmain')).toBe('repo-a');
    expect(repoIdFromArtifact('vstfs:///Build/Build/77')).toBeNull();
    expect(repoIdFromArtifact('https://dev.azure.com/acme/_apis/wit/workItems/5')).toBeNull();
  });

  it('refreshAzureRepos guarda o remoto normalizado de cada repositório', async () => {
    const ctx = createTestCtx({
      config: CONFIG,
      now: new Date('2026-12-01T12:00:00.000Z'),
      cli: (_cli, args) => {
        expect(args.slice(0, 2)).toEqual(['repos', 'list']);
        expect(args[args.indexOf('--project') + 1]).toBe('Loja');
        return JSON.stringify([
          { id: 'REPO-A', name: 'loja-web', remoteUrl: 'https://acme@dev.azure.com/acme/Loja/_git/loja-web', project: { name: 'Loja' } },
          { id: 'REPO-B', name: 'loja-api', remoteUrl: 'https://acme@dev.azure.com/acme/Loja/_git/loja-api', project: { name: 'Loja' } },
          { id: 'REPO-C', name: 'sem-remoto', remoteUrl: '', project: { name: 'Loja' } },
        ]);
      },
    });
    expect(await refreshAzureRepos(ctx, ctx.config().azure!, ['Loja'])).toBe(2);
    expect(ctx.db.all('SELECT id, org, project, name, remote_key, fetched_at FROM azure_repos ORDER BY id')).toEqual([
      { id: 'repo-a', org: ORG, project: 'Loja', name: 'loja-web', remote_key: 'azure/acme/loja/loja-web', fetched_at: '2026-12-01T12:00:00.000Z' },
      { id: 'repo-b', org: ORG, project: 'Loja', name: 'loja-api', remote_key: 'azure/acme/loja/loja-api', fetched_at: '2026-12-01T12:00:00.000Z' },
    ]);
    // De novo: atualiza, não duplica.
    expect(await refreshAzureRepos(ctx, ctx.config().azure!, ['Loja'])).toBe(2);
    expect(ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM azure_repos')!.n).toBe(2);
  });

  it('refreshAzureLinks lê os links só dos cards do quadro que mudaram; o que falha fica para a próxima', async () => {
    const shown: string[] = [];
    const ctx = createTestCtx({
      config: CONFIG,
      cli: (_cli, args) => {
        expect(args.slice(0, 3)).toEqual(['boards', 'work-item', 'show']);
        const id = args[args.indexOf('--id') + 1]!;
        shown.push(id);
        if (id === '2') throw new Error('az saiu com código 1');
        return JSON.stringify({
          id: Number(id),
          relations: [
            { rel: 'ArtifactLink', url: 'vstfs:///Git/Commit/PROJ-1%2FREPO-A%2Fabc123' },
            { rel: 'ArtifactLink', url: 'vstfs:///Git/PullRequestId/PROJ-1%2FREPO-A%2F9' },
            { rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'https://dev.azure.com/acme/_apis/wit/workItems/100' },
          ],
        });
      },
    });
    const insert = (id: string, over: { context?: number; missing?: string | null; checkedFor?: string | null; source?: string } = {}) =>
      ctx.db.run(
        `INSERT INTO items (id, source, origin, ref, title, url, project, project_short, roles, type, source_state, source_status, source_status_mapped, tags,
           created_at, updated_at, first_seen_at, synced_at, missing_since, links_checked_for, context)
         VALUES (?, ?, 'acme', ?, 'x', 'u', 'Loja', 'Loja', '[]', 'Task', 'Active', 'doing', 1, '[]', 'c', '2026-11-30T10:00:00Z', 'f', 's', ?, ?, ?)`,
        id,
        over.source ?? 'azure',
        id,
        over.missing ?? null,
        over.checkedFor ?? null,
        over.context ?? 0,
      );
    insert('ado:1');
    insert('ado:2');
    insert('ado:3', { checkedFor: '2026-11-30T10:00:00Z' }); // já lido para esta versão
    insert('ado:4', { context: 1 });
    insert('ado:5', { missing: '2026-11-29T00:00:00Z' });
    insert('ado:6', { checkedFor: '2026-11-01T00:00:00Z' }); // mudou desde a última leitura
    insert('gitlab:gitlab.example.com:7', { source: 'gitlab' });

    expect(await refreshAzureLinks(ctx, ctx.config().azure!)).toEqual({ checked: 2, failed: 1 });
    expect(shown.sort()).toEqual(['1', '2', '6']);
    const rows = new Map(ctx.db.all<{ id: string; linked_repo_ids: string | null; links_checked_for: string | null }>('SELECT id, linked_repo_ids, links_checked_for FROM items').map((r) => [r.id, r]));
    expect(rows.get('ado:1')).toMatchObject({ linked_repo_ids: '["repo-a"]', links_checked_for: '2026-11-30T10:00:00Z' });
    expect(rows.get('ado:6')).toMatchObject({ linked_repo_ids: '["repo-a"]', links_checked_for: '2026-11-30T10:00:00Z' });
    expect(rows.get('ado:2')).toMatchObject({ linked_repo_ids: null, links_checked_for: null });
    expect(rows.get('ado:4')).toMatchObject({ linked_repo_ids: null, links_checked_for: null });
  });
});
