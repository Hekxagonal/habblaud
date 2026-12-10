import { describe, expect, it } from 'vitest';
import type { MergeRequestView, MrSyncState } from '../../../shared/board';
import type { PluginMrStatus } from '../../../shared/board-plugin';
import { mockMergeRequests } from './mock';
import {
  activeMrFilterCount,
  attentionCount,
  buildEntries,
  buildMrGroups,
  classifyMr,
  clearMrFilters,
  compareMrs,
  defaultMrFilters,
  failedSyncs,
  filterMrs,
  matchesSearch,
  mergeStatusInfo,
  mrFilterOptions,
  mrRoleLabel,
  originLabel,
  pluginFilterCounts,
  repoKey,
  reviewSummary,
  reviewTag,
  reviewerText,
  voteKind,
  type MrFilters,
  type MrPluginFilter,
} from './mrs-model';

const NOW = Date.UTC(2026, 11, 2, 15, 0, 0);
const HOUR = 3_600_000;
const ago = (hours: number): string => new Date(NOW - hours * HOUR).toISOString();

function mr(n: number, over: Partial<MergeRequestView> = {}): MergeRequestView {
  return {
    id: `gitlab:gitlab.example.com:${n}`,
    source: 'gitlab',
    origin: 'gitlab.example.com',
    ref: `api!${n}`,
    title: `MR ${n}`,
    description: null,
    url: `https://gitlab.example.com/acme/loja/api/-/merge_requests/${n}`,
    project: 'acme/loja/api',
    repo: 'api',
    status: 'open',
    sourceState: 'opened',
    draft: false,
    author: 'Ana Souza',
    roles: ['author'],
    reviewers: [],
    sourceBranch: `feat/${n}`,
    targetBranch: 'main',
    mergeStatus: 'mergeable',
    links: [],
    createdAt: ago(100),
    updatedAt: ago(n),
    closedAt: null,
    syncedAt: ago(1),
    mergeCommit: null,
    ...over,
  };
}

const azure = (n: number, over: Partial<MergeRequestView> = {}): MergeRequestView =>
  mr(n, { id: `azure:acme:${n}`, source: 'azure', origin: 'acme', ref: `PR#${n}`, project: 'Loja', repo: 'web', ...over });

const filters = (over: Partial<MrFilters> = {}): MrFilters => ({ ...defaultMrFilters(), ...over });
const refs = (list: { mr: MergeRequestView }[]): string[] => list.map((e) => e.mr.ref);

/** Um plugin de mentira: o MR mergeado fica "Aguardando publicação" até `deployed`. */
const deployStatus = (m: MergeRequestView): PluginMrStatus | null => {
  if (m.status !== 'merged') return null;
  return (m.plugins?.demo as { deployed?: boolean } | undefined)?.deployed ? { text: 'Publicado', color: 'green', pending: false } : { text: 'Aguardando publicação', color: 'gold', pending: true, order: 1 };
};

