// Fork (Board): as pastas locais: a chave dos remotos, a varredura de `reposRoot` (com o git de mentira) e a escolha
// da pasta de cada card.
import { mkdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { refreshRepoData } from './repos-sync';
import { loadRepoContext, normalizeRemote, resolveRepoFolder, ruleMatches, scanRepos, toFolder, workLabelFolders, type RepoContext } from './repos';
import { getBoardSettings, saveRepoRules } from './settings';
import { createTestCtx } from './test-ctx';

describe('normalizeRemote', () => {
  it('todo formato de endereço vira a mesma chave', () => {
    const gitlab = 'gitlab.example.com/acme/loja/web';
    expect(normalizeRemote('git@gitlab.example.com:acme/loja/web.git')).toBe(gitlab);
    expect(normalizeRemote('https://gitlab.example.com/acme/loja/web')).toBe(gitlab);
    expect(normalizeRemote('https://gitlab.example.com/Acme/Loja/Web.git')).toBe(gitlab);
    expect(normalizeRemote('https://gitlab.example.com/acme/loja/web/')).toBe(gitlab);
    expect(normalizeRemote('ssh://git@gitlab.example.com/acme/loja/web.git')).toBe(gitlab);
    expect(normalizeRemote('  https://ana.souza@gitlab.example.com/acme/loja/web.git\n')).toBe(gitlab);

    const azure = 'azure/acme/minha loja/loja-web';
    expect(normalizeRemote('git@ssh.dev.azure.com:v3/acme/Minha%20Loja/loja-web')).toBe(azure);
    expect(normalizeRemote('https://acme@dev.azure.com/acme/Minha%20Loja/_git/loja-web')).toBe(azure);
    expect(normalizeRemote('https://dev.azure.com/acme/Minha%20Loja/_git/loja-web')).toBe(azure);
    expect(normalizeRemote('https://acme.visualstudio.com/Minha%20Loja/_git/loja-web')).toBe(azure);
    expect(normalizeRemote('https://acme.visualstudio.com/DefaultCollection/Minha%20Loja/_git/loja-web')).toBe(azure);
  });

  it('sem endereço, ou com um que não dá para ler: null', () => {
    expect(normalizeRemote(null)).toBeNull();
    expect(normalizeRemote(undefined)).toBeNull();
    expect(normalizeRemote('   ')).toBeNull();
    expect(normalizeRemote('não é um endereço')).toBeNull();
  });
});

describe('regras e escolha da pasta', () => {
  const card = { source: 'azure' as const, origin: 'acme', title: 'Ajusta o total do carrinho', type: 'Bug', project: 'Loja', tags: ['checkout', 'API'], linkedRepoIds: null as string[] | null };

  it('ruleMatches: um trecho ou /regex/, sem diferenciar maiúsculas, no título, tipo, projeto e tags', () => {
    expect(ruleMatches({ source: 'any', match: 'CARRINHO' }, card)).toBe(true);
    expect(ruleMatches({ source: 'azure', match: ' checkout ' }, card)).toBe(true);
    expect(ruleMatches({ source: 'any', match: 'loja' }, card)).toBe(true);
    expect(ruleMatches({ source: 'any', match: 'bug' }, card)).toBe(true);
    expect(ruleMatches({ source: 'gitlab', match: 'carrinho' }, card)).toBe(false);
    expect(ruleMatches({ source: 'any', match: 'pagamento' }, card)).toBe(false);
    expect(ruleMatches({ source: 'any', match: '/^api$/m' }, card)).toBe(true);
    expect(ruleMatches({ source: 'any', match: '/total do (carrinho|pedido)/' }, card)).toBe(true);
    // Regex inválida não casa com nada (e não lança).
    expect(ruleMatches({ source: 'any', match: '/(/' }, card)).toBe(false);
  });

  it('resolveRepoFolder: à mão > remoto do GitLab > link do Azure > regra > pasta do agente', () => {
    const repos: RepoContext = {
      folderByKey: new Map([
        ['gitlab.example.com/acme/loja/web', 'acme/loja-web'],
        ['azure/acme/loja/loja-api', 'acme/loja-api'],
      ]),
      absPathByFolder: new Map(),
      azureRepoKeyById: new Map([
        ['repo-x', 'azure/acme/loja/sem-checkout'],
        ['repo-b', 'azure/acme/loja/loja-api'],
      ]),
      rules: [
        { id: 1, source: 'gitlab', match: 'carrinho', folder: 'so-gitlab', position: 0 },
        { id: 2, source: 'any', match: 'carrinho', folder: 'pela-regra', position: 1 },
      ],
      folderByBasename: new Map([
        ['forseti', 'runica/forseti'],
        ['glitnir-cloud', 'runica/glitnir-cloud'],
      ]),
      jiraRepoLabels: new Map([['runica', { freyr: 'runica/freyr-docs' }]]),
    };
    const none = { manual: null, agent: null };
    const gitlab = { ...card, source: 'gitlab' as const, origin: 'gitlab.example.com', project: 'Acme/Loja/Web' };

    expect(resolveRepoFolder(card, { manual: 'na-mao', agent: 'do-agente' }, repos)).toEqual({ folder: 'na-mao', source: 'manual' });
    expect(resolveRepoFolder(gitlab, { manual: null, agent: 'do-agente' }, repos)).toEqual({ folder: 'acme/loja-web', source: 'remote' });
    // O primeiro repositório ligado que tem checkout local.
    expect(resolveRepoFolder({ ...card, linkedRepoIds: ['repo-desconhecido', 'repo-x', 'repo-b'] }, none, repos)).toEqual({ folder: 'acme/loja-api', source: 'link' });
    expect(resolveRepoFolder({ ...card, linkedRepoIds: ['repo-x'] }, { manual: null, agent: 'do-agente' }, repos)).toEqual({ folder: 'pela-regra', source: 'rule' });
    // Projeto do GitLab sem checkout: cai nas regras, na ordem delas.
    expect(resolveRepoFolder({ ...gitlab, project: 'acme/outro' }, none, repos)).toEqual({ folder: 'so-gitlab', source: 'rule' });
    expect(resolveRepoFolder({ ...card, title: 'Outra coisa' }, { manual: null, agent: 'do-agente' }, repos)).toEqual({ folder: 'do-agente', source: 'agent' });
    expect(resolveRepoFolder({ ...card, title: 'Outra coisa' }, none, repos)).toEqual({ folder: null, source: null });

    // Jira: o projeto da etiqueta Função:Projeto dá a pasta (pelo último pedaço da pasta ou pelo repoLabels).
    const jira = { ...card, title: 'Outra coisa', source: 'jira' as const, origin: 'runica', tags: ['by-iris', 'Desenvolvimento:Forseti', 'marketing:freyr'] };
    expect(resolveRepoFolder(jira, none, repos)).toEqual({ folder: 'runica/forseti', source: 'label' });
    expect(workLabelFolders(jira, repos)).toEqual(['runica/forseti', 'runica/freyr-docs']);
    expect(resolveRepoFolder({ ...jira, tags: ['marketing:freyr'] }, none, repos)).toEqual({ folder: 'runica/freyr-docs', source: 'label' });
    // Projeto sem pasta (e card sem etiqueta): segue para as regras e a pasta do agente.
    expect(resolveRepoFolder({ ...jira, tags: ['marketing:runica'] }, { manual: null, agent: 'do-agente' }, repos)).toEqual({ folder: 'do-agente', source: 'agent' });
    expect(resolveRepoFolder(jira, { manual: 'na-mao', agent: null }, repos)).toEqual({ folder: 'na-mao', source: 'manual' });
    // O repoLabels é de cada site.
    expect(workLabelFolders({ ...jira, origin: 'outro' }, repos)).toEqual(['runica/forseti']);
  });
});

describe('scanRepos', () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
  });

  /** reposRoot com: acme/loja-web, acme/loja-api, solto (sem origin), fundo/a/b/c/d (fundo demais) e node_modules/x. */
  function root(): string {
    const tmp = tempDir('habblaud-repos-');
    cleanup = tmp.cleanup;
    for (const repo of ['acme/loja-web', 'acme/loja-api', 'solto', 'fundo/a/b/c/d', 'node_modules/x', '.oculto/y', 'acme/loja-web/pacotes/interno']) {
      mkdirSync(join(tmp.dir, repo, '.git'), { recursive: true });
    }
    mkdirSync(join(tmp.dir, 'acme', 'sem-git'), { recursive: true });
    return tmp.dir;
  }

  const REMOTES: Record<string, string> = {
    'loja-web': 'git@gitlab.example.com:acme/loja/web.git\n',
    'loja-api': 'https://acme@dev.azure.com/acme/Loja/_git/loja-api\n',
  };
  const git = (_cli: string, args: string[]): string => {
    const remote = REMOTES[args[1]!.split(/[\\/]/).pop()!];
    if (!remote) throw new Error("git saiu com código 2: error: No such remote 'origin'");
    return remote;
  };

  it('acha os repositórios até reposScanDepth níveis, com o remoto de cada um', async () => {
    const dir = root();
    const ctx = createTestCtx({ config: { reposRoot: dir }, now: new Date('2026-12-01T12:00:00.000Z'), cli: git });
    expect(await scanRepos(ctx)).toEqual({ root: dir, count: 3, withRemote: 2 });
    // Só `git -C <pasta> remote get-url origin`.
    expect(ctx.calls.every((c) => c.cli === 'git' && c.args[0] === '-C' && c.args.slice(2).join(' ') === 'remote get-url origin')).toBe(true);

    expect(ctx.db.all('SELECT folder, abs_path, remote_url, remote_key, scanned_at FROM repos ORDER BY folder')).toEqual([
      { folder: 'acme/loja-api', abs_path: join(dir, 'acme', 'loja-api'), remote_url: 'https://acme@dev.azure.com/acme/Loja/_git/loja-api', remote_key: 'azure/acme/loja/loja-api', scanned_at: '2026-12-01T12:00:00.000Z' },
      { folder: 'acme/loja-web', abs_path: join(dir, 'acme', 'loja-web'), remote_url: 'git@gitlab.example.com:acme/loja/web.git', remote_key: 'gitlab.example.com/acme/loja/web', scanned_at: '2026-12-01T12:00:00.000Z' },
      // Sem "origin": entra na lista mesmo assim, para a escolha à mão.
      { folder: 'solto', abs_path: join(dir, 'solto'), remote_url: null, remote_key: null, scanned_at: '2026-12-01T12:00:00.000Z' },
    ]);
    expect(toFolder(dir, join(dir, 'acme', 'loja-web'))).toBe('acme/loja-web');

    // Com mais profundidade, o repositório do fundo aparece; de novo, a tabela é trocada (não acumula).
    ctx.setConfig({ reposRoot: dir, reposScanDepth: 5 });
    expect((await scanRepos(ctx)).count).toBe(4);
    expect(ctx.db.all<{ folder: string }>('SELECT folder FROM repos ORDER BY folder').map((r) => r.folder)).toEqual(['acme/loja-api', 'acme/loja-web', 'fundo/a/b/c/d', 'solto']);
  });

  it('extraRepos: checkouts fora de reposRoot, pelo nome da pasta', async () => {
    const dir = root();
    const fora = tempDir();
    try {
      for (const repo of ['app', 'solto']) mkdirSync(join(fora.dir, repo, '.git'), { recursive: true });
      const extraRepos = ['app', 'solto', 'nao-existe'].map((d) => join(fora.dir, d));
      const ctx = createTestCtx({ config: { reposRoot: dir, extraRepos: [...extraRepos, join(dir, 'acme', 'loja-web')] }, cli: git });
      expect((await scanRepos(ctx)).count).toBe(5);
      const repos = loadRepoContext(ctx).absPathByFolder;
      expect(repos.get('app')).toBe(join(fora.dir, 'app'));
      // Já há um "solto" no reposRoot: este fica com o caminho inteiro.
      expect(repos.get('solto')).toBe(join(dir, 'solto'));
      expect(repos.get(join(fora.dir, 'solto').split(sep).join('/'))).toBe(join(fora.dir, 'solto'));
    } finally {
      fora.cleanup();
    }
  });

  it('loadRepoContext e as configurações leem o que a varredura achou', async () => {
    const dir = root();
    const ctx = createTestCtx({ config: { reposRoot: dir }, cli: git });
    await scanRepos(ctx);
    ctx.db.run("INSERT INTO azure_repos (id, org, project, name, remote_key, fetched_at) VALUES ('repo-b', 'o', 'Loja', 'loja-api', 'azure/acme/loja/loja-api', 'f')");
    saveRepoRules(ctx, [{ source: 'any', match: 'carrinho', folder: 'acme/loja-web' }]);

    const repos = loadRepoContext(ctx);
    expect(Object.fromEntries(repos.folderByKey)).toEqual({ 'azure/acme/loja/loja-api': 'acme/loja-api', 'gitlab.example.com/acme/loja/web': 'acme/loja-web' });
    expect(repos.absPathByFolder.get('solto')).toBe(join(dir, 'solto'));
    expect(Object.fromEntries(repos.azureRepoKeyById)).toEqual({ 'repo-b': 'azure/acme/loja/loja-api' });
    expect(repos.rules).toMatchObject([{ source: 'any', match: 'carrinho', folder: 'acme/loja-web', position: 0 }]);

    const settings = getBoardSettings(ctx, { plugins: [], storage: { dbBytes: 0, freeBytes: 0, tables: [] } });
    expect(settings.reposRoot).toBe(dir);
    expect(settings.repos.map((r) => r.folder)).toEqual(['acme/loja-api', 'acme/loja-web', 'solto']);
    expect(settings.repos[0]).toEqual({ folder: 'acme/loja-api', absPath: join(dir, 'acme', 'loja-api'), remoteUrl: 'https://acme@dev.azure.com/acme/Loja/_git/loja-api', scannedAt: expect.any(String) });
  });

  it('sem reposRoot: não varre nada e não há pasta nenhuma', async () => {
    const dir = root();
    const ctx = createTestCtx({ config: { reposRoot: dir }, cli: git });
    await scanRepos(ctx);
    saveRepoRules(ctx, [{ source: 'any', match: 'carrinho', folder: 'acme/loja-web' }]);
    const calls = ctx.calls.length;

    // A pasta saiu do board.json: o que a varredura antiga achou deixa de valer na hora.
    ctx.setConfig({});
    const repos = loadRepoContext(ctx);
    expect(repos.folderByKey.size).toBe(0);
    expect(repos.absPathByFolder.size).toBe(0);
    expect(repos.rules).toEqual([]);
    expect(getBoardSettings(ctx, { plugins: [], storage: { dbBytes: 0, freeBytes: 0, tables: [] } })).toMatchObject({ reposRoot: '', repos: [] });

    expect(await scanRepos(ctx)).toEqual({ root: '', count: 0, withRemote: 0 });
    expect(ctx.calls.length).toBe(calls);
    expect(ctx.db.all('SELECT folder FROM repos')).toEqual([]);
  });
});

