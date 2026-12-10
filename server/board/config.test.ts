// Fork (Board): a leitura do board.json: os padrões, as duas formas de `identityFields` e o que é recusado.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { BoardConfigError, createBoardConfigStore, DEFAULT_HIDDEN_CHILD_STATES, DEFAULT_PRIORITY_LABELS, githubRepoPaths, parseBoardConfig } from './config';

const ME = { name: 'Ana Souza', user: 'ana.souza', email: 'ana.souza@acme.example' };
const GITLAB_ME = { name: 'Ana Souza', userId: 7, username: 'ana.souza', email: 'ana.souza@acme.example' };
const azure = (over: Record<string, unknown> = {}) => ({ azure: { org: 'https://dev.azure.com/acme', me: ME, ...over } });
const gitlab = (over: Record<string, unknown> = {}) => ({ gitlab: [{ host: 'gitlab.example.com', me: GITLAB_ME, ...over }] });

describe('parseBoardConfig', () => {
  it('vazio: só cards locais, com os padrões', () => {
    expect(parseBoardConfig({})).toEqual({
      azure: undefined,
      gitlab: [],
      jira: [],
      github: [],
      doneWindowDays: 14,
      mergeRequestDays: 30,
      reposRoot: null,
      reposScanDepth: 3,
      extraRepos: [],
      plugins: {},
    });
  });

  it('extraRepos: lista de pastas, sem repetir', () => {
    expect(parseBoardConfig({ extraRepos: ['/code/app', '/code/app'] }).extraRepos).toEqual([resolve('/code/app')]);
    for (const extraRepos of ['/code/app', [1], ['']]) expect(() => parseBoardConfig({ extraRepos })).toThrow(BoardConfigError);
  });

  it('azure: os padrões e o nome da organização', () => {
    const cfg = parseBoardConfig(azure({ org: 'https://dev.azure.com/acme/' })).azure!;
    expect(cfg.org).toBe('https://dev.azure.com/acme');
    expect(cfg.orgName).toBe('acme');
    expect(cfg.me).toEqual(ME);
    expect(cfg.identityFields).toEqual([{ field: 'System.AssignedTo', role: 'assignee' }]);
    expect(cfg.maxItems).toBe(150);
    expect(cfg.recentDays).toBe(30);
    expect(cfg.hiddenChildStates).toEqual(DEFAULT_HIDDEN_CHILD_STATES);
    expect(cfg.typePrefixes).toEqual({});
    expect(parseBoardConfig(azure({ org: 'https://dev.azure.com/Acme%20Corp' })).azure!.orgName).toBe('Acme Corp');
  });

  it('identityFields só com o nome do campo: o papel sai do último pedaço', () => {
    const cfg = parseBoardConfig(azure({ identityFields: ['System.AssignedTo', 'Custom.Frontend', 'Custom.Backend'] })).azure!;
    expect(cfg.identityFields).toEqual([
      { field: 'System.AssignedTo', role: 'assignee' },
      { field: 'Custom.Frontend', role: 'frontend' },
      { field: 'Custom.Backend', role: 'backend' },
    ]);
  });

  it('identityFields como objeto: campo, papel e rótulo', () => {
    const cfg = parseBoardConfig(
      azure({
        identityFields: [{ field: 'System.AssignedTo', role: 'assignee' }, { field: 'Custom.Frontend', role: 'front', label: 'Front-end' }, { field: 'Custom.QualityOwner' }, 'Custom.Backend'],
      }),
    ).azure!;
    expect(cfg.identityFields).toEqual([
      { field: 'System.AssignedTo', role: 'assignee' },
      { field: 'Custom.Frontend', role: 'front', label: 'Front-end' },
      { field: 'Custom.QualityOwner', role: 'qualityowner' },
      { field: 'Custom.Backend', role: 'backend' },
    ]);
  });

  it('azure: valores errados lançam dizendo o campo', () => {
    const bad = (raw: unknown, where: RegExp) => {
      expect(() => parseBoardConfig(raw)).toThrow(BoardConfigError);
      expect(() => parseBoardConfig(raw)).toThrow(where);
    };
    bad({ azure: 'acme' }, /azure tem que ser um objeto/);
    bad(azure({ org: 'acme' }), /azure\.org/);
    bad(azure({ org: 'https://dev.azure.com' }), /sem o nome da organização/);
    bad(azure({ org: '' }), /azure\.org/);
    bad({ azure: { org: 'https://dev.azure.com/acme' } }, /azure\.me/);
    bad(azure({ me: { name: 'Ana Souza', user: 'ana.souza' } }), /azure\.me\.email/);
    bad(azure({ identityFields: 'System.AssignedTo' }), /identityFields tem que ser uma lista/);
    bad(azure({ identityFields: [7] }), /identityFields\[0\]/);
    // O nome do campo entra na WIQL: nada que feche o colchete.
    bad(azure({ identityFields: ["System.AssignedTo] = 'x' OR [System.Title"] }), /não é um nome de campo/);
    bad(azure({ identityFields: [{ field: 'Custom.Frontend', role: 'Front End' }] }), /papel "Front End" inválido/);
    bad(azure({ maxItems: 0 }), /azure\.maxItems/);
    bad(azure({ maxItems: '150' }), /azure\.maxItems/);
    bad(azure({ recentDays: 1.5 }), /azure\.recentDays/);
    bad(azure({ hiddenChildStates: 'closed' }), /hiddenChildStates/);
    bad(azure({ hiddenChildStates: ['closed', 3] }), /hiddenChildStates/);
    bad(azure({ typePrefixes: ['CHG'] }), /azure\.typePrefixes tem que ser um objeto/);
    bad(azure({ typePrefixes: 'CHG' }), /azure\.typePrefixes tem que ser um objeto/);
    bad(azure({ typePrefixes: { '  ': 'CHG' } }), /um tipo sem nome/);
    // O prefixo vai na referência do card (CHG#12): só maiúsculas e dígitos, começando por letra, até 12.
    for (const prefix of ['chg', 'C-R', '1CR', '', 'CHG#', 'ABCDEFGHIJKLM', 7, null]) {
      bad(azure({ typePrefixes: { 'Change Request': prefix } }), /azure\.typePrefixes\["Change Request"\]/);
    }
  });

  it('azure.typePrefixes: o tipo vem em minúsculas e sem espaço em volta', () => {
    const cfg = parseBoardConfig(azure({ typePrefixes: { ' Change Request ': 'CHG', 'Débito Técnico': 'DT2', spike: 'ABCDEFGHIJKL' } })).azure!;
    expect(cfg.typePrefixes).toEqual({ 'change request': 'CHG', 'débito técnico': 'DT2', spike: 'ABCDEFGHIJKL' });
    expect(parseBoardConfig(azure({ typePrefixes: null })).azure!.typePrefixes).toEqual({});
    expect(parseBoardConfig(azure({ typePrefixes: {} })).azure!.typePrefixes).toEqual({});
  });

  it('azure.hiddenChildStates vem em minúsculas', () => {
    expect(parseBoardConfig(azure({ hiddenChildStates: [' Closed ', 'Removed', ''] })).azure!.hiddenChildStates).toEqual(['closed', 'removed']);
  });

  it('github: a conta, os repositórios sem repetir e o site do Jira das chaves', () => {
    const jira = [{ name: 'acme', site: 'acme.atlassian.net', authEmail: 'robo@acme.example', me: { accountId: 'a1' }, projects: ['LOJA'] }];
    const config = parseBoardConfig({ jira, github: [{ name: 'Acme', owner: 'acme', me: { login: 'ana-souza' }, repos: ['loja-web', 'Loja-Web', 'loja.api'], jira: 'ACME' }] });
    expect(config.github).toEqual([{ name: 'acme', owner: 'acme', me: { login: 'ana-souza' }, repos: ['loja-web', 'loja.api'], jira: 'acme' }]);
    expect(githubRepoPaths(config)).toEqual(['acme/loja-web', 'acme/loja.api']);
    expect(parseBoardConfig({ github: [{ name: 'acme', owner: 'acme', me: { login: 'ana' }, repos: ['loja-web'] }] }).github[0]!.jira).toBeNull();
  });

  it('github: valores errados lançam dizendo o campo', () => {
    const entry = { name: 'acme', owner: 'acme', me: { login: 'ana' }, repos: ['loja-web'] };
    const bad = (raw: unknown, where: RegExp) => expect(() => parseBoardConfig(raw)).toThrow(where);
    bad({ github: entry }, /github tem que ser uma lista/);
    bad({ github: [{ ...entry, name: 'Acme Ltda' }] }, /github\[0\]\.name/);
    bad({ github: [{ ...entry, owner: 'acme/loja' }] }, /github\[0\]\.owner/);
    bad({ github: [{ ...entry, me: {} }] }, /github\[0\]\.me\.login/);
    bad({ github: [{ ...entry, repos: [] }] }, /github\[0\]\.repos/);
    bad({ github: [{ ...entry, repos: ['acme/loja-web'] }] }, /github\[0\]\.repos\[0\]/);
    bad({ github: [{ ...entry, repos: ['..'] }] }, /github\[0\]\.repos\[0\]/);
    bad({ github: [entry, { ...entry, name: 'outra' }] }, /owner repetido/);
    bad({ github: [{ ...entry, jira: 'acme' }] }, /não está em jira\[\]/);
  });

  it('gitlab: os padrões de cada host', () => {
    const [host] = parseBoardConfig(gitlab({ host: 'GitLab.Example.com' })).gitlab;
    expect(host).toEqual({
      host: 'gitlab.example.com',
      me: GITLAB_ME,
      statusLabelPrefix: null,
      priorityLabelPrefix: null,
      priorityLabels: DEFAULT_PRIORITY_LABELS,
    });
  });

  it('gitlab: prefixos e prioridades próprios do host', () => {
    const [host] = parseBoardConfig(gitlab({ statusLabelPrefix: ' Workflow:: ', priorityLabelPrefix: 'prioridade::', priorityLabels: { Alta: 1, ' Media ': 2, baixa: 4 } })).gitlab;
    expect(host!.statusLabelPrefix).toBe('Workflow::');
    expect(host!.priorityLabelPrefix).toBe('prioridade::');
    expect(host!.priorityLabels).toEqual({ alta: 1, media: 2, baixa: 4 });
  });

  it('gitlab: valores errados lançam dizendo o campo', () => {
    const bad = (raw: unknown, where: RegExp) => expect(() => parseBoardConfig(raw)).toThrow(where);
    bad({ gitlab: { host: 'gitlab.example.com' } }, /gitlab tem que ser uma lista/);
    bad({ gitlab: ['gitlab.example.com'] }, /gitlab\[0\] inválido/);
    bad(gitlab({ host: 'https://gitlab.example.com' }), /só o host/);
    bad(gitlab({ host: 'gitlab.example.com/grupo' }), /só o host/);
    bad({ gitlab: [{ host: 'gitlab.example.com' }] }, /gitlab\[0\]\.me/);
    bad(gitlab({ me: { ...GITLAB_ME, userId: '7' } }), /userId tem que ser um número/);
    bad(gitlab({ me: { ...GITLAB_ME, username: '' } }), /gitlab\[0\]\.me\.username/);
    bad(gitlab({ statusLabelPrefix: 5 }), /statusLabelPrefix/);
    bad(gitlab({ priorityLabels: ['high'] }), /priorityLabels/);
    bad(gitlab({ priorityLabels: { high: 5 } }), /priorityLabels\["high"\]/);
    bad(gitlab({ priorityLabels: { high: 'alta' } }), /priorityLabels\["high"\]/);
  });

  it('os números da raiz têm limites', () => {
    expect(parseBoardConfig({ doneWindowDays: 7, mergeRequestDays: 60, reposScanDepth: 5 })).toMatchObject({ doneWindowDays: 7, mergeRequestDays: 60, reposScanDepth: 5 });
    for (const raw of [{ doneWindowDays: 0 }, { doneWindowDays: '14' }, { mergeRequestDays: -1 }, { reposScanDepth: 7 }, { reposScanDepth: 2.5 }]) {
      expect(() => parseBoardConfig(raw), JSON.stringify(raw)).toThrow(BoardConfigError);
    }
  });

  it('reposRoot vira um caminho absoluto; vazio é sem pasta', () => {
    expect(parseBoardConfig({ reposRoot: 'repos' }).reposRoot).toBe(resolve('repos'));
    expect(parseBoardConfig({ reposRoot: '' }).reposRoot).toBeNull();
    expect(parseBoardConfig({ reposRoot: null }).reposRoot).toBeNull();
    expect(() => parseBoardConfig({ reposRoot: 12 })).toThrow(/reposRoot/);
  });

  it('plugins: true/false ou um objeto com a configuração', () => {
    expect(parseBoardConfig({ plugins: { horas: true, entregas: false, pipelines: { enabled: false, cada: 30 }, extra: { projeto: 'Loja' } } }).plugins).toEqual({
      horas: { enabled: true, config: {} },
      entregas: { enabled: false, config: {} },
      pipelines: { enabled: false, config: { cada: 30 } },
      extra: { enabled: true, config: { projeto: 'Loja' } },
    });
    expect(() => parseBoardConfig({ plugins: ['horas'] })).toThrow(/plugins tem que ser um objeto/);
    expect(() => parseBoardConfig({ plugins: { horas: 'sim' } })).toThrow(/plugins\.horas inválido/);
  });

  it('o que não é um objeto é recusado', () => {
    for (const raw of [null, [], 'x', 3]) expect(() => parseBoardConfig(raw)).toThrow(/board\.json tem que ser um objeto/);
  });
});

