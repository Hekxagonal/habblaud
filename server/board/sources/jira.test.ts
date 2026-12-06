// Fork (Board): o Jira Cloud, com um fetch de mentira. Tudo aqui é inventado: o site acme.atlassian.net, o espaço
// "LOJA", Ana Souza (eu) e Bruno Lima.
import { describe, expect, it } from 'vitest';
import { getBoardCards } from '../board';
import { findCard } from '../cards';
import { BoardConfigError, parseBoardConfig } from '../config';
import { createSecretReader, parseEnvFile } from '../env';
import { isAllowedJiraPath, JiraError, jiraReader } from '../jira-http';
import { jiraSearchResponse, jiraUsersResponse } from '../jira-routes';
import { createStatusMapper, defaultStatusEntries } from '../status';
import { syncCardSource } from '../sync';
import { createTestCtx } from '../test-ctx';
import { fetchJira, jiraDate, jiraIssueJql } from './jira';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const CLOUD = '11111111-2222-3333-4444-555555555555';
const ANA = '712020:aaaa';
const BRUNO = '712020:bbbb';
const SECRETS = { BOARD_JIRA_ACME_TOKEN: 'tok-secreto', BOARD_JIRA_ACME_CLOUD_ID: CLOUD };

const site = (over: Record<string, unknown> = {}) => ({
  name: 'acme',
  site: 'acme.atlassian.net',
  authEmail: 'robo@acme.example',
  me: { email: 'ana@acme.example' },
  projects: ['LOJA'],
  ...over,
});
const config = (over: Record<string, unknown> = {}) => ({ jira: [site(over)] });
const mapStatus = createStatusMapper(defaultStatusEntries());

function issue(id: number, key: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: String(id),
    key,
    fields: {
      summary: `Task ${key}`,
      status: { name: 'Em andamento', statusCategory: { key: 'indeterminate' } },
      issuetype: { name: 'História' },
      priority: { name: 'High' },
      labels: ['desenvolvimento:forseti', 'by-iris'],
      assignee: { accountId: ANA, displayName: 'Ana Souza' },
      reporter: { accountId: BRUNO, displayName: 'Bruno Lima' },
      created: '2026-11-20T09:00:00.000-0300',
      updated: '2026-11-30T10:00:00.000-0300',
      project: { key: 'LOJA', name: 'Loja Virtual' },
      subtasks: [],
      customfield_10020: [
        { name: 'Sprint 1', state: 'closed' },
        { name: 'Sprint 2', state: 'active' },
      ],
      ...fields,
    },
    renderedFields: { description: '<p>Olá <b>mundo</b></p>' },
  };
}

type Route = (path: string, q: URLSearchParams) => unknown;
const reply = (status: number, body?: unknown, headers?: Record<string, string>) => ({ __reply: true, status, body, headers });

/** Um fetch de mentira para o gateway da Atlassian. Confere o método, o cloudId e a autenticação de toda chamada. */
function fakeJira(route: Route) {
  const calls: { path: string; q: URLSearchParams; auth: string | null }[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    expect(init?.method).toBe('GET');
    expect(url.origin).toBe('https://api.atlassian.com');
    const prefix = `/ex/jira/${CLOUD}/rest/api/3`;
    expect(url.pathname.startsWith(prefix)).toBe(true);
    const path = url.pathname.slice(prefix.length);
    const headers = new Headers(init?.headers);
    calls.push({ path, q: url.searchParams, auth: headers.get('authorization') });
    const out: unknown = route(path, url.searchParams);
    if (out && typeof out === 'object' && '__reply' in out) {
      const r = out as unknown as { status: number; body?: unknown; headers?: Record<string, string> };
      return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers: r.headers });
    }
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fn, calls };
}

