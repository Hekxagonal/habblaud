// Fork (Board): as regras da aba de merge requests, sem DOM (testadas em mrs-model.test.ts): o status de cada MR/PR
// (o do núcleo, ou o que um plugin pôs no lugar), a ordem da lista, os filtros, os grupos e os rótulos.
//
// A aba não sabe nada de "entrega" nem de nenhuma regra de time: o que vai além de aberto / mergeado / fechado chega
// pelos pontos de plugin (shared/board-plugin.ts `mrStatus`, `mrFilters`...). O contrato do `mrStatus`:
//  - `pending: true`  = o MR ainda conta como pendente (fica junto dos abertos, fora dos finalizados);
//  - `pending: false` = finalizado, com o texto do plugin no lugar de "Mergeado"/"Fechado";
//  - `order`          = a posição dentro dos pendentes, menor primeiro. Os abertos do núcleo valem 0 e um pendente de
//                       plugin sem `order` vale 1 (logo abaixo dos abertos).
import { tr } from '../../../shared/i18n';
import { MR_SOURCES, type BoardColor, type MergeRequestView, type MrReviewer, type MrRole, type MrSource, type MrStatus, type MrSyncState } from '../../../shared/board';
import type { PluginMrStatus } from '../../../shared/board-plugin';
import { normalizeSearch } from '../ui/format';
import { sourceLabel } from './labels';

// ---------------------------------------------------------------- status

/** Onde o MR está: aberto, esperando algo que um plugin acompanha (depois do merge), mergeado ou fechado. */
export type MrBucket = 'open' | 'waiting' | 'merged' | 'closed';

export interface MrEntry {
  mr: MergeRequestView;
  /** O status que um plugin pôs no lugar do status do núcleo; null = vale o do núcleo. */
  plugin: PluginMrStatus | null;
  /** Ainda não terminou (aberto, ou pendente segundo o plugin). */
  pending: boolean;
  bucket: MrBucket;
  /** Posição dentro dos pendentes (menor primeiro). */
  order: number;
  /** O status como aparece na etiqueta. */
  label: string;
  color: BoardColor;
}

const CORE_COLOR: Record<MrStatus, BoardColor> = { open: 'green', merged: 'purple', closed: 'gray' };

/** "Aberto", "Mergeado", "Fechado". */
export function mrStatusLabel(status: MrStatus): string {
  switch (status) {
    case 'open':
      return tr('Aberto');
    case 'merged':
      return tr('Mergeado');
    default:
      return tr('Fechado');
  }
}

/** Junta o MR com o status do plugin (se houver) e decide em que grupo de status ele cai. */
export function classifyMr(mr: MergeRequestView, plugin: PluginMrStatus | null): MrEntry {
  const pending = plugin ? !!plugin.pending : mr.status === 'open';
  const bucket: MrBucket = pending ? (mr.status === 'open' ? 'open' : 'waiting') : mr.status === 'merged' ? 'merged' : 'closed';
  const fallbackOrder = mr.status === 'open' ? 0 : 1;
  const order = plugin && typeof plugin.order === 'number' && Number.isFinite(plugin.order) ? plugin.order : fallbackOrder;
  return { mr, plugin, pending, bucket, order, label: plugin?.text || mrStatusLabel(mr.status), color: plugin?.color ?? CORE_COLOR[mr.status] };
}

const time = (iso: string | null | undefined): number => {
  const t = Date.parse(iso ?? '');
  return Number.isNaN(t) ? 0 : t;
};

/** A ordem da lista: os pendentes primeiro (pelo `order`), depois os finalizados; em cada parte, o mais recente em cima. */
export function compareMrs(a: MrEntry, b: MrEntry): number {
  if (a.pending !== b.pending) return a.pending ? -1 : 1;
  if (a.pending && a.order !== b.order) return a.order - b.order;
  return time(b.mr.updatedAt) - time(a.mr.updatedAt) || a.mr.id.localeCompare(b.mr.id);
}

/** A lista inteira, classificada e em ordem. `statusOf` é o ponto `mrStatus` dos plugins. */
export function buildEntries(mrs: readonly MergeRequestView[], statusOf: (mr: MergeRequestView) => PluginMrStatus | null): MrEntry[] {
  return mrs.map((mr) => classifyMr(mr, statusOf(mr))).sort(compareMrs);
}

// ---------------------------------------------------------------- filtros