describe('status de um MR', () => {
  it('sem plugin: aberto é pendente; mergeado e fechado são finalizados', () => {
    expect(classifyMr(mr(1), null)).toMatchObject({ pending: true, bucket: 'open', order: 0, label: 'Aberto', color: 'green' });
    expect(classifyMr(mr(2, { status: 'merged' }), null)).toMatchObject({ pending: false, bucket: 'merged', label: 'Mergeado', color: 'purple' });
    expect(classifyMr(mr(3, { status: 'closed' }), null)).toMatchObject({ pending: false, bucket: 'closed', label: 'Fechado', color: 'gray' });
  });

  it('o status do plugin troca o texto e a cor, e decide se ainda é pendente', () => {
    const waiting = classifyMr(mr(2, { status: 'merged' }), { text: 'Aguardando pipeline', color: 'gold', pending: true });
    expect(waiting).toMatchObject({ pending: true, bucket: 'waiting', order: 1, label: 'Aguardando pipeline', color: 'gold' });
    const done = classifyMr(mr(2, { status: 'merged' }), { text: 'Entregue', color: 'green', pending: false });
    expect(done).toMatchObject({ pending: false, bucket: 'merged', label: 'Entregue', color: 'green' });
    // Um plugin pode dar um MR aberto por finalizado, ou só trocar o texto de um aberto.
    expect(classifyMr(mr(1), { text: 'Ignorado', color: 'gray', pending: false })).toMatchObject({ pending: false, bucket: 'closed' });
    expect(classifyMr(mr(1), { text: 'Em revisão', color: 'blue', pending: true })).toMatchObject({ pending: true, bucket: 'open', order: 0 });
  });

  it('o `order` do plugin vale quando é número; texto vazio cai no rótulo do núcleo', () => {
    expect(classifyMr(mr(2, { status: 'merged' }), { text: 'x', color: 'gold', pending: true, order: 5 }).order).toBe(5);
    expect(classifyMr(mr(1), { text: 'x', color: 'gold', pending: true, order: -1 }).order).toBe(-1);
    expect(classifyMr(mr(2, { status: 'merged' }), { text: 'x', color: 'gold', pending: true, order: Number.NaN }).order).toBe(1);
    expect(classifyMr(mr(2, { status: 'merged' }), { text: '', color: 'gold', pending: true }).label).toBe('Mergeado');
  });
});

describe('ordem da lista', () => {
  it('pendentes primeiro, pelo order do plugin; em cada parte o mais recente em cima', () => {
    const list = [
      mr(10, { status: 'closed', updatedAt: ago(1) }),
      mr(11, { status: 'merged', updatedAt: ago(2), plugins: { demo: { deployed: false } } }),
      mr(12, { updatedAt: ago(30) }),
      mr(13, { updatedAt: ago(3) }),
      mr(14, { status: 'merged', updatedAt: ago(5), plugins: { demo: { deployed: true } } }),
    ];
    const entries = buildEntries(list, deployStatus);
    // Abertos (order 0) por data, o pendente do plugin (order 1), e os finalizados por data.
    expect(refs(entries)).toEqual(['api!13', 'api!12', 'api!11', 'api!10', 'api!14']);
  });

  it('um plugin pode pôr os pendentes dele acima dos abertos', () => {
    const first = (m: MergeRequestView): PluginMrStatus | null => (m.status === 'merged' ? { text: 'Falta aprovar', color: 'red', pending: true, order: -1 } : null);
    expect(refs(buildEntries([mr(1), mr(2, { status: 'merged' })], first))).toEqual(['api!2', 'api!1']);
  });

  it('empate de data: o id desempata, e data inválida vai para o fim', () => {
    const a = classifyMr(mr(1, { updatedAt: ago(1) }), null);
    const b = classifyMr(mr(2, { updatedAt: ago(1) }), null);
    const bad = classifyMr(mr(3, { updatedAt: 'ontem' }), null);
    expect([b, a].sort(compareMrs).map((e) => e.mr.ref)).toEqual(['api!1', 'api!2']);
    expect([bad, a].sort(compareMrs).map((e) => e.mr.ref)).toEqual(['api!1', 'api!3']);
  });
});

