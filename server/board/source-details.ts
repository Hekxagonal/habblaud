// Fork (Board): os detalhes de um card direto da fonte (CLIs só de leitura; o Jira por HTTPS, só GET): descrição, comentários e vínculos. Ficam
// guardados em item_source_cache (server/board/source-cache.ts) e só são lidos de novo quando o card muda lá. Usado por
// GET /api/board/cards/find (sessões de agente, a Iris) e GET /api/board/items/:id/source (o modal).
import type { SourceComment, SourceLink } from '../../shared/board';
import type { ItemRow } from './cards';
import type { JiraConfig } from './config';
import { asArr, asNum, asObj, asStr, isObj, type BoardCtx } from './ctx';
import { jiraReader } from './jira-http';
import { looksLikeHtml } from './rich-text';
import { jiraDate } from './sources/jira';

export interface SourceDetails {
  title: string;
  state: string;
  type: string;
  assignedTo: string | null;
  url: string;
  /** A data de mudança desta cópia na própria fonte (Azure System.ChangedDate, GitLab updated_at). */
  changedAt: string;
  sections: { title: string; text: string }[];
  comments: SourceComment[];
  links: SourceLink[];
  note?: string;
}

const ENTITIES: Record<string, string> = { '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };

const decodeEntities = (text: string): string => text.replace(/&[a-z#0-9]+;/gi, (e) => ENTITIES[e.toLowerCase()] ?? e);

/**
 * Texto rico do Azure DevOps -> texto simples (mantém as quebras de linha e os marcadores de lista). Os campos em
 * Markdown continuam em Markdown: só as entidades ("&gt;") e o `<br>` solto (células de tabela) são limpos. `isHtml`: a
 * fonte diz que é HTML (os comentários muitas vezes só têm tags soltas, que o looksLikeHtml não toma por HTML).
 */
export function htmlToText(html: string, isHtml = looksLikeHtml(html)): string {
  if (!isHtml) return decodeEntities(html.replace(/<br\s*\/?>/gi, ' ')).trim();
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|h\d|tr|li|ul|ol|table)>/gi, '\n')
    .replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, '[imagem: $1]')
    .replace(/<a[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi, '$2 ($1)')
    .replace(/<[^>]+>/g, '')
    .replace(/&[a-z#0-9]+;/gi, (e) => decodeEntities(e))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Os detalhes como os agentes recebem (GET /cards/find): os comentários em texto simples. */
export interface AgentDetails extends Omit<SourceDetails, 'comments'> {
  comments: { author: string; at: string; text: string }[];
}

export function detailsForAgents(details: SourceDetails): AgentDetails {
  return {
    ...details,
    comments: details.comments.map((c) => ({
      author: c.author,
      at: c.at,
      text: c.format === 'html' ? htmlToText(c.content, true) : c.content.trim(),
    })),
  };
}

/** A fonte respondeu algo que não é o que se espera dela (no lugar do erro de schema do zod). */
const unexpected = (what: string): Error => new Error(`resposta inesperada da fonte (${what})`);

// --- Azure DevOps ----------------------------------------------------------------------------------------------------

const AZURE_SECTIONS: [field: string, title: string][] = [
  ['System.Description', 'Descrição'],
  ['Microsoft.VSTS.Common.AcceptanceCriteria', 'Critérios de aceite'],
  ['Microsoft.VSTS.TCM.ReproSteps', 'Passos para reproduzir'],
];

// Tipos de vínculo entre work items, nas palavras da tela do Azure DevOps.
const AZURE_REL: Record<string, string> = {
  'System.LinkTypes.Hierarchy-Reverse': 'Pai',
  'System.LinkTypes.Hierarchy-Forward': 'Filho',
  'System.LinkTypes.Related': 'Relacionado',
  'System.LinkTypes.Dependency-Forward': 'Sucessor',
  'System.LinkTypes.Dependency-Reverse': 'Predecessor',
  'System.LinkTypes.Duplicate-Forward': 'Duplicata',
  'System.LinkTypes.Duplicate-Reverse': 'Duplicata de',
  'Microsoft.VSTS.Common.TestedBy-Forward': 'Testado por',
  'Microsoft.VSTS.Common.TestedBy-Reverse': 'Testa',
  'Microsoft.VSTS.Common.Affects-Forward': 'Afeta',
  'Microsoft.VSTS.Common.Affects-Reverse': 'Afetado por',
};

const ARTIFACT_LABEL: Record<string, string> = {
  'pull request': 'Pull request',
  'fixed in commit': 'Commit',
  branch: 'Branch',
  build: 'Build',
  'found in build': 'Build',
  'integrated in build': 'Build',
  'wiki page': 'Página da wiki',
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

interface AzureRelation {
  rel: string;
  url: string;
  name: string;
  comment: string;
}

interface AzureWorkItem {
  fields: Record<string, unknown>;
  relations: AzureRelation[];
}

function parseWorkItem(raw: unknown): AzureWorkItem {
  if (!isObj(raw) || !isObj(raw.fields)) throw unexpected('work item');
  const relations = asArr(raw.relations).flatMap((r): AzureRelation[] => {
    if (!isObj(r) || typeof r.rel !== 'string' || typeof r.url !== 'string') return [];
    const attributes = asObj(r.attributes);
    return [{ rel: r.rel, url: r.url, name: str(attributes.name), comment: str(attributes.comment) }];
  });
  return { fields: raw.fields, relations };
}

interface AzureComments {
  total: number;
  comments: { text: string; format: string; createdDate: string; isDeleted: boolean; author: string | null }[];
}

function parseAzureComments(raw: unknown): AzureComments {
  if (!isObj(raw) || !Array.isArray(raw.comments)) throw unexpected('comentários');
  const comments = raw.comments.flatMap((c): AzureComments['comments'] => {
    if (!isObj(c) || typeof c.createdDate !== 'string') return [];
    const author = asObj(c.createdBy).displayName;
    return [
      {
        text: str(c.text),
        format: str(c.format),
        createdDate: c.createdDate,
        isDeleted: c.isDeleted === true,
        author: typeof author === 'string' ? author : null,
      },
    ];
  });
  return { total: asNum(raw.totalCount) ?? raw.comments.length, comments };
}

// vstfs:///Git/{PullRequestId|Commit|Ref}/{projectId}%2F{repoId}%2F{resto}
function gitArtifact(url: string): { kind: string; repoId: string; rest: string } | null {
  const m = url.match(/^vstfs:\/\/\/Git\/([^/]+)\/(.+)$/i);
  if (!m) return null;
  let decoded = m[2]!;
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    return null;
  }
  const parts = decoded.split('/');
  if (parts.length < 3) return null;
  return { kind: m[1]!.toLowerCase(), repoId: parts[1]!.toLowerCase(), rest: parts.slice(2).join('/') };
}

interface LinkedItem {
  id: string;
  title: string;
  type: string;
  state: string;
  stored: boolean;
}

const placeholders = (n: number): string => Array(n).fill('?').join(', ');

async function azureLinks(ctx: BoardCtx, org: string, orgName: string, wi: AzureWorkItem): Promise<SourceLink[]> {
  const relations = wi.relations;
  const orgUrl = org.replace(/\/$/, '');
  const workItemId = (url: string) => Number(url.match(/workItems\/(\d+)$/i)?.[1]);

  // Work items vinculados: os títulos saem dos cards guardados aqui; o resto, numa consulta só.
  const linkedIds = [...new Set(relations.map((r) => workItemId(r.url)).filter((id) => Number.isFinite(id)))];
  const known = new Map<number, LinkedItem>();
  if (linkedIds.length) {
    const rows = ctx.db.all<{ id: string; title: string; type: string; state: string }>(
      `SELECT id, title, type, source_state AS state FROM items WHERE id IN (${placeholders(linkedIds.length)})`,
      ...linkedIds.map((id) => `ado:${id}`),
    );
    for (const r of rows) known.set(Number(r.id.slice(4)), { ...r, stored: true });
  }
  const missing = linkedIds.filter((id) => !known.has(id));
  if (missing.length) {
    try {
      const found = await ctx.cli.json(
        'az',
        [
          'boards', 'query', '--org', org, '--detect', 'false', '--output', 'json',
          '--wiql', `SELECT [System.Id], [System.Title], [System.WorkItemType], [System.State] FROM WorkItems WHERE [System.Id] IN (${missing.join(', ')})`,
        ],
        { timeoutMs: 90_000 },
      );
      for (const w of asArr(found)) {
        const id = asNum(asObj(w).id);
        if (id === null) continue;
        const fields = asObj(asObj(w).fields);
        known.set(id, {
          id: `ado:${id}`,
          title: str(fields['System.Title']),
          type: str(fields['System.WorkItemType']),
          state: str(fields['System.State']),
          stored: false,
        });
      }
    } catch {
      // os títulos são um agrado: os vínculos saem mesmo assim, com os números
    }
  }

  const repoIds = [...new Set(relations.map((r) => gitArtifact(r.url)?.repoId).filter((x): x is string => !!x))];
  const repoById = new Map(
    repoIds.length
      ? ctx.db
          .all<{ id: string; project: string; name: string }>(`SELECT id, project, name FROM azure_repos WHERE id IN (${placeholders(repoIds.length)})`, ...repoIds)
          .map((r) => [r.id, r] as const)
      : [],
  );

  return relations.flatMap((r): SourceLink[] => {
    const name = r.name;
    if (r.rel === 'AttachedFile') {
      return [{ group: 'file', label: 'Anexo', ref: null, title: name || 'arquivo', state: null, url: r.url, itemId: null }];
    }
    if (r.rel === 'Hyperlink') {
      return [{ group: 'web', label: 'Link', ref: null, title: r.comment || r.url, state: null, url: r.url, itemId: null }];
    }
    if (r.rel === 'ArtifactLink') {
      const label = ARTIFACT_LABEL[name.toLowerCase()] ?? (name || 'Artefato');
      const art = gitArtifact(r.url);
      const repo = art ? repoById.get(art.repoId) : undefined;
      const repoUrl = repo ? `${orgUrl}/${encodeURIComponent(repo.project)}/_git/${encodeURIComponent(repo.name)}` : null;
      const code = (ref: string | null, url: string | null, extra: Partial<SourceLink> = {}): SourceLink[] => [
        { group: 'code', label, ref, title: null, state: null, url, itemId: null, ...extra },
      ];
      if (!art) return code(null, null);
      if (art.kind === 'pullrequestid') {
        const pr = ctx.db.get<{ title: string; status: string }>('SELECT title, status FROM merge_requests WHERE id = ?', `azure:${orgName}:${art.rest}`);
        return code(`${repo?.name ?? 'PR'}!${art.rest}`, repoUrl && `${repoUrl}/pullrequest/${art.rest}`, {
          title: pr?.title ?? null,
          state: pr?.status ?? null,
        });
      }
      if (art.kind === 'commit') return code(`${repo?.name ?? 'commit'}@${art.rest.slice(0, 8)}`, repoUrl && `${repoUrl}/commit/${art.rest}`);
      if (art.kind === 'ref') {
        const branch = art.rest.replace(/^GB/, '');
        return code(`${repo?.name ?? 'branch'}:${branch}`, repoUrl && `${repoUrl}?version=GB${encodeURIComponent(branch)}`);
      }
      return code(null, null);
    }
    const id = workItemId(r.url);
    if (!Number.isFinite(id)) return [];
    const w = known.get(id);
    return [
      {
        group: 'item',
        label: AZURE_REL[r.rel] ?? (name || r.rel),
        ref: `#${id}`,
        title: w ? `${w.type ? `${w.type}: ` : ''}${w.title}` : null,
        state: w?.state || null,
        url: `${orgUrl}/_workitems/edit/${id}`,
        itemId: w?.stored ? w.id : null,
      },
    ];
  });
}

// `project` (o do card guardado) deixa os comentários serem lidos junto com o work item: cada chamada do az pode levar
// dezenas de segundos, então uma não espera a outra.
async function azureDetails(ctx: BoardCtx, workItemId: string, webUrl: string, project?: string): Promise<SourceDetails> {
  const azure = ctx.config().azure;
  if (!azure) throw new Error('Azure DevOps não configurado');
  const readComments = async (inProject: string): Promise<AzureComments> =>
    parseAzureComments(
      await ctx.cli.json(
        'az',
        [
          'devops', 'invoke', '--org', azure.org, '--detect', 'false', '--output', 'json',
          '--http-method', 'GET', '--area', 'wit', '--resource', 'comments', '--api-version', '7.1-preview',
          '--route-parameters', `project=${inProject}`, `workItemId=${workItemId}`,
        ],
        { timeoutMs: 90_000 },
      ),
    );
  const early = project ? readComments(project) : null;
  early?.catch(() => {}); // esperado mais abaixo; isto só evita que uma falha fique sem tratamento enquanto isso
  const wi = parseWorkItem(
    await ctx.cli.json(
      'az',
      ['boards', 'work-item', 'show', '--id', workItemId, '--expand', 'relations', '--org', azure.org, '--detect', 'false', '--output', 'json'],
      { timeoutMs: 90_000 },
    ),
  );
  const f = wi.fields;
  const [comments, links] = await Promise.all([early ?? readComments(str(f['System.TeamProject'])), azureLinks(ctx, azure.org, azure.orgName, wi)]);
  const assigned = asObj(f['System.AssignedTo']).displayName;
  const kept = comments.comments
    .filter((c) => !c.isDeleted && c.text.trim())
    .map(
      (c): SourceComment => ({
        author: c.author ?? '?',
        at: c.createdDate,
        format: c.format.toLowerCase() === 'markdown' ? 'markdown' : 'html',
        content: c.text,
      }),
    )
    .sort((a, b) => a.at.localeCompare(b.at));
  return {
    title: str(f['System.Title']),
    state: str(f['System.State']),
    type: str(f['System.WorkItemType']),
    assignedTo: typeof assigned === 'string' ? assigned : null,
    url: webUrl,
    changedAt: str(f['System.ChangedDate']),
    sections: AZURE_SECTIONS.flatMap(([field, title]) => (str(f[field]).trim() ? [{ title, text: htmlToText(str(f[field])) }] : [])),
    comments: kept,
    links,
    ...(comments.total > comments.comments.length && {
      note: `Só os ${comments.comments.length} comentários mais recentes de ${comments.total}; o resto está no link.`,
    }),
  };
}

// --- GitLab ----------------------------------------------------------------------------------------------------------

interface GitlabLinked {
  id: number;
  title: string;
  state: string;
  webUrl: string;
  linkType: string;
  fullRef: string | undefined;
}

function parseGitlabLinked(raw: unknown): GitlabLinked[] {
  if (!Array.isArray(raw)) throw unexpected('vínculos');
  return raw.flatMap((i): GitlabLinked[] => {
    if (!isObj(i) || typeof i.id !== 'number' || typeof i.title !== 'string') return [];
    const full = asObj(i.references).full;
    return [{ id: i.id, title: i.title, state: str(i.state), webUrl: str(i.web_url), linkType: str(i.link_type), fullRef: typeof full === 'string' ? full : undefined }];
  });
}

const GITLAB_LINK: Record<string, string> = { relates_to: 'Relacionado', blocks: 'Bloqueia', is_blocked_by: 'Bloqueado por' };

async function gitlabDetails(ctx: BoardCtx, host: string, projectPath: string, iid: string): Promise<SourceDetails> {
  const base = `projects/${encodeURIComponent(projectPath)}/issues/${iid}`;
  const api = (endpoint: string): Promise<unknown> => ctx.cli.json('glab', ['api', '--hostname', host, endpoint]);
  const [issueRaw, notesRaw, linked, mrs] = await Promise.all([
    api(base),
    api(`${base}/notes?sort=asc&per_page=100`),
    // Os vínculos são um agrado: um GitLab antigo sem estas rotas ainda entrega o resto.
    api(`${base}/links`).then(parseGitlabLinked).catch((): GitlabLinked[] => []),
    api(`${base}/related_merge_requests?per_page=50`).then(parseGitlabLinked).catch((): GitlabLinked[] => []),
  ]);
  if (!isObj(issueRaw) || typeof issueRaw.title !== 'string' || typeof issueRaw.state !== 'string') throw unexpected('issue');
  if (!Array.isArray(notesRaw)) throw unexpected('notas');
  const issue = issueRaw;

  const short = (full: string | undefined): string | null => full?.split('/').pop() ?? null; // "group/sub/frontend#948" -> "frontend#948"
  const linkedIds = linked.map((i) => `gitlab:${host}:${i.id}`);
  const stored = new Set(
    linkedIds.length ? ctx.db.all<{ id: string }>(`SELECT id FROM items WHERE id IN (${placeholders(linkedIds.length)})`, ...linkedIds).map((r) => r.id) : [],
  );
  // O estado é a scoped label de status do host (board.json `statusLabelPrefix`, ex.: "Development::"), se houver.
  const prefix = ctx.config().gitlab.find((h) => h.host === host.toLowerCase())?.statusLabelPrefix?.toLowerCase();
  const labels = asArr(issue.labels).filter((l): l is string => typeof l === 'string');
  const status = prefix ? labels.find((l) => l.toLowerCase().startsWith(prefix)) : undefined;
  const description = str(issue.description).trim();
  const assignees = asArr(issue.assignees)
    .map((a) => asObj(a).name)
    .filter((n): n is string => typeof n === 'string');
  return {
    title: issue.title as string,
    state: issue.state === 'closed' ? 'closed' : (status ?? (issue.state as string)),
    type: asStr(issue.issue_type, 'issue') || 'issue',
    assignedTo: assignees.join(', ') || null,
    url: str(issue.web_url),
    changedAt: str(issue.updated_at),
    sections: description ? [{ title: 'Descrição', text: description }] : [],
    comments: notesRaw.flatMap((n): SourceComment[] => {
      if (!isObj(n) || n.system === true || !str(n.body).trim()) return [];
      return [{ author: asStr(asObj(n.author).name, '?'), at: str(n.created_at), format: 'markdown', content: str(n.body) }];
    }),
    links: [
      ...linked.map(
        (i): SourceLink => ({
          group: 'item',
          label: GITLAB_LINK[i.linkType] ?? 'Relacionado',
          ref: short(i.fullRef),
          title: i.title,
          state: i.state,
          url: i.webUrl,
          itemId: stored.has(`gitlab:${host}:${i.id}`) ? `gitlab:${host}:${i.id}` : null,
        }),
      ),
      ...mrs.map(
        (m): SourceLink => ({
          group: 'code',
          label: 'Merge request',
          ref: short(m.fullRef),
          title: m.title,
          state: m.state,
          url: m.webUrl,
          itemId: null,
        }),
      ),
    ],
  };
}

// --- Jira ---------------------------------------------------------------------------------------------------------------

const jiraJsonDate = (v: unknown): string => (typeof v === 'string' ? (jiraDate(v) ?? v) : '');

/** Uma task do Jira pela chave ("SCRUM-12"), no site `cfg`: descrição e comentários (em HTML), pai, subtasks e vínculos. */
async function jiraDetails(ctx: BoardCtx, cfg: JiraConfig, key: string): Promise<SourceDetails> {
  if (!/^[A-Z][A-Z0-9_]*-\d+$/i.test(key)) throw new Error(`chave do Jira inválida: ${key}`);
  const reader = jiraReader(ctx, cfg);
  const [issueRaw, commentsRaw] = await Promise.all([
    reader.get(`/issue/${key}`, { fields: 'summary,status,issuetype,assignee,updated,description,issuelinks,subtasks,parent', expand: 'renderedFields' }),
    reader.get(`/issue/${key}/comment`, { expand: 'renderedBody', orderBy: 'created', maxResults: 100 }),
  ]);
  if (!isObj(issueRaw) || typeof issueRaw.id !== 'string' || !isObj(issueRaw.fields)) throw unexpected('issue do Jira');
  if (!isObj(commentsRaw) || !Array.isArray(commentsRaw.comments)) throw unexpected('comentários do Jira');
  const f = issueRaw.fields;
  const issueKey = asStr(issueRaw.key, key);
  const rendered = asObj(issueRaw.renderedFields);
  const description = typeof rendered.description === 'string' ? htmlToText(rendered.description, true) : '';
  const idOf = (id: unknown) => `jira:${cfg.name}:${asStr(id)}`;

  type Linked = { id: string; key: string; title: string | null; state: string | null; label: string };
  const linked: Linked[] = [];
  const add = (issue: unknown, label: string) => {
    if (!isObj(issue) || typeof issue.key !== 'string') return;
    const lf = asObj(issue.fields);
    linked.push({ id: idOf(issue.id), key: issue.key, title: asStr(lf.summary) || null, state: asStr(asObj(lf.status).name) || null, label });
  };
  add(f.parent, 'Pai');
  for (const sub of asArr(f.subtasks)) add(sub, 'Subtask');
  for (const l of asArr(f.issuelinks).filter(isObj)) {
    const type = asObj(l.type);
    if (l.outwardIssue) add(l.outwardIssue, asStr(type.outward) || asStr(type.name) || 'Relacionado');
    if (l.inwardIssue) add(l.inwardIssue, asStr(type.inward) || asStr(type.name) || 'Relacionado');
  }
  const ids = linked.map((l) => l.id);
  const stored = new Set(ids.length ? ctx.db.all<{ id: string }>(`SELECT id FROM items WHERE id IN (${placeholders(ids.length)})`, ...ids).map((r) => r.id) : []);

  return {
    title: asStr(f.summary),
    state: asStr(asObj(f.status).name),
    type: asStr(asObj(f.issuetype).name, 'Task') || 'Task',
    assignedTo: asStr(asObj(f.assignee).displayName) || null,
    url: `https://${cfg.site}/browse/${issueKey}`,
    changedAt: jiraJsonDate(f.updated),
    sections: description ? [{ title: 'Descrição', text: description }] : [],
    comments: commentsRaw.comments.flatMap((c): SourceComment[] => {
      if (!isObj(c)) return [];
      const body = typeof c.renderedBody === 'string' ? c.renderedBody : '';
      if (!body.trim()) return [];
      return [{ author: asStr(asObj(c.author).displayName, '?'), at: jiraJsonDate(c.created), format: 'html', content: body }];
    }),
    links: linked.map(
      (l): SourceLink => ({
        group: 'item',
        label: l.label,
        ref: l.key,
        title: l.title,
        state: l.state,
        url: `https://${cfg.site}/browse/${l.key}`,
        itemId: stored.has(l.id) ? l.id : null,
      }),
    ),
  };
}

/** Card do banco -> detalhes lidos agora. Os cards locais não têm o que buscar. */
export async function fetchSourceDetails(ctx: BoardCtx, item: ItemRow): Promise<SourceDetails | null> {
  if (item.source === 'azure') return azureDetails(ctx, item.id.replace(/^ado:/, ''), item.url, item.project);
  if (item.source === 'gitlab') {
    const iid = item.ref.split('#').pop()!;
    return gitlabDetails(ctx, item.origin, item.project, iid);
  }
  if (item.source === 'jira') {
    const cfg = ctx.config().jira.find((j) => j.name === item.origin);
    if (!cfg) throw new Error(`o site do Jira "${item.origin}" não está mais no board.json`);
    return jiraDetails(ctx, cfg, item.ref);
  }
  return null;
}

/** O endereço de um card que não está no banco (não é meu, por exemplo). */
export async function fetchDetailsByUrl(ctx: BoardCtx, url: string): Promise<SourceDetails | null> {
  const azure = url.match(/_workitems\/edit\/(\d+)/i);
  if (azure) return azureDetails(ctx, azure[1]!, url);
  const gitlab = url.match(/^https?:\/\/([^/]+)\/(.+?)\/-\/(?:issues|work_items)\/(\d+)/i);
  if (gitlab) return gitlabDetails(ctx, gitlab[1]!.toLowerCase(), decodeURIComponent(gitlab[2]!), gitlab[3]!);
  // Jira: só os sites do board.json (o token é deles).
  const jira = url.match(/^https?:\/\/([^/?#]+).*?(?:\/browse\/|[?&]selectedIssue=)([A-Z][A-Z0-9_]*-\d+)/i);
  const jiraCfg = jira && ctx.config().jira.find((j) => j.site === jira[1]!.toLowerCase());
  if (jira && jiraCfg) return jiraDetails(ctx, jiraCfg, jira[2]!.toUpperCase());
  return null;
}