/** O Jira de sempre: 3 tasks em duas páginas (a 3 com pai fora da busca), a conta da Ana e o campo de sprint. */
function standardJira(over: { search?: Route } = {}) {
  return fakeJira((path, q) => {
    if (path === '/user/search') return [{ accountId: 'app:1', accountType: 'app', displayName: 'Robô' }, { accountId: ANA, accountType: 'atlassian', displayName: 'Ana Souza', emailAddress: 'ana@acme.example' }];
    if (path === '/field') return [{ id: 'summary', schema: { type: 'string' } }, { id: 'customfield_10020', schema: { custom: 'com.pyxis.greenhopper.jira:gh-sprint' } }];
    if (path === '/search/jql') {
      if (over.search) return over.search(path, q);
      const jql = q.get('jql')!;
      if (jql.startsWith('id in')) return { issues: [issue(900, 'LOJA-1', { issuetype: { name: 'Epic' }, status: { name: 'Concluído', statusCategory: { key: 'done' } }, labels: [] })], isLast: true };
      if (!q.get('nextPageToken')) return { issues: [issue(10, 'LOJA-10'), issue(11, 'LOJA-11', { labels: ['Marketing:Forseti-Video'], assignee: null, reporter: { accountId: ANA } })], nextPageToken: 'p2', isLast: false };
      return {
        issues: [
          issue(12, 'LOJA-12', {
            status: { name: 'Bloqueado', statusCategory: { key: 'indeterminate' } },
            priority: { name: 'Lowest' },
            labels: [],
            parent: { id: '900', key: 'LOJA-1' },
            subtasks: [{ fields: { status: { statusCategory: { key: 'done' } } } }, { fields: { status: { statusCategory: { key: 'new' } } } }],
            customfield_10020: null,
          }),
        ],
        isLast: true,
      };
    }
    return reply(404, { errorMessages: ['não existe'] });
  });
}

describe('board.json: jira', () => {
  it('padrões e normalização', () => {
    const [j] = parseBoardConfig({ jira: site({ site: 'https://ACME.atlassian.net/', projects: ['loja', 'LOJA'] }) }).jira;
    expect(j).toEqual({
      name: 'acme',
      site: 'acme.atlassian.net',
      authEmail: 'robo@acme.example',
      me: { email: 'ana@acme.example', accountId: null },
      projects: ['LOJA'],
      scope: 'project',
      priorityMap: { highest: 1, high: 2, medium: 3, low: 4, lowest: 4 },
      sprintField: null,
      repoLabels: {},
      maxIssues: 500,
    });
    expect(parseBoardConfig({}).jira).toEqual([]);
    const custom = parseBoardConfig(config({ priorityMap: { Low: 3 }, repoLabels: { Freyr: 'runica\\freyr-docs/' }, scope: 'mine', sprintField: 'customfield_1' })).jira[0]!;
    expect(custom.priorityMap.low).toBe(3);
    expect(custom.repoLabels).toEqual({ freyr: 'runica/freyr-docs' });
    expect(custom.scope).toBe('mine');
  });

  it('recusa o que viria errado para o JQL, o .env ou os links', () => {
    for (const over of [
      { name: 'Acme Digital' },
      { name: '' },
      { site: 'acme.atlassian.net/browse' },
      { me: {} },
      { projects: [] },
      { projects: ['LOJA") OR (1=1'] },
      { scope: 'todos' },
      { priorityMap: { high: 9 } },
      { sprintField: 'sprint' },
      { maxIssues: 0 },
    ]) {
      expect(() => parseBoardConfig(config(over)), JSON.stringify(over)).toThrow(BoardConfigError);
    }
    expect(() => parseBoardConfig({ jira: [site(), site()] })).toThrow(/repetido/);
  });
});

describe('.env do quadro', () => {
  it('lê as linhas, com aspas, comentários e export', () => {
    expect(parseEnvFile('﻿# comentário\nA=1\nexport B="dois # não é comentário"\nC=\'três\'\nD=quatro # comentário\n\nruim\n')).toEqual({
      A: '1',
      B: 'dois # não é comentário',
      C: 'três',
      D: 'quatro',
    });
  });

  it('o ambiente vale antes do arquivo; só as chaves BOARD_*', () => {
    const read = createSecretReader(undefined, { BOARD_JIRA_X_TOKEN: 'do-ambiente', HABBLAUD_REMOTE_USER: 'ana' });
    expect(read('BOARD_JIRA_X_TOKEN')).toBe('do-ambiente');
    expect(read('HABBLAUD_REMOTE_USER')).toBeUndefined();
    expect(read('BOARD_NADA')).toBeUndefined();
  });
});