describe('refreshRepoData', () => {
  const AZURE = { azure: { org: 'https://dev.azure.com/acme', me: { name: 'Ana Souza', user: 'ana.souza', email: 'ana.souza@acme.example' } } };
  const addCard = (ctx: ReturnType<typeof createTestCtx>) =>
    ctx.db.run(
      `INSERT INTO items (id, source, origin, ref, title, url, project, project_short, roles, type, source_state, source_status, source_status_mapped, tags, created_at, updated_at, first_seen_at, synced_at)
       VALUES ('ado:1', 'azure', 'acme', 'TASK#1', 't', 'u', 'Loja', 'Loja', '[]', 'Task', 'Active', 'doing', 1, '[]', 'c', 'u', 'f', 's')`,
    );
  const az = (_cli: string, args: string[]): string => {
    if (args[0] === 'repos') return JSON.stringify([{ id: 'REPO-B', name: 'loja-api', remoteUrl: 'https://acme@dev.azure.com/acme/Loja/_git/loja-api', project: { name: 'Loja' } }]);
    if (args[1] === 'work-item') return JSON.stringify({ id: 1, relations: [{ rel: 'ArtifactLink', url: 'vstfs:///Git/Commit/PROJ-1%2FREPO-B%2Fabc' }] });
    throw new Error(`comando inesperado: ${args.join(' ')}`);
  };

  it('sem reposRoot: lê só a lista de repositórios do Azure (os links de cada card não servem para nada)', async () => {
    const ctx = createTestCtx({ config: AZURE, cli: az });
    addCard(ctx);
    expect(await refreshRepoData(ctx, true)).toEqual({ scanned: null, azureRepos: 1, azureLinksChecked: null, errors: [] });
    expect(ctx.calls.map((c) => c.args.slice(0, 2).join(' '))).toEqual(['repos list']);
  });

  it('com reposRoot: varre as pastas e lê os links; se o Azure não sincronizou, só varre', async () => {
    const tmp = tempDir('habblaud-repos-');
    try {
      const ctx = createTestCtx({ config: { ...AZURE, reposRoot: tmp.dir }, cli: az });
      addCard(ctx);
      expect(await refreshRepoData(ctx, false)).toEqual({ scanned: 0, azureRepos: null, azureLinksChecked: null, errors: [] });
      expect(ctx.calls).toEqual([]);

      expect(await refreshRepoData(ctx, true)).toEqual({ scanned: 0, azureRepos: 1, azureLinksChecked: 1, errors: [] });
      expect(ctx.db.get('SELECT linked_repo_ids FROM items')).toMatchObject({ linked_repo_ids: '["repo-b"]' });
    } finally {
      tmp.cleanup();
    }
  });

  it('o que falha vira um erro na lista, sem derrubar o resto', async () => {
    const tmp = tempDir('habblaud-repos-');
    try {
      const ctx = createTestCtx({
        config: { ...AZURE, reposRoot: tmp.dir },
        cli: (cli, args) => {
          if (args[0] === 'repos') throw new Error('az saiu com código 1: sem acesso');
          return az(cli, args);
        },
      });
      addCard(ctx);
      const summary = await refreshRepoData(ctx, true);
      expect(summary).toMatchObject({ scanned: 0, azureRepos: null, azureLinksChecked: 1 });
      expect(summary.errors).toEqual(['repos do Azure: az saiu com código 1: sem acesso']);
    } finally {
      tmp.cleanup();
    }
  });
});