describe('filtros', () => {
  const list = [
    mr(1, { title: 'Cache do catálogo', links: [{ itemId: 'x', ref: 'api#199', title: 'Catálogo lento', type: 'Issue', state: 'opened', url: null, stored: true }] }),
    mr(2, { title: 'Fila de e-mails', draft: true, author: 'Bruno Lima', roles: ['reviewer'], reviewers: [{ name: 'Ana Souza', vote: null, required: true }] }),
    mr(3, { status: 'merged', title: 'Webhook de pagamento', plugins: { demo: { deployed: false } } }),
    mr(4, { status: 'merged', title: 'Paginação', repo: 'app-mobile', plugins: { demo: { deployed: true } } }),
    mr(5, { status: 'closed', title: 'Cliente HTTP' }),
    azure(6, { title: 'Total do pedido', sourceBranch: 'fix/total-frete-gratis', roles: ['author', 'assignee'] }),
  ];
  const entries = buildEntries(list, deployStatus);

  it('o padrão mostra os abertos e os pendentes de plugin', () => {
    expect(refs(filterMrs(entries, filters())).sort()).toEqual(['PR#6', 'api!1', 'api!2', 'api!3']);
    expect(refs(filterMrs(entries, filters({ status: 'open' }))).sort()).toEqual(['PR#6', 'api!1', 'api!2']);
    expect(refs(filterMrs(entries, filters({ status: 'merged' })))).toEqual(['api!4']);
    expect(refs(filterMrs(entries, filters({ status: 'closed' })))).toEqual(['api!5']);
    expect(filterMrs(entries, filters({ status: 'all' }))).toHaveLength(6);
  });

  it('fonte, repositório e papel', () => {
    expect(refs(filterMrs(entries, filters({ status: 'all', source: ['azure'] })))).toEqual(['PR#6']);
    expect(refs(filterMrs(entries, filters({ status: 'all', repo: [repoKey({ source: 'gitlab', repo: 'app-mobile' })] })))).toEqual(['api!4']);
    expect(refs(filterMrs(entries, filters({ role: ['reviewer'] })))).toEqual(['api!2']);
    expect(refs(filterMrs(entries, filters({ role: ['reviewer', 'assignee'] }))).sort()).toEqual(['PR#6', 'api!2']);
    // O mesmo nome de repositório em fontes diferentes não se mistura.
    expect(filterMrs(entries, filters({ status: 'all', repo: ['azure:api'] }))).toEqual([]);
  });

  it('a busca acha por título, ref, branch, pessoa, card ligado e status, sem acento nem maiúscula', () => {
    const find = (q: string) => refs(filterMrs(entries, filters({ status: 'all', q }))).sort();
    expect(find('catalogo')).toEqual(['api!1']);
    expect(find('API#199')).toEqual(['api!1']);
    expect(find('frete gratis')).toEqual(['PR#6']);
    expect(find('bruno')).toEqual(['api!2']);
    expect(find('ana  fila')).toEqual(['api!2']);
    expect(find('aguardando publicacao')).toEqual(['api!3']);
    expect(find('pr#6')).toEqual(['PR#6']);
    expect(find('nada disso')).toEqual([]);
    expect(matchesSearch(entries[0], '   ')).toBe(true);
  });

  it('os filtros de plugin somam (E) e os contadores acompanham os outros filtros', () => {
    const pluginFilters: MrPluginFilter[] = [
      { id: 'demo.publicar', match: (m) => m.status === 'merged' && !(m.plugins?.demo as { deployed?: boolean } | undefined)?.deployed },
      { id: 'demo.gitlab', match: (m) => m.source === 'gitlab' },
    ];
    expect(refs(filterMrs(entries, filters({ plugin: ['demo.publicar'] }), pluginFilters))).toEqual(['api!3']);
    expect(refs(filterMrs(entries, filters({ plugin: ['demo.publicar', 'demo.gitlab'] }), pluginFilters))).toEqual(['api!3']);
    // Um filtro ligado que o plugin não tem mais não esconde nada.
    expect(filterMrs(entries, filters({ plugin: ['demo.sumiu'] }), pluginFilters)).toHaveLength(4);
    expect(pluginFilterCounts(entries, filters(), pluginFilters)).toEqual({ 'demo.publicar': 1, 'demo.gitlab': 3 });
    expect(pluginFilterCounts(entries, filters({ status: 'all' }), pluginFilters)).toEqual({ 'demo.publicar': 1, 'demo.gitlab': 5 });
    expect(pluginFilterCounts(entries, filters({ status: 'open' }), pluginFilters)).toEqual({ 'demo.publicar': 0, 'demo.gitlab': 2 });
    // O contador de um não muda porque o outro está ligado.
    expect(pluginFilterCounts(entries, filters({ plugin: ['demo.publicar'] }), pluginFilters)['demo.gitlab']).toBe(3);
  });

  it('contar e limpar', () => {
    expect(activeMrFilterCount(defaultMrFilters())).toBe(0);
    const f = filters({ q: ' x ', status: 'all', source: ['azure'], repo: ['a', 'b'], role: ['author'], plugin: ['p.f'], group: 'repo' });
    expect(activeMrFilterCount(f)).toBe(7);
    expect(clearMrFilters(f)).toEqual({ ...defaultMrFilters(), group: 'repo' });
  });

  it('as opções saem dos MRs, com a contagem', () => {
    const o = mrFilterOptions(list);
    expect(o.source).toEqual([
      { value: 'azure', label: 'Azure (1)' },
      { value: 'gitlab', label: 'GitLab (5)' },
    ]);
    expect(o.repo).toEqual([
      { label: 'Azure', options: [{ value: 'azure:web', label: 'web (1)' }] },
      { label: 'GitLab', options: [{ value: 'gitlab:api', label: 'api (4)' }, { value: 'gitlab:app-mobile', label: 'app-mobile (1)' }] },
    ]);
    expect(o.role.map((r) => r.value)).toEqual(['author', 'reviewer', 'assignee']);
    expect(o.role[0].label).toBe('Sou o autor (5)');
    expect(mrFilterOptions([])).toEqual({ source: [], repo: [], role: [] });
    expect(mrRoleLabel('reviewer')).toBe('revisor');
    expect(mrRoleLabel('outro')).toBe('outro');
  });
});