describe('leitura do Jira (jira-http)', () => {
  it('só os caminhos de leitura', () => {
    for (const p of ['/search/jql', '/issue/LOJA-1', '/issue/10042/comment', '/field', '/user/search', '/user/assignable/search', '/project/LOJA/statuses']) expect(isAllowedJiraPath(p), p).toBe(true);
    for (const p of ['/issue', '/issue/LOJA-1/transitions', '/issue/bulk/x', '/search', '/project/LOJA', '/../issue', '/issue/LOJA-1?x']) expect(isAllowedJiraPath(p), p).toBe(false);
  });

  it('sem token no .env: o erro diz quais chaves faltam', async () => {
    const ctx = createTestCtx({ config: config(), now: NOW });
    const cfg = ctx.config().jira[0]!;
    await expect(jiraReader(ctx, cfg).get('/field')).rejects.toThrow(/BOARD_JIRA_ACME_TOKEN e BOARD_JIRA_ACME_CLOUD_ID/);
  });

  it('Basic com o e-mail da conta dona do token; o token nunca vai para a mensagem de erro', async () => {
    const jira = fakeJira(() => reply(401, { errorMessages: ['Unauthorized'] }));
    const ctx = createTestCtx({ config: config(), now: NOW, secrets: SECRETS, fetch: jira.fn });
    const err = await jiraReader(ctx, ctx.config().jira[0]!).get('/field').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JiraError);
    expect((err as JiraError).status).toBe(401);
    expect((err as Error).message).toMatch(/token foi recusado/);
    expect((err as Error).message).not.toContain('tok-secreto');
    expect(jira.calls[0]!.auth).toBe(`Basic ${Buffer.from('robo@acme.example:tok-secreto').toString('base64')}`);
    await expect(jiraReader(ctx, ctx.config().jira[0]!).get('/issue/LOJA-1/transitions')).rejects.toThrow(/fora da lista/);
    expect(jira.calls).toHaveLength(1);
  });

  it('429: espera o Retry-After e tenta uma vez de novo', async () => {
    let n = 0;
    const jira = fakeJira(() => (n++ === 0 ? reply(429, undefined, { 'retry-after': '0.001' }) : []));
    const ctx = createTestCtx({ config: config(), now: NOW, secrets: SECRETS, fetch: jira.fn });
    await expect(jiraReader(ctx, ctx.config().jira[0]!).get('/field')).resolves.toEqual([]);
    expect(jira.calls).toHaveLength(2);
  });
});