describe('createBoardConfigStore', () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
  });

  it('sem o arquivo, a configuração vazia; relê quando o arquivo muda e guarda o erro de um arquivo inválido', () => {
    const tmp = tempDir('habblaud-board-');
    cleanup = tmp.cleanup;
    mkdirSync(tmp.dir, { recursive: true });
    let clock = 0;
    const store = createBoardConfigStore(tmp.dir, () => clock);
    expect(store.get().gitlab).toEqual([]);
    expect(store.error()).toBeUndefined();

    writeFileSync(join(tmp.dir, 'board.json'), JSON.stringify(gitlab()));
    // Confere o arquivo no máximo a cada 2 s.
    expect(store.get().gitlab).toEqual([]);
    clock += 2_500;
    expect(store.get().gitlab.map((h) => h.host)).toEqual(['gitlab.example.com']);

    // Um arquivo inválido não derruba a configuração que estava valendo. O mtime precisa mudar para ele ser relido.
    writeFileSync(join(tmp.dir, 'board.json'), '{ "gitlab": "x" }');
    const later = new Date(Date.now() + 5_000);
    utimesSync(join(tmp.dir, 'board.json'), later, later);
    clock += 2_500;
    expect(store.get().gitlab.map((h) => h.host)).toEqual(['gitlab.example.com']);
    expect(store.error()).toMatch(/gitlab tem que ser uma lista/);
  });
});