describe('grupos', () => {
  const list = [
    mr(1),
    mr(3, { status: 'merged', plugins: { demo: { deployed: false } } }),
    mr(4, { status: 'merged', repo: 'app-mobile', plugins: { demo: { deployed: true } } }),
    mr(5, { status: 'closed' }),
    azure(7, { status: 'merged', plugins: { demo: { deployed: true } } }),
  ];
  const entries = buildEntries(list, deployStatus);
  const syncs: MrSyncState[] = [
    { origin: 'azure:acme', last: { startedAt: ago(1), ok: true, error: null }, lastOkAt: ago(1) },
    { origin: 'gitlab:gitlab.example.com', last: { startedAt: ago(1), ok: false, error: 'sessão venceu' }, lastOkAt: ago(30) },
  ];
  const view = (f: MrFilters) => buildMrGroups(filterMrs(entries, f), filterMrs(entries, f, [], { status: true }), f.group, syncs);

  it('por fonte: um grupo por origem, com o sync dela e os finalizados ocultos', () => {
    const groups = view(filters());
    expect(groups.map((g) => [g.key, g.title, refs(g.entries), g.open, g.hidden])).toEqual([
      ['azure:acme', 'Azure', [], 0, 1],
      ['gitlab:gitlab.example.com', 'GitLab', ['api!1', 'api!3'], 1, 2],
    ]);
    expect(groups[0].sync?.last.ok).toBe(true);
    expect(groups[1].sync?.last.error).toBe('sessão venceu');
    expect(view(filters({ status: 'all' })).map((g) => g.hidden)).toEqual([0, 0]);
  });

  it('por fonte: a origem que só existe no sync aparece vazia, e duas da mesma fonte ganham o nome', () => {
    const more: MrSyncState[] = [...syncs, { origin: 'gitlab:git.acme.test', last: { startedAt: ago(1), ok: null, error: null }, lastOkAt: null }];
    const groups = buildMrGroups(entries, entries, 'source', more);
    expect(groups.map((g) => g.title)).toEqual(['Azure', 'GitLab · git.acme.test', 'GitLab · gitlab.example.com']);
    expect(groups[1].entries).toEqual([]);
    // Sem `syncs` (resposta antiga), os grupos saem dos próprios MRs.
    expect(buildMrGroups(entries, entries, 'source').map((g) => [g.key, g.sync])).toEqual([
      ['azure:acme', null],
      ['gitlab:gitlab.example.com', null],
    ]);
  });

  it('por repositório: só os grupos com MR à mostra, na ordem da lista', () => {
    const groups = view(filters({ status: 'all', group: 'repo' }));
    expect(groups.map((g) => [g.key, g.title, g.source, g.entries.length])).toEqual([
      ['gitlab:api', 'api', 'gitlab', 3],
      ['gitlab:app-mobile', 'app-mobile', 'gitlab', 1],
      ['azure:web', 'web', 'azure', 1],
    ]);
    const pending = view(filters({ group: 'repo' }));
    expect(pending.map((g) => [g.key, g.hidden])).toEqual([['gitlab:api', 1]]);
  });

  it('por status: os do núcleo e um grupo com o texto de cada status de plugin', () => {
    const groups = view(filters({ status: 'all', group: 'status' }));
    expect(groups.map((g) => [g.title, g.color, refs(g.entries)])).toEqual([
      ['Abertos', 'green', ['api!1']],
      ['Aguardando publicação', 'gold', ['api!3']],
      ['Publicado', 'green', ['api!4', 'PR#7']],
      ['Fechados', 'gray', ['api!5']],
    ]);
  });

  it('o selo conta só os pendentes de plugin', () => {
    expect(attentionCount(entries)).toBe(1);
    expect(attentionCount(buildEntries(list, () => null))).toBe(0);
    const openToo = buildEntries(list, (m) => (m.status === 'open' ? { text: 'Falta aprovar', color: 'red', pending: true } : deployStatus(m)));
    expect(attentionCount(openToo)).toBe(2);
  });

  it('com `attention`, o selo conta só o que pede uma ação', () => {
    const act = buildEntries(list, (m) => (m.status === 'open' ? { text: 'Falta aprovar', color: 'red', pending: true, attention: true } : null));
    expect(attentionCount(act)).toBe(1);
    const idle = buildEntries(list, (m) => (m.status === 'open' ? { text: 'Aguardando pipeline', color: 'blue', pending: true, attention: false } : null));
    expect(attentionCount(idle)).toBe(0);
  });
});