describe('fetchJira', () => {
  it('as datas do Jira viram ISO', () => {
    expect(jiraDate('2026-12-06T02:38:36.194-0300')).toBe('2026-12-06T05:38:36.194Z');
    expect(jiraDate('2026-12-06T02:38:36.194+0000')).toBe('2026-12-06T02:38:36.194Z');
    expect(jiraDate('ontem')).toBeNull();
  });

  it('o JQL: os espaços, a janela dos concluídos e, em "mine", só as minhas', () => {
    const cfg = parseBoardConfig(config({ projects: ['LOJA', 'APP'] })).jira[0]!;
    expect(jiraIssueJql(cfg, 14, ANA)).toBe('project in ("LOJA", "APP") AND (statusCategory != Done OR updated >= -14d) ORDER BY updated DESC');
    expect(jiraIssueJql({ ...cfg, scope: 'mine' }, 7, ANA)).toBe(
      `project in ("LOJA", "APP") AND (statusCategory != Done OR updated >= -7d) AND (assignee = "${ANA}" OR reporter = "${ANA}") ORDER BY updated DESC`,
    );
  });

  it('duas páginas, o pai fora da busca como contexto, papéis, status, prioridade, sprint e checklist', async () => {
    const jira = standardJira();
    const ctx = createTestCtx({ config: config(), now: NOW, secrets: SECRETS, fetch: jira.fn });
    const result = await fetchJira(ctx, ctx.config().jira[0]!, 14, mapStatus);
    expect(result.source).toBe('jira');
    expect(result.origin).toBe('acme');
    expect(result.note).toBeUndefined();
    const byRef = new Map(result.items.map((i) => [i.ref, i]));
    expect([...byRef.keys()]).toEqual(['LOJA-10', 'LOJA-11', 'LOJA-12', 'LOJA-1']);

    expect(byRef.get('LOJA-10')).toMatchObject({
      id: 'jira:acme:10',
      url: 'https://acme.atlassian.net/browse/LOJA-10',
      project: 'Loja Virtual',
      roles: ['assignee'],
      context: false,
      type: 'História',
      sourceState: 'Em andamento',
      sourceStatus: 'doing',
      sourceStatusMapped: true,
      priority: 2,
      tags: ['desenvolvimento:forseti', 'by-iris'],
      iteration: 'Sprint 2',
      checklist: null,
      createdAt: '2026-11-20T12:00:00.000Z',
      updatedAt: '2026-11-30T13:00:00.000Z',
    });
    expect(byRef.get('LOJA-10')!.raw).toMatchObject({ descriptionHtml: '<p>Olá <b>mundo</b></p>', assignee: 'Ana Souza' });
    expect(byRef.get('LOJA-11')!.roles).toEqual(['author']);
    // Estado fora do mapa: a categoria do Jira dá a coluna, e o card avisa que falta mapear.
    expect(byRef.get('LOJA-12')).toMatchObject({ sourceStatus: 'doing', sourceStatusMapped: false, priority: 4, iteration: null, checklist: { done: 1, total: 2 }, parentId: 'jira:acme:900' });
    expect(byRef.get('LOJA-1')).toMatchObject({ context: true, roles: [], sourceStatus: 'done', type: 'Epic' });

    const searches = jira.calls.filter((c) => c.path === '/search/jql');
    expect(searches.map((c) => c.q.get('nextPageToken'))).toEqual([null, 'p2', null]);
    expect(searches[0]!.q.get('fields')).toContain('customfield_10020');
    expect(searches[0]!.q.get('expand')).toBe('renderedFields');
    expect(searches[2]!.q.get('jql')).toBe('id in (900)');
    expect(jira.calls.find((c) => c.path === '/user/search')!.q.get('query')).toBe('ana@acme.example');

    // A conta e o campo de sprint ficam guardados: a segunda rodada não pergunta de novo.
    jira.calls.length = 0;
    await fetchJira(ctx, ctx.config().jira[0]!, 14, mapStatus);
    expect(jira.calls.map((c) => c.path)).toEqual(['/search/jql', '/search/jql', '/search/jql']);
  });

  it('uma task fora do formato derruba a busca (os cards não somem do quadro por engano)', async () => {
    const jira = standardJira({ search: () => ({ issues: [issue(10, 'LOJA-10', { status: null })], isLast: true }) });
    const ctx = createTestCtx({ config: config({ me: { accountId: ANA }, sprintField: 'customfield_10020' }), now: NOW, secrets: SECRETS, fetch: jira.fn });
    await expect(fetchJira(ctx, ctx.config().jira[0]!, 14, mapStatus)).rejects.toThrow(/LOJA-10 sem status/);
    // Com o accountId e o campo no board.json, nada de busca de usuário nem de campos.
    expect(jira.calls.map((c) => c.path)).toEqual(['/search/jql']);
  });

  it('o mesmo token de página duas vezes: para, em vez de girar para sempre', async () => {
    const jira = standardJira({ search: () => ({ issues: [issue(10, 'LOJA-10')], nextPageToken: 'mesmo', isLast: false }) });
    const ctx = createTestCtx({ config: config(), now: NOW, secrets: SECRETS, fetch: jira.fn });
    await expect(fetchJira(ctx, ctx.config().jira[0]!, 14, mapStatus)).rejects.toThrow(/mesma página/);
  });

  it('"mine" sem achar a minha conta: erro claro', async () => {
    const jira = fakeJira((path) => (path === '/user/search' ? [] : path === '/field' ? [] : { issues: [], isLast: true }));
    const ctx = createTestCtx({ config: config({ scope: 'mine' }), now: NOW, secrets: SECRETS, fetch: jira.fn });
    await expect(fetchJira(ctx, ctx.config().jira[0]!, 14, mapStatus)).rejects.toThrow(/jira\.me\.accountId/);
  });
});