/** "pending": abertos e pendentes de plugin (o padrão: os finalizados ficam ocultos). */
export const MR_STATUS_FILTERS = ['pending', 'open', 'merged', 'closed', 'all'] as const;
export type MrStatusFilter = (typeof MR_STATUS_FILTERS)[number];

export const MR_GROUPS = ['source', 'repo', 'status'] as const;
export type MrGroupBy = (typeof MR_GROUPS)[number];

export interface MrFilters {
  /** Busca no título, ref, repositório, projeto, branches, pessoas e cards ligados. */
  q: string;
  status: MrStatusFilter;
  /** "azure" | "gitlab" */
  source: string[];
  /** Chaves de repositório (`repoKey`). */
  repo: string[];
  role: string[];
  /** Ids dos filtros de plugin ligados ("<plugin>.<filtro>"). */
  plugin: string[];
  group: MrGroupBy;
}

export function defaultMrFilters(): MrFilters {
  return { q: '', status: 'pending', source: [], repo: [], role: [], plugin: [], group: 'source' };
}

/** Tira os filtros (o agrupamento é modo de ver: fica). */
export function clearMrFilters(f: MrFilters): MrFilters {
  return { ...defaultMrFilters(), group: f.group };
}

/** Quantos filtros estão ligados (a busca e o status fora do padrão contam um cada). */
export function activeMrFilterCount(f: MrFilters): number {
  return (f.q.trim() ? 1 : 0) + (f.status !== 'pending' ? 1 : 0) + f.source.length + f.repo.length + f.role.length + f.plugin.length;
}

export const repoKey = (mr: Pick<MergeRequestView, 'source' | 'repo'>): string => `${mr.source}:${mr.repo}`;
export const originKey = (mr: Pick<MergeRequestView, 'source' | 'origin'>): string => `${mr.source}:${mr.origin}`;

export function matchesStatus(entry: MrEntry, status: MrStatusFilter): boolean {
  switch (status) {
    case 'all':
      return true;
    case 'pending':
      return entry.pending;
    default:
      return entry.bucket === status;
  }
}

function haystack(entry: MrEntry): string {
  const { mr } = entry;
  return normalizeSearch(
    [mr.ref, mr.title, mr.repo, mr.project, mr.origin, mr.sourceBranch, mr.targetBranch, mr.author, entry.label, ...mr.reviewers.map((r) => r.name), ...mr.links.flatMap((l) => [l.ref, l.title])].join('\n'),
  );
}

/** Todas as palavras da busca aparecem no MR (sem diferenciar acentos nem maiúsculas). */
export function matchesSearch(entry: MrEntry, q: string): boolean {
  const words = normalizeSearch(q).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = haystack(entry);
  return words.every((w) => text.includes(w));
}

/** Um filtro de plugin como a aba usa (BoardPluginHost.mrFilters). */
export interface MrPluginFilter {
  id: string;
  match(mr: MergeRequestView): boolean;
}

export interface FilterSkip {
  status?: boolean;
  plugin?: boolean;
}

/** Os MRs que passam nos filtros. `skip` deixa o status ou os filtros de plugin de fora (para contadores). */
export function filterMrs(entries: readonly MrEntry[], f: MrFilters, pluginFilters: readonly MrPluginFilter[] = [], skip: FilterSkip = {}): MrEntry[] {
  const on = skip.plugin ? [] : pluginFilters.filter((p) => f.plugin.includes(p.id));
  return entries.filter((e) => {
    const { mr } = e;
    if (!skip.status && !matchesStatus(e, f.status)) return false;
    if (f.source.length && !f.source.includes(mr.source)) return false;
    if (f.repo.length && !f.repo.includes(repoKey(mr))) return false;
    if (f.role.length && !f.role.some((r) => (mr.roles as string[]).includes(r))) return false;
    if (!matchesSearch(e, f.q)) return false;
    return on.every((p) => p.match(mr));
  });
}

/**
 * O contador de cada filtro de plugin: quantos MRs ele mostraria com os outros filtros de agora (sem contar os outros
 * filtros de plugin), para o número bater com o que o clique mostra.
 */
export function pluginFilterCounts(entries: readonly MrEntry[], f: MrFilters, pluginFilters: readonly MrPluginFilter[]): Record<string, number> {
  const base = filterMrs(entries, f, pluginFilters, { plugin: true });
  return Object.fromEntries(pluginFilters.map((p) => [p.id, base.filter((e) => p.match(e.mr)).length]));
}