describe('revisores e estado do merge', () => {
  it('os votos do Azure viram cor; o GitLab não informa voto', () => {
    expect(voteKind('aprovou')).toBe('approved');
    expect(voteKind('aprovou com sugestões')).toBe('approved');
    expect(voteKind('approved')).toBe('approved');
    expect(voteKind('rejeitou')).toBe('rejected');
    expect(voteKind('aguardando autor')).toBe('waiting');
    expect(voteKind('sem voto conhecido')).toBe('other');
    expect(voteKind(null)).toBe('none');
    expect(voteKind('')).toBe('none');
  });

  it('a etiqueta de revisão resume os votos', () => {
    const r = (vote: string | null, required = false) => ({ name: 'Bruno Lima', vote, required });
    expect(reviewTag([])).toBeNull();
    expect(reviewTag([r(null)])).toEqual({ text: '1 revisor', color: 'gray' });
    expect(reviewTag([r(null), r(null)])).toEqual({ text: '2 revisores', color: 'gray' });
    expect(reviewTag([r('aprovou'), r(null)])).toEqual({ text: '1 de 2 aprovaram', color: 'gray' });
    expect(reviewTag([r('aprovou'), r('aprovou com sugestões')])).toEqual({ text: '2 de 2 aprovaram', color: 'green' });
    expect(reviewTag([r('aprovou'), r('aguardando autor')])).toEqual({ text: 'revisão: aguardando o autor', color: 'gold' });
    expect(reviewTag([r('aguardando autor'), r('rejeitou')])).toEqual({ text: '1 revisor rejeitou', color: 'red' });
    expect(reviewTag([r('rejeitou'), r('rejeitou')])).toEqual({ text: '2 revisores rejeitaram', color: 'red' });
    expect(reviewSummary([r('aprovou'), r(null)])).toEqual({ total: 2, approved: 1, rejected: 0, waiting: 0, voted: true });
    expect(reviewerText(r('aprovou', true))).toBe('Bruno Lima · aprovou · obrigatório');
    expect(reviewerText(r(null))).toBe('Bruno Lima');
  });

  it('o estado do merge das duas fontes, com o que vale destacar no card', () => {
    expect(mergeStatusInfo(null)).toBeNull();
    expect(mergeStatusInfo('')).toBeNull();
    expect(mergeStatusInfo('mergeable')).toEqual({ label: 'pode mergear', color: 'green', notable: false });
    expect(mergeStatusInfo('succeeded')?.notable).toBe(false);
    expect(mergeStatusInfo('not_open')).toMatchObject({ label: 'não está aberto', notable: false });
    expect(mergeStatusInfo('conflicts')).toEqual({ label: 'com conflitos', color: 'red', notable: true });
    expect(mergeStatusInfo('conflict')?.label).toBe('com conflitos');
    expect(mergeStatusInfo('ci_still_running')).toMatchObject({ label: 'pipeline rodando', color: 'blue', notable: true });
    expect(mergeStatusInfo('ci_must_pass')?.label).toBe('pipeline precisa passar');
    expect(mergeStatusInfo('discussions_not_resolved')?.label).toBe('discussões em aberto');
    expect(mergeStatusInfo('not_approved')?.label).toBe('falta aprovação');
    expect(mergeStatusInfo('rejectedByPolicy')?.label).toBe('barrado por política');
    expect(mergeStatusInfo('queued')?.notable).toBe(false);
    // Valor que a aba não conhece: passa como veio, à mostra.
    expect(mergeStatusInfo('algo_novo')).toEqual({ label: 'algo_novo', color: 'gray', notable: true });
  });
});

