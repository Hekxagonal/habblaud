// Fork (Board): as issues do GitLab, com o `glab` de mentira. Tudo aqui é inventado: o host gitlab.example.com, o
// grupo "acme", Ana Souza (eu) e Bruno Lima.
import { describe, expect, it } from 'vitest';
import type { NormalizedItem } from '../../../shared/board';
import { CliError } from '../cli';
import { createStatusMapper, defaultStatusEntries } from '../status';
import { createTestCtx } from '../test-ctx';
import { fetchGitlab, shortProjectNames } from './gitlab';
import { configuredSources, runSourceJob, sourceJobs } from './index';

const HOST = 'gitlab.example.com';
const NOW = new Date('2026-12-01T12:00:00.000Z');
const ANA = { id: 7, username: 'ana.souza', name: 'Ana Souza' };
const BRUNO = { id: 8, username: 'bruno.lima', name: 'Bruno Lima' };
const ME = { name: 'Ana Souza', userId: 7, username: 'ana.souza', email: 'ana.souza@acme.example' };

const host = (over: Record<string, unknown> = {}) => ({ gitlab: [{ host: HOST, me: ME, ...over }] });
const WORKFLOW = { statusLabelPrefix: 'Workflow::', priorityLabelPrefix: 'Priority::' };

function issue(id: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  const project = (over.project as string | undefined) ?? 'acme/loja/web';
  const { project: _project, ...rest } = over;
  return {
    id,
    iid: id - 1000,
    project_id: 5,
    title: `Issue ${id}`,
    state: 'opened',
    labels: [],
    web_url: `https://${HOST}/${project}/-/issues/${id - 1000}`,
    created_at: '2026-11-20T09:00:00.000Z',
    updated_at: '2026-11-30T10:00:00.000Z',
    issue_type: 'issue',
    author: BRUNO,
    assignees: [ANA],
    milestone: null,
    references: { short: `#${id - 1000}`, relative: `#${id - 1000}`, full: `${project}#${id - 1000}` },
    task_completion_status: { count: 0, completed_count: 0 },
    ...rest,
  };
}

type Kind = 'assignedOpen' | 'assignedClosed' | 'authoredOpen';
const kindOf = (endpoint: string): Kind => (endpoint.includes('author_id=') ? 'authoredOpen' : endpoint.includes('state=closed') ? 'assignedClosed' : 'assignedOpen');
const pageOf = (endpoint: string): number => Number(new URL(`https://x/${endpoint}`).searchParams.get('page'));

/** Um glab que responde cada uma das três consultas com a lista dada, em páginas de 100. */
function gitlabCtx(lists: Partial<Record<Kind, unknown[]>>, config: unknown = host(WORKFLOW)) {
  const endpoints: string[] = [];
  const ctx = createTestCtx({
    config,
    now: NOW,
    cli: (cli, args) => {
      if (cli !== 'glab' || args[0] !== 'api' || args[1] !== '--hostname' || args[2] !== HOST) throw new Error(`comando inesperado: ${cli} ${args.join(' ')}`);
      const endpoint = args[3]!;
      endpoints.push(endpoint);
      const all = lists[kindOf(endpoint)] ?? [];
      const page = pageOf(endpoint);
      return JSON.stringify(all.slice((page - 1) * 100, page * 100));
    },
  });
  return { ctx, endpoints };
}

// O mapa de fábrica, com os prefixos de status dos hosts (como o loadStatusMapper monta).
const mapStatus = createStatusMapper(defaultStatusEntries(), ['Workflow::']);
const byId = (items: NormalizedItem[]) => new Map(items.map((i) => [i.id, i]));
const fetch = async (lists: Partial<Record<Kind, unknown[]>>, config?: unknown) => {
  const { ctx, endpoints } = gitlabCtx(lists, config);
  const result = await fetchGitlab(ctx, ctx.config().gitlab[0]!, 14, mapStatus);
  return { result, items: byId(result.items), endpoints, ctx };
};