export interface MrOption {
  value: string;
  label: string;
}

export interface MrFilterOptions {
  source: MrOption[];
  /** Os repositórios, um grupo por fonte. */
  repo: { label: string; options: MrOption[] }[];
  role: MrOption[];
}

const SOURCES = MR_SOURCES;
const ROLES: readonly MrRole[] = ['author', 'reviewer', 'assignee'];

/** O meu papel no MR, como etiqueta. */
export function mrRoleLabel(role: MrRole | string): string {
  switch (role) {
    case 'author':
      return tr('autor');
    case 'reviewer':
      return tr('revisor');
    case 'assignee':
      return tr('atribuído');
    default:
      return role;
  }
}

/** O papel como opção de filtro. */
export function mrRoleFilterLabel(role: MrRole | string): string {
  switch (role) {
    case 'author':
      return tr('Sou o autor');
    case 'reviewer':
      return tr('Sou revisor');
    case 'assignee':
      return tr('Atribuído a mim');
    default:
      return role;
  }
}

/** As opções dos filtros, tiradas dos MRs de agora (com o número de MRs de cada uma). */
export function mrFilterOptions(mrs: readonly MergeRequestView[]): MrFilterOptions {
  const count = <K extends string>(key: (mr: MergeRequestView) => K[]): Map<K, number> => {
    const out = new Map<K, number>();
    for (const mr of mrs) for (const k of key(mr)) out.set(k, (out.get(k) ?? 0) + 1);
    return out;
  };
  const bySource = count((mr) => [mr.source]);
  const byRole = count((mr) => mr.roles);
  const repoGroups = SOURCES.map((source) => {
    const repos = new Map<string, { label: string; n: number }>();
    for (const mr of mrs) {
      if (mr.source !== source) continue;
      const key = repoKey(mr);
      const row = repos.get(key) ?? { label: mr.repo, n: 0 };
      row.n++;
      repos.set(key, row);
    }
    return {
      label: sourceLabel(source),
      options: [...repos].map(([value, r]) => ({ value, label: `${r.label} (${r.n})` })).sort((a, b) => a.label.localeCompare(b.label)),
    };
  }).filter((g) => g.options.length);
  return {
    source: SOURCES.filter((s) => bySource.has(s)).map((s) => ({ value: s, label: `${sourceLabel(s)} (${bySource.get(s)})` })),
    repo: repoGroups,
    role: ROLES.filter((r) => byRole.has(r)).map((r) => ({ value: r, label: `${mrRoleFilterLabel(r)} (${byRole.get(r)})` })),
  };
}

// ---------------------------------------------------------------- grupos

export interface MrGroup {
  key: string;
  title: string;
  /** A fonte do grupo, quando ele é de uma fonte só. */
  source: MrSource | null;
  /** A cor do contador (grupos por status). */
  color: BoardColor | null;
  entries: MrEntry[];
  /** Quantos dos mostrados estão abertos. */
  open: number;
  /** MRs do grupo que só o filtro de status escondeu (os "finalizados ocultos" do padrão). */
  hidden: number;
  /** O último sync da origem (grupos por fonte); null = nunca sincronizou ou não se aplica. */
  sync: MrSyncState | null;
}

const sourceOfKey = (key: string): MrSource => MR_SOURCES.find((s) => key.startsWith(`${s}:`)) ?? 'azure';

function bucketTitle(bucket: MrBucket): string {
  switch (bucket) {
    case 'open':
      return tr('Abertos');
    case 'waiting':
      return tr('Pendentes');
    case 'merged':
      return tr('Mergeados');
    default:
      return tr('Fechados');
  }
}

/**
 * Os grupos da lista. `shown` são os MRs que passaram em todos os filtros e `candidates` os que passaram em todos
 * menos o de status (para dizer quantos finalizados ficaram ocultos); as duas listas já vêm em ordem.
 *  - por fonte: um grupo por origem ("azure:<org>", "gitlab:<host>"), inclusive as que só aparecem em `syncs`
 *    (uma origem que falhou continua à mostra, com o erro);
 *  - por repositório e por status: só os grupos que têm MR à mostra. O grupo de status de um MR com status de plugin
 *    leva o texto do plugin.
 */
