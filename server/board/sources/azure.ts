// Fork (Board): os cards do Azure DevOps, lidos com `az boards query` (WIQL) e normalizados. Quais campos dizem que
// um card é meu, e que papel cada um dá, vem de `azure.identityFields` no board.json.
import type { NormalizedItem, Role, SourceResult } from '../../../shared/board';
import { CliError } from '../cli';
import type { AzureConfig } from '../config';
import { asArr, asNum, asStr, isObj, type BoardCtx } from '../ctx';
import { isStoryType } from '../labels';
import type { StatusMapper } from '../status';

const BASE_FIELDS = [
  'System.Id',
  'System.Title',
  'System.State',
  'System.WorkItemType',
  'System.TeamProject',
  'System.AreaPath',
  'System.IterationPath',
  'System.ChangedDate',
  'System.CreatedDate',
  'System.CreatedBy',
  'System.AssignedTo',
  'System.Parent',
  'Microsoft.VSTS.Common.Priority',
  'System.Tags',
  // Texto longo (HTML), mostrado no modal de detalhes.
  'System.Description',
  'Microsoft.VSTS.Common.AcceptanceCriteria',
  'Microsoft.VSTS.TCM.ReproSteps',
];

// Tipo do work item -> prefixo da referência: "US#1234", "TASK#5678".
const TYPE_PREFIX: Record<string, string> = {
  'user story': 'US',
  'task': 'TASK',
  'bug': 'BUG',
  'issue': 'ISSUE',
  'epic': 'EPIC',
  'feature': 'FEAT',
  'product backlog item': 'PBI',
  'test case': 'TC',
  'impediment': 'IMP',
};

/**
 * O prefixo da referência de um tipo. `custom` é o `azure.typePrefixes` do board.json (os tipos próprios do time, com a
 * chave em minúsculas) e vale antes da tabela. Tipos fora das duas: as iniciais se o nome tem mais de uma palavra
 * ("Change Request" -> "CR"), senão a palavra ("Spike" -> "SPIKE").
 */
export function typePrefix(type: string, custom: Record<string, string> = {}): string {
  const key = type.trim().toLowerCase();
  // hasOwn: uma chave como "constructor" não pode cair no que todo objeto herda.
  const known = Object.hasOwn(custom, key) ? custom[key] : Object.hasOwn(TYPE_PREFIX, key) ? TYPE_PREFIX[key] : undefined;
  if (known) return known;
  const words = type.trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words.map((w) => w[0]).join('') : (words[0] ?? 'WI')).toUpperCase();
}

interface WorkItem {
  id: number;
  fields: Record<string, unknown>;
}

const REQUIRED_TEXT = ['System.Title', 'System.State', 'System.WorkItemType', 'System.TeamProject', 'System.ChangedDate', 'System.CreatedDate'];

/**
 * Confere o que o `az boards query` devolveu. Um item fora do formato derruba a consulta inteira: pular o item faria
 * o sync marcar o card como sumido.
 */
function parseWorkItems(data: unknown, args: string[]): WorkItem[] {
  const bad = (why: string): never => {
    throw new CliError(`az retornou JSON fora do formato esperado: ${why}`, 'az', args);
  };
  if (!Array.isArray(data)) bad('a consulta não devolveu uma lista');
  return asArr(data).map((wi, i) => {
    if (!isObj(wi) || typeof wi.id !== 'number' || !isObj(wi.fields)) return bad(`item ${i} sem id ou fields`);
    for (const field of REQUIRED_TEXT) {
      if (typeof wi.fields[field] !== 'string') bad(`work item ${wi.id} sem ${field}`);
    }
    return wi as unknown as WorkItem;
  });
}

/** Texto literal da WIQL: toda aspa simples dobrada. */
const wiqlString = (value: string): string => `'${value.replace(/'/g, "''")}'`;

const CHUNK = 100;
const chunks = <T>(list: T[]): T[][] => Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) => list.slice(i * CHUNK, i * CHUNK + CHUNK));

const sameIdentity = (identity: unknown, email: string): boolean => isObj(identity) && asStr(identity.uniqueName).toLowerCase() === email.toLowerCase();

const parentOf = (wi: WorkItem): number | null => asNum(wi.fields['System.Parent']);
const typeOf = (wi: WorkItem | undefined): string => asStr(wi?.fields['System.WorkItemType']);

function normalize(wi: WorkItem, cfg: AzureConfig, orgName: string, mapStatus: StatusMapper, roles: Role[], context: boolean): NormalizedItem {
  const f = wi.fields;
  const project = asStr(f['System.TeamProject']);
  const sourceState = asStr(f['System.State']);
  const type = asStr(f['System.WorkItemType']);
  const { status, mapped } = mapStatus('azure', sourceState);

  // "Projeto\Sprint 86" -> "Sprint 86"; só a raiz do projeto quer dizer sem sprint.
  const iterationPath = asStr(f['System.IterationPath']);
  const iteration = iterationPath && iterationPath !== project ? iterationPath.replace(`${project}\\`, '') : null;
  const parent = parentOf(wi);

  return {
    id: `ado:${wi.id}`,
    source: 'azure',
    origin: orgName,
    ref: `${typePrefix(type, cfg.typePrefixes)}#${wi.id}`,
    title: asStr(f['System.Title']),
    url: `${cfg.org.replace(/\/$/, '')}/${encodeURIComponent(project)}/_workitems/edit/${wi.id}`,
    project,
    projectShort: project,
    roles,
    context,
    parentId: parent ? `ado:${parent}` : null,
    repoFolder: null,
    repoFolderSource: null,
    type,
    sourceState,
    sourceStatus: status,
    sourceStatusMapped: mapped,
    priority: asNum(f['Microsoft.VSTS.Common.Priority']),
    tags: asStr(f['System.Tags'])
      .split(';')
      .map((t) => t.trim())
      .filter(Boolean),
    iteration,
    checklist: null,
    createdAt: asStr(f['System.CreatedDate']),
    updatedAt: asStr(f['System.ChangedDate']),
    raw: wi,
  };
}