describe('fetchGitlab', () => {
  it('três consultas só de leitura, pelas minhas identidades do board.json', async () => {
    const { endpoints, ctx, result } = await fetch({});
    expect(result).toEqual({ source: 'gitlab', origin: HOST, items: [] });
    expect(endpoints.sort()).toEqual([
      'issues?scope=all&assignee_id=7&state=closed&updated_after=2026-11-17T12:00:00.000Z&per_page=100&page=1',
      'issues?scope=all&assignee_id=7&state=opened&per_page=100&page=1',
      'issues?scope=all&author_id=7&state=opened&per_page=100&page=1',
    ]);
    expect(ctx.calls.every((c) => c.cli === 'glab' && c.args.length === 4)).toBe(true);
  });

  it('o status sai da label com o prefixo do host; o estado guardado é a label inteira', async () => {
    const { items } = await fetch({
      assignedOpen: [
        issue(1001, { labels: ['backend', 'workflow::Doing', 'Priority::High'] }),
        issue(1002, { labels: ['Workflow::Em revisão'] }),
        issue(1003, { labels: ['Workflow::Aguardando deploy', 'frontend'] }),
        issue(1004, { labels: ['bug'] }),
      ],
      assignedClosed: [issue(1005, { state: 'closed', labels: ['Workflow::Doing'] })],
    });

    // Prefixo sem diferenciar maiúsculas; a label de status e a de prioridade saem das tags.
    expect(items.get(`gitlab:${HOST}:1001`)).toMatchObject({ sourceState: 'workflow::Doing', sourceStatus: 'doing', sourceStatusMapped: true, tags: ['backend'] });
    expect(items.get(`gitlab:${HOST}:1002`)).toMatchObject({ sourceState: 'Workflow::Em revisão', sourceStatus: 'review', sourceStatusMapped: true, tags: [] });
    // Label de status que o mapa não conhece: "todo", marcado como não mapeado.
    expect(items.get(`gitlab:${HOST}:1003`)).toMatchObject({ sourceState: 'Workflow::Aguardando deploy', sourceStatus: 'todo', sourceStatusMapped: false, tags: ['frontend'] });
    // Aberta sem label de status.
    expect(items.get(`gitlab:${HOST}:1004`)).toMatchObject({ sourceState: 'opened', sourceStatus: 'todo', sourceStatusMapped: true, tags: ['bug'] });
    // Fechada vence a label.
    expect(items.get(`gitlab:${HOST}:1005`)).toMatchObject({ sourceState: 'closed', sourceStatus: 'done', sourceStatusMapped: true, tags: [] });
  });

  it('sem statusLabelPrefix: aberta = "opened", fechada = "closed", e as labels ficam todas como tags', async () => {
    const { items } = await fetch(
      {
        assignedOpen: [issue(1001, { labels: ['Workflow::Doing', 'Priority::High'] })],
        assignedClosed: [issue(1002, { state: 'closed', labels: ['Workflow::Doing'] })],
      },
      host(),
    );
    expect(items.get(`gitlab:${HOST}:1001`)).toMatchObject({ sourceState: 'opened', sourceStatus: 'todo', priority: null, tags: ['Workflow::Doing', 'Priority::High'] });
    expect(items.get(`gitlab:${HOST}:1002`)).toMatchObject({ sourceState: 'closed', sourceStatus: 'done', tags: ['Workflow::Doing'] });
  });

  it('a prioridade sai da label com o prefixo do host e da tabela priorityLabels', async () => {
    const labels = (...l: string[]) => ({ labels: l });
    const defaults = await fetch({
      assignedOpen: [issue(1001, labels('Priority::Critical')), issue(1002, labels('priority::high')), issue(1003, labels('Priority:: Medium ')), issue(1004, labels('Priority::Low')), issue(1005, labels('Priority::Talvez')), issue(1006, labels('alta'))],
    });
    expect([1001, 1002, 1003, 1004, 1005, 1006].map((id) => defaults.items.get(`gitlab:${HOST}:${id}`)!.priority)).toEqual([1, 2, 3, 4, null, null]);
    // Uma label de prioridade desconhecida também sai das tags; uma label sem o prefixo, não.
    expect(defaults.items.get(`gitlab:${HOST}:1005`)!.tags).toEqual([]);
    expect(defaults.items.get(`gitlab:${HOST}:1006`)!.tags).toEqual(['alta']);

    // Outro host, com as labels dele.
    const own = await fetch(
      { assignedOpen: [issue(1001, labels('prioridade::Alta')), issue(1002, labels('Prioridade::média')), issue(1003, labels('prioridade::baixa')), issue(1004, labels('Priority::High'))] },
      host({ priorityLabelPrefix: 'prioridade::', priorityLabels: { alta: 1, 'média': 2, baixa: 3 } }),
    );
    expect([1001, 1002, 1003, 1004].map((id) => own.items.get(`gitlab:${HOST}:${id}`)!.priority)).toEqual([1, 2, 3, null]);
  });

  it('normaliza os campos da issue', async () => {
    const { items } = await fetch({
      assignedOpen: [
        issue(1001, {
          project: 'acme/loja/v2/web',
          title: 'Ajusta o total do carrinho',
          issue_type: 'incident',
          milestone: { title: 'Sprint 12' },
          task_completion_status: { count: 4, completed_count: 1 },
          author: ANA,
        }),
        issue(1002, { project: 'acme/loja/api', assignees: [BRUNO], author: ANA, iteration: { title: 'Iteração 3' }, issue_type: undefined }),
      ],
    });
    const first = items.get(`gitlab:${HOST}:1001`)!;
    expect(first).toMatchObject({
      source: 'gitlab',
      origin: HOST,
      ref: 'web#1',
      title: 'Ajusta o total do carrinho',
      url: `https://${HOST}/acme/loja/v2/web/-/issues/1`,
      project: 'acme/loja/v2/web',
      // Um pedaço de versão nunca abre o nome curto.
      projectShort: 'loja/v2/web',
      roles: ['assignee', 'author'],
      context: false,
      parentId: null,
      type: 'Incident',
      iteration: 'Sprint 12',
      checklist: { done: 1, total: 4 },
      createdAt: '2026-11-20T09:00:00.000Z',
      updatedAt: '2026-11-30T10:00:00.000Z',
    });
    // O payload cru fica guardado inteiro.
    expect((first.raw as { project_id: number }).project_id).toBe(5);

    expect(items.get(`gitlab:${HOST}:1002`)).toMatchObject({ ref: 'api#2', projectShort: 'loja/api', roles: ['author'], type: 'Issue', iteration: 'Iteração 3', checklist: null });
  });

  it('pagina de 100 em 100 e fica com uma cópia de cada issue', async () => {
    const many = Array.from({ length: 205 }, (_, i) => issue(2000 + i));
    const { result, endpoints } = await fetch({
      assignedOpen: many,
      // A mesma issue volta na consulta das que eu criei.
      authoredOpen: [issue(2000, { author: ANA }), issue(3000, { author: ANA, assignees: [] })],
    });
    expect(endpoints.filter((e) => kindOf(e) === 'assignedOpen').map(pageOf)).toEqual([1, 2, 3]);
    expect(endpoints.filter((e) => kindOf(e) === 'authoredOpen').map(pageOf)).toEqual([1]);
    expect(endpoints.filter((e) => kindOf(e) === 'assignedClosed').map(pageOf)).toEqual([1]);
    expect(result.items).toHaveLength(206);
    expect(new Set(result.items.map((i) => i.id)).size).toBe(206);
    expect(result.items.find((i) => i.id === `gitlab:${HOST}:3000`)!.roles).toEqual(['author']);
  });

  it('uma página com exatamente 100 pede a seguinte; para em 20 páginas', async () => {
    const exact = await fetch({ assignedOpen: Array.from({ length: 100 }, (_, i) => issue(2000 + i)) });
    expect(exact.endpoints.filter((e) => kindOf(e) === 'assignedOpen').map(pageOf)).toEqual([1, 2]);

    const endless: string[] = [];
    const ctx = createTestCtx({
      config: host(),
      now: NOW,
      cli: (_cli, args) => {
        endless.push(args[3]!);
        if (kindOf(args[3]!) !== 'assignedOpen') return '[]';
        const page = pageOf(args[3]!);
        return JSON.stringify(Array.from({ length: 100 }, (_, i) => issue(10_000 + page * 100 + i)));
      },
    });
    const result = await fetchGitlab(ctx, ctx.config().gitlab[0]!, 14, mapStatus);
    expect(endless.filter((e) => kindOf(e) === 'assignedOpen')).toHaveLength(20);
    expect(result.items).toHaveLength(2000);
  });

  it('uma issue fora do formato derruba a consulta (não vira card sumido)', async () => {
    const { ctx } = gitlabCtx({ assignedOpen: [issue(1001), { id: 1002, iid: 2, title: 'Sem estado' }] });
    await expect(fetchGitlab(ctx, ctx.config().gitlab[0]!, 14, mapStatus)).rejects.toThrow(CliError);
    await expect(fetchGitlab(ctx, ctx.config().gitlab[0]!, 14, mapStatus)).rejects.toThrow(/issue 1002 sem state/);

    const notList = createTestCtx({ config: host(), cli: () => '{"message": "401 Unauthorized"}' });
    await expect(fetchGitlab(notList, notList.config().gitlab[0]!, 14, mapStatus)).rejects.toThrow(/não devolveu uma lista/);
  });
});