export function buildMrGroups(shown: readonly MrEntry[], candidates: readonly MrEntry[], groupBy: MrGroupBy, syncs: readonly MrSyncState[] = []): MrGroup[] {
  const groups = new Map<string, MrGroup>();
  const group = (key: string, make: () => Pick<MrGroup, 'title' | 'source' | 'color'>): MrGroup => {
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, ...make(), entries: [], open: 0, hidden: 0, sync: null }));
    return g;
  };
  const keyOf = (e: MrEntry): string => (groupBy === 'source' ? originKey(e.mr) : groupBy === 'repo' ? repoKey(e.mr) : e.plugin ? `p:${e.label}` : e.bucket);
  const make = (e: MrEntry) => (): Pick<MrGroup, 'title' | 'source' | 'color'> => {
    if (groupBy === 'source') return { title: sourceLabel(e.mr.source), source: e.mr.source, color: null };
    if (groupBy === 'repo') return { title: e.mr.repo, source: e.mr.source, color: null };
    return { title: e.plugin ? e.label : bucketTitle(e.bucket), source: null, color: e.color };
  };

  if (groupBy === 'source') {
    // As origens configuradas aparecem mesmo vazias.
    for (const s of syncs) group(s.origin, () => ({ title: sourceLabel(sourceOfKey(s.origin)), source: sourceOfKey(s.origin), color: null })).sync = s;
    for (const e of candidates) group(keyOf(e), make(e));
  }
  for (const e of shown) {
    const g = group(keyOf(e), make(e));
    g.entries.push(e);
    if (e.mr.status === 'open') g.open++;
  }
  const shownIds = new Set(shown.map((e) => e.mr.id));
  for (const e of candidates) {
    if (shownIds.has(e.mr.id)) continue;
    const g = groups.get(keyOf(e));
    if (g) g.hidden++;
  }

  const list = [...groups.values()];
  if (groupBy === 'source') {
    // Duas origens da mesma fonte (dois GitLabs): o nome da origem desempata.
    const perSource = new Map<string, number>();
    for (const g of list) perSource.set(g.source ?? '', (perSource.get(g.source ?? '') ?? 0) + 1);
    for (const g of list) if ((perSource.get(g.source ?? '') ?? 0) > 1) g.title = `${g.title} · ${g.key.slice(g.key.indexOf(':') + 1)}`;
    return list.sort((a, b) => SOURCES.indexOf(a.source ?? 'azure') - SOURCES.indexOf(b.source ?? 'azure') || a.key.localeCompare(b.key));
  }
  // Por repositório e por status: na ordem em que o primeiro MR de cada grupo aparece (pendentes em cima).
  return list;
}

// ---------------------------------------------------------------- resumo e selo

/**
 * Quantos MRs pedem atenção por causa de um plugin: o número do selo da aba. Vale o `attention` do status do plugin e,
 * quando ele não diz, o `pending`.
 */
export function attentionCount(entries: readonly MrEntry[]): number {
  return entries.filter((e) => e.plugin && (e.plugin.attention ?? e.plugin.pending)).length;
}

// ---------------------------------------------------------------- revisores e merge

export type VoteKind = 'approved' | 'rejected' | 'waiting' | 'other' | 'none';

/** O voto de um revisor (o texto vem da fonte: "aprovou", "aprovou com sugestões", "aguardando autor", "rejeitou"...). */
export function voteKind(vote: string | null | undefined): VoteKind {
  const v = normalizeSearch(vote ?? '');
  if (!v) return 'none';
  if (/^(aprov|approv)/.test(v)) return 'approved';
  if (/rejeit|reject|reprov/.test(v)) return 'rejected';
  if (/aguard|wait|pend/.test(v)) return 'waiting';
  return 'other';
}

export const VOTE_COLOR: Record<VoteKind, BoardColor> = { approved: 'green', rejected: 'red', waiting: 'gold', other: 'orange', none: 'gray' };

export interface ReviewSummary {
  total: number;
  approved: number;
  rejected: number;
  waiting: number;
  /** Algum revisor já votou (o GitLab não informa votos: fica só a contagem). */
  voted: boolean;
}

export function reviewSummary(reviewers: readonly MrReviewer[]): ReviewSummary {
  const kinds = reviewers.map((r) => voteKind(r.vote));
  const n = (k: VoteKind) => kinds.filter((x) => x === k).length;
  return { total: reviewers.length, approved: n('approved'), rejected: n('rejected'), waiting: n('waiting'), voted: kinds.some((k) => k !== 'none') };
}