/** "https://dev.azure.com/acme" -> "acme" */
export const azureOrgName = (org: string): string => {
  try {
    return decodeURIComponent(new URL(org).pathname.split('/').filter(Boolean)[0] ?? '') || org;
  } catch {
    return org;
  }
};

/**
 * Os meus (meu e-mail num campo de identidade ou no CreatedBy) -> as histórias que são pais deles -> todos os filhos
 * dessas histórias. Os pais e os filhos dos outros vêm só como contexto: o quadro mostra a história com os filhos
 * listados.
 */
export async function fetchAzure(ctx: BoardCtx, cfg: AzureConfig, doneWindowDays: number, mapStatus: StatusMapper): Promise<SourceResult> {
  const orgName = cfg.orgName || azureOrgName(cfg.org);
  const identityFields = cfg.identityFields.filter((f) => f.field !== 'System.CreatedBy');
  const fields = [...new Set([...BASE_FIELDS, ...cfg.identityFields.map((f) => f.field)])];
  const me = wiqlString(cfg.me.email);

  // Uma linha só: argumento de CLI não leva quebra de linha.
  const query = async (where: string): Promise<WorkItem[]> => {
    const args = [
      'boards', 'query', '--org', cfg.org, '--detect', 'false', '--output', 'json',
      '--wiql', `SELECT ${fields.map((f) => `[${f}]`).join(', ')} FROM WorkItems WHERE ${where} ORDER BY [System.ChangedDate] DESC`,
    ];
    return parseWorkItems(await ctx.cli.json('az', args, { timeoutMs: 90_000 }), args);
  };
  const byIds = async (ids: number[]): Promise<WorkItem[]> => (await Promise.all(chunks(ids).map((c) => query(`[System.Id] IN (${c.join(', ')})`)))).flat();

  const mineFields = [...new Set([...identityFields.map((f) => f.field), 'System.CreatedBy'])];
  const mineClause = `(${mineFields.map((f) => `[${f}] = ${me}`).join(' OR ')}) AND [System.State] <> 'Removed'`;
  // Os terminados só entram enquanto são recentes.
  let mine = await query(`${mineClause} AND ([System.State] NOT IN ('Closed', 'Done', 'Canceled', 'Cancelled') OR [System.ChangedDate] >= @Today - ${doneWindowDays})`);
  let note: string | undefined;
  if (mine.length > cfg.maxItems) {
    mine = await query(`${mineClause} AND [System.ChangedDate] >= @Today - ${cfg.recentDays}`);
    note = `mais de ${cfg.maxItems} cards: limitado aos alterados nos últimos ${cfg.recentDays} dias`;
  }

  const all = new Map<number, WorkItem>(mine.map((wi) => [wi.id, wi]));
  const parentIds = [...new Set(mine.flatMap((wi) => parentOf(wi) ?? []))].filter((id) => !all.has(id));
  for (const wi of await byIds(parentIds)) all.set(wi.id, wi);

  const storyIds = [...all.values()].filter((wi) => isStoryType(typeOf(wi))).map((wi) => wi.id);
  const children = (await Promise.all(chunks(storyIds).map((c) => query(`[System.Parent] IN (${c.join(', ')}) AND [System.State] <> 'Removed'`)))).flat();
  for (const wi of children) if (!all.has(wi.id)) all.set(wi.id, wi);

  // Papéis: meu e-mail num campo de identidade (o papel do campo), no CreatedBy ("author") ou, nas histórias, num filho.
  const roles = new Map<number, Role[]>();
  for (const wi of all.values()) {
    const r: Role[] = [];
    for (const f of identityFields) {
      if (sameIdentity(wi.fields[f.field], cfg.me.email)) r.push(f.role);
    }
    if (sameIdentity(wi.fields['System.CreatedBy'], cfg.me.email)) r.push('author');
    roles.set(wi.id, [...new Set(r)]);
  }
  // No quadro: o que a consulta principal trouxe, mais as histórias de que eles pendem (papel "child"). O resto é
  // contexto.
  const onBoard = new Set(mine.map((wi) => wi.id));
  for (const wi of mine) {
    const parent = parentOf(wi);
    const mineHere = roles.get(wi.id)!.some((r) => r !== 'author');
    if (parent && mineHere && isStoryType(typeOf(all.get(parent)))) {
      const parentRoles = roles.get(parent)!;
      if (!parentRoles.includes('child')) parentRoles.push('child');
      onBoard.add(parent);
    }
  }

  return {
    source: 'azure',
    origin: orgName,
    items: [...all.values()].map((wi) => normalize(wi, cfg, orgName, mapStatus, roles.get(wi.id)!, !onBoard.has(wi.id))),
    ...(note ? { note } : {}),
  };
}