describe('Jira no quadro', () => {
  async function synced(over: Record<string, unknown> = {}) {
    const jira = standardJira();
    const ctx = createTestCtx({ config: { reposRoot: '/repos', ...config(over) }, now: NOW, secrets: SECRETS, fetch: jira.fn });
    const [summary] = await syncCardSource(ctx, 'jira');
    expect(summary).toMatchObject({ ok: true, source: 'jira', origin: 'acme', inserted: 4 });
    return ctx;
  }

  it('as etiquetas Função:Projeto saem das tags e dão a pasta do código', async () => {
    const ctx = await synced({ repoLabels: { 'forseti-video': 'runica/video' } });
    ctx.db.run("INSERT INTO repos (folder, abs_path, remote_url, remote_key, scanned_at) VALUES ('runica/forseti', '/repos/runica/forseti', NULL, NULL, '2026-12-01')");
    const cards = new Map(getBoardCards(ctx).cards.map((c) => [c.ref, c]));
    expect([...cards.keys()].sort()).toEqual(['LOJA-10', 'LOJA-11', 'LOJA-12']);
    expect(cards.get('LOJA-10')).toMatchObject({
      source: 'jira',
      work: [{ label: 'desenvolvimento:forseti', fn: 'Desenvolvimento', project: 'forseti' }],
      workMissing: false,
      tags: ['by-iris'],
      repos: [{ folder: 'runica/forseti', path: '/repos/runica/forseti' }],
      repoFolderSource: 'label',
    });
    expect(cards.get('LOJA-11')).toMatchObject({ work: [{ fn: 'Marketing', project: 'forseti-video' }], repos: [{ folder: 'runica/video', path: null }] });
    expect(cards.get('LOJA-12')).toMatchObject({ work: [], workMissing: true, repos: [], parent: { ref: 'LOJA-1' } });
  });

  it('acha o card pela chave, pelo endereço do Jira e pelo id', async () => {
    const ctx = await synced();
    const ref = (input: string) => {
      const r = findCard(ctx, input);
      return r && 'item' in r ? r.item.ref : r;
    };
    expect(ref('LOJA-10')).toBe('LOJA-10');
    expect(ref('loja-10')).toBe('LOJA-10');
    expect(ref('https://acme.atlassian.net/browse/LOJA-11')).toBe('LOJA-11');
    expect(ref('https://acme.atlassian.net/jira/software/projects/LOJA/boards/1?selectedIssue=LOJA-12')).toBe('LOJA-12');
    expect(ref('jira:acme:10')).toBe('LOJA-10');
    expect(ref('https://outro.atlassian.net/browse/LOJA-10')).toBeNull();
  });

  it('as rotas da Iris: busca por JQL (com o card do quadro) e usuários dos espaços', async () => {
    const ctx = await synced();
    const found = await jiraSearchResponse(ctx, 'project = LOJA', null, '5');
    expect(found.issues.slice(0, 2)).toMatchObject([
      { key: 'LOJA-10', cardId: 'jira:acme:10', work: ['desenvolvimento:forseti'], status: 'Em andamento', sprint: 'Sprint 2' },
      { key: 'LOJA-11', cardId: 'jira:acme:11', work: ['Marketing:Forseti-Video'] },
    ]);
    await expect(jiraSearchResponse(ctx, '  ', null, null)).rejects.toMatchObject({ status: 400 });
    await expect(jiraSearchResponse(ctx, 'x', 'outro', null)).rejects.toMatchObject({ status: 404 });

    const users = createTestCtx({
      config: config(),
      secrets: SECRETS,
      fetch: fakeJira(() => [
        { accountId: BRUNO, accountType: 'atlassian', displayName: 'Bruno Lima' },
        { accountId: ANA, accountType: 'atlassian', displayName: 'Ana Souza' },
        { accountId: 'app:1', accountType: 'app', displayName: 'Automação' },
      ]).fn,
    });
    expect((await jiraUsersResponse(users, 'a', null)).users).toEqual([
      { accountId: ANA, name: 'Ana Souza', active: true },
      { accountId: BRUNO, name: 'Bruno Lima', active: true },
    ]);
  });
});