describe('sync por origem', () => {
  it('as origens que falharam, com o nome por extenso', () => {
    const syncs: MrSyncState[] = [
      { origin: 'azure:acme', last: { startedAt: ago(1), ok: true, error: null }, lastOkAt: ago(1) },
      { origin: 'gitlab:gitlab.example.com', last: { startedAt: ago(1), ok: false, error: 'sessão venceu' }, lastOkAt: null },
      { origin: 'gitlab:git.acme.test', last: { startedAt: ago(1), ok: null, error: null }, lastOkAt: null },
    ];
    expect(failedSyncs(syncs)).toEqual([{ origin: 'gitlab:gitlab.example.com', label: 'GitLab · gitlab.example.com', error: 'sessão venceu' }]);
    expect(originLabel('azure:acme')).toBe('Azure · acme');
    expect(originLabel('outro:x')).toBe('outro:x');
    expect(originLabel('solto')).toBe('solto');
  });
});

describe('os MRs de demonstração', () => {
  it('cobrem os estados que a aba desenha e as origens batem com as do sync', () => {
    const data = mockMergeRequests(NOW);
    const list = data.mergeRequests;
    expect(new Set(list.map((m) => m.id)).size).toBe(list.length);
    expect(new Set(list.map((m) => m.status))).toEqual(new Set(['open', 'merged', 'closed']));
    expect(new Set(list.map((m) => m.source))).toEqual(new Set(['azure', 'gitlab', 'github']));
    expect(list.some((m) => m.draft)).toBe(true);
    expect(list.some((m) => m.description)).toBe(true);
    expect(list.some((m) => m.links.some((l) => !l.stored && l.url))).toBe(true);
    expect(list.some((m) => m.reviewers.some((r) => voteKind(r.vote) === 'rejected'))).toBe(true);
    expect(list.some((m) => mergeStatusInfo(m.mergeStatus)?.notable)).toBe(true);
    // O servidor manda a origem do sync com a fonte na frente; os grupos por fonte dependem disso.
    const origins = new Set(list.map((m) => `${m.source}:${m.origin}`));
    expect(new Set(data.syncs.map((s) => s.origin))).toEqual(origins);
    expect(buildMrGroups(buildEntries(list, () => null), buildEntries(list, () => null), 'source', data.syncs)).toHaveLength(3);
    expect(failedSyncs(data.syncs)).toHaveLength(1);
  });
});