/** A etiqueta de revisão do card: texto e cor; null sem revisores. */
export function reviewTag(reviewers: readonly MrReviewer[]): { text: string; color: BoardColor } | null {
  const s = reviewSummary(reviewers);
  if (!s.total) return null;
  if (s.rejected) return { text: s.rejected === 1 ? tr('1 revisor rejeitou') : tr('{0} revisores rejeitaram', [s.rejected]), color: 'red' };
  if (s.waiting) return { text: tr('revisão: aguardando o autor'), color: 'gold' };
  if (!s.voted) return { text: s.total === 1 ? tr('1 revisor') : tr('{0} revisores', [s.total]), color: 'gray' };
  return { text: tr('{0} de {1} aprovaram', [s.approved, s.total]), color: s.approved === s.total ? 'green' : 'gray' };
}

/** Um revisor por extenso: "Bruno Lima · aprovou · obrigatório". */
export function reviewerText(r: MrReviewer): string {
  return [r.name, r.vote, r.required ? tr('obrigatório') : ''].filter(Boolean).join(' · ');
}

export interface MergeStatusInfo {
  label: string;
  color: BoardColor;
  /** Vale mostrar no card de um MR aberto (o "pode mergear" e os estados neutros ficam só nos detalhes). */
  notable: boolean;
}

/**
 * O estado de merge que a fonte informa (`mergeStatus` do PR do Azure, `detailed_merge_status` do GitLab,
 * `mergeable_state` do GitHub), com as
 * palavras da tela. É o que a lista sabe de pipeline, conflitos, aprovações e discussões em aberto. Valor
 * desconhecido passa como veio.
 */
export function mergeStatusInfo(status: string | null | undefined): MergeStatusInfo | null {
  if (!status) return null;
  const info = (label: string, color: BoardColor, notable = true): MergeStatusInfo => ({ label, color, notable });
  switch (status.replace(/[\s_-]/g, '').toLowerCase()) {
    case 'mergeable':
    case 'succeeded':
    case 'clean':
    case 'hashooks':
      return info(tr('pode mergear'), 'green', false);
    case 'notopen':
      return info(tr('não está aberto'), 'gray', false);
    case 'notset':
    case 'unchecked':
    case 'checking':
    case 'preparing':
    case 'approvalssyncing':
    case 'queued':
    case 'unknown':
      return info(tr('conferindo o merge'), 'gray', false);
    case 'conflict':
    case 'conflicts':
    case 'dirty':
      return info(tr('com conflitos'), 'red');
    case 'needrebase':
      return info(tr('precisa de rebase'), 'orange');
    case 'behind':
      return info(tr('atrás do destino'), 'orange');
    case 'unstable':
      return info(tr('checagens falhando ou rodando'), 'orange');
    case 'cimustpass':
      return info(tr('pipeline precisa passar'), 'orange');
    case 'cistillrunning':
      return info(tr('pipeline rodando'), 'blue');
    case 'discussionsnotresolved':
      return info(tr('discussões em aberto'), 'orange');
    case 'notapproved':
      return info(tr('falta aprovação'), 'gold');
    case 'requestedchanges':
      return info(tr('mudanças pedidas'), 'orange');
    case 'draftstatus':
    case 'draft':
      return info(tr('rascunho'), 'gray', false);
    case 'blockedstatus':
    case 'blocked':
    case 'mergerequestblocked':
      return info(tr('bloqueado'), 'red');
    case 'externalstatuschecks':
    case 'commitsstatus':
      return info(tr('checagens pendentes'), 'orange');
    case 'rejectedbypolicy':
      return info(tr('barrado por política'), 'red');
    case 'failure':
      return info(tr('merge falhou'), 'red');
    default:
      return info(status, 'gray');
  }
}

// ---------------------------------------------------------------- sync por origem

/** As origens cujo último sync de MRs falhou, com o erro. */
export function failedSyncs(syncs: readonly MrSyncState[]): { origin: string; label: string; error: string }[] {
  return syncs
    .filter((s) => s.last.ok === false)
    .map((s) => ({ origin: s.origin, label: originLabel(s.origin), error: s.last.error ?? '' }));
}

/** "azure:acme" -> "Azure · acme"; "github:acme" -> "GitHub · acme". */
export function originLabel(origin: string): string {
  const i = origin.indexOf(':');
  if (i < 0) return origin;
  const source = origin.slice(0, i);
  const name = origin.slice(i + 1);
  return MR_SOURCES.includes(source as MrSource) ? `${sourceLabel(source as MrSource)} · ${name}` : origin;
}