describe('shortProjectNames', () => {
  it('o menor fim do caminho que não se repete', () => {
    const names = shortProjectNames(['acme/loja/web', 'acme/portal/web', 'acme/loja/api', 'acme/loja/v2/web', 'solo', 'acme/loja/web']);
    expect(Object.fromEntries(names)).toEqual({
      'acme/loja/web': 'loja/web',
      'acme/portal/web': 'portal/web',
      'acme/loja/api': 'loja/api',
      'acme/loja/v2/web': 'loja/v2/web',
      solo: 'solo',
    });
    // Dois projetos com o mesmo fim: sobe até diferenciar.
    expect(Object.fromEntries(shortProjectNames(['acme/a/loja/web', 'acme/b/loja/web']))).toEqual({ 'acme/a/loja/web': 'a/loja/web', 'acme/b/loja/web': 'b/loja/web' });
  });
});

describe('fontes configuradas', () => {
  const CONFIG = {
    azure: { org: 'https://dev.azure.com/acme', me: { name: 'Ana Souza', user: 'ana.souza', email: 'ana.souza@acme.example' } },
    gitlab: [
      { host: HOST, me: ME },
      { host: 'gitlab.outro.example', me: ME },
    ],
  };

  it('uma tarefa por fonte/origem', () => {
    const ctx = createTestCtx({ config: CONFIG });
    expect(configuredSources(ctx.config())).toEqual([
      { source: 'azure', origin: 'acme' },
      { source: 'gitlab', origin: HOST },
      { source: 'gitlab', origin: 'gitlab.outro.example' },
    ]);
    const jobs = (only?: 'azure' | 'gitlab' | 'local') => sourceJobs(ctx, ctx.config(), mapStatus, only).map((j) => `${j.source}:${j.origin}`);
    expect(jobs()).toEqual(['azure:acme', `gitlab:${HOST}`, 'gitlab:gitlab.outro.example']);
    expect(jobs('azure')).toEqual(['azure:acme']);
    expect(jobs('gitlab')).toEqual([`gitlab:${HOST}`, 'gitlab:gitlab.outro.example']);
    expect(jobs('local')).toEqual([]);
    expect(configuredSources(createTestCtx().config())).toEqual([]);
  });

  it('runSourceJob nunca lança: a falha volta como resultado', async () => {
    const ok = await runSourceJob({ source: 'gitlab', origin: HOST, run: async () => ({ source: 'gitlab', origin: HOST, items: [] }) });
    expect(ok).toMatchObject({ ok: true, source: 'gitlab', origin: HOST, items: [] });
    const failed = await runSourceJob({ source: 'azure', origin: 'acme', run: async () => Promise.reject(new Error('az saiu com código 1')) });
    expect(failed).toMatchObject({ ok: false, source: 'azure', origin: 'acme', error: 'az saiu com código 1' });
  });
});
