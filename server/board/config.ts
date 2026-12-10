// Fork (Board): a configuração do quadro, <dataDir>/board.json. É onde fica tudo o que é de quem usa: a organização do
// Azure DevOps, os hosts do GitLab, os sites do Jira, os repositórios do GitHub, as identidades, os campos e rótulos
// próprios do time e os plugins ligados. O arquivo é local e nunca entra no repositório (docs/board.md tem um exemplo sem dados de ninguém). Segredo
// nenhum fica aqui: o token do Jira vem do .env (server/board/env.ts).
//
// Sem o arquivo, o quadro abre só com os cards locais.
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface IdentityField {
  /** Campo do Azure DevOps: "System.AssignedTo", "Custom.Frontend"... */
  field: string;
  /** Papel que o card ganha quando meu nome está nesse campo: "assignee", "frontend"... */
  role: string;
  /** Rótulo do papel na tela (padrão: o papel). */
  label?: string;
}

export interface AzureConfig {
  /** "https://dev.azure.com/<organizacao>" */
  org: string;
  /** O nome curto da organização (o último pedaço de `org`). */
  orgName: string;
  me: { name: string; user: string; email: string };
  identityFields: IdentityField[];
  /** Acima disso, o sync fica só com o que mudou nos últimos `recentDays` dias. */
  maxItems: number;
  recentDays: number;
  /** Estados de filho que o card da história não lista (em minúsculas). */
  hiddenChildStates: string[];
  /**
   * Prefixo da referência dos tipos de work item próprios do time: {"change request": "CHG"} faz "CHG#1234". A chave é
   * o nome do tipo em minúsculas. Vale antes da tabela que já vem com o quadro (sources/azure.ts `typePrefix`).
   */
  typePrefixes: Record<string, string>;
}

export interface GitlabHostConfig {
  host: string;
  me: { name: string; userId: number; username: string; email: string };
  /** Prefixo da scoped label que dá o status ("Development::"). Sem ele, aberto = a fazer e fechado = concluído. */
  statusLabelPrefix: string | null;
  /** Prefixo da scoped label de prioridade ("prioridade::") e o valor de cada uma (1 alta … 4 baixa). */
  priorityLabelPrefix: string | null;
  priorityLabels: Record<string, number>;
}

/**
 * Um site do Jira Cloud. O token e o cloudId não ficam aqui: vêm do ambiente ou do .env da pasta do Habblaud, nas chaves
 * `BOARD_JIRA_<NOME>_TOKEN` e `BOARD_JIRA_<NOME>_CLOUD_ID` (server/board/env.ts).
 */
export interface JiraConfig {
  /** "runica": dá o `origin` dos cards, o id ("jira:runica:10042") e o nome das chaves do .env. */
  name: string;
  /** "runicadigital.atlassian.net" (o endereço dos links). */
  site: string;
  /** O e-mail da conta dona do token (autenticação Basic com o token). */
  authEmail: string;
  /** Quem sou eu no Jira, para os papéis: o accountId ou o e-mail (o accountId é achado pela busca de usuários). */
  me: { email: string | null; accountId: string | null };
  /** As chaves dos espaços lidos ("SCRUM"). */
  projects: string[];
  /** "project": todas as tasks dos espaços (padrão); "mine": só as em que sou responsável ou relator. */
  scope: 'project' | 'mine';
  /** Prioridade do Jira (nome em minúsculas) -> 1 alta … 4 baixa. */
  priorityMap: Record<string, number>;
  /** O campo de sprint ("customfield_10020"); null = achado pela lista de campos. */
  sprintField: string | null;
  /** Projeto da etiqueta `Função:Projeto` -> pasta (relativa ao reposRoot), quando o nome da pasta não é o do projeto. */
  repoLabels: Record<string, string>;
  /** Teto de tasks por sync. */
  maxIssues: number;
}

/**
 * Uma conta ou organização do GitHub (github.com) e os repositórios dela cujos PRs entram na aba de MRs. Quem lê é o
 * `gh` desta máquina, com a conta que estiver logada nele.
 */
export interface GithubConfig {
  /** "runica": o nome da entrada (para as mensagens e as chaves do .env). */
  name: string;
  /** A conta ou organização dona dos repositórios ("acme"). É o `origin` dos PRs. */
  owner: string;
  /** Quem sou eu no GitHub, para os papéis (autor, revisor, atribuído). */
  me: { login: string };
  /** Os repositórios lidos, só o nome ("loja-web"). */
  repos: string[];
  /** O `name` do site do Jira cujas chaves ("LOJA-12") os PRs citam; null = os PRs não se ligam a cards. */
  jira: string | null;
}

export interface BoardConfig {
  azure?: AzureConfig;
  gitlab: GitlabHostConfig[];
  jira: JiraConfig[];
  github: GithubConfig[];
  /** Concluídos há mais de N dias saem do quadro. */
  doneWindowDays: number;
  /** A tela de MRs mostra os com atividade nos últimos N dias. */
  mergeRequestDays: number;
  /** Pasta com os checkouts locais; cada card ganha a pasta onde o código dele está. */
  reposRoot: string | null;
  /** Checkouts fora de `reposRoot` (caminhos absolutos). */
  extraRepos: string[];
  reposScanDepth: number;
  /** Seções dos plugins: {"<id>": {"enabled": true, ...}}. */
  plugins: Record<string, { enabled: boolean; config: Record<string, unknown> }>;
}

export const DEFAULT_IDENTITY_FIELDS: IdentityField[] = [{ field: 'System.AssignedTo', role: 'assignee' }];
export const DEFAULT_HIDDEN_CHILD_STATES = ['closed', 'done', 'removed'];
export const DEFAULT_PRIORITY_LABELS: Record<string, number> = { critical: 1, high: 2, medium: 3, low: 4 };

/** O prefixo de referência de um tipo de work item (`azure.typePrefixes`). */
export const TYPE_PREFIX_RE = /^[A-Z][A-Z0-9]{0,11}$/;

export class BoardConfigError extends Error {}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function str(v: unknown, where: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new BoardConfigError(`board.json: ${where} tem que ser um texto`);
  return v.trim();
}
function optStr(v: unknown, where: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  return str(v, where);
}
function posInt(v: unknown, fallback: number, where: string, max = 100_000): number {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) throw new BoardConfigError(`board.json: ${where} tem que ser um inteiro de 1 a ${max}`);
  return v;
}

function parseAzure(raw: unknown): AzureConfig | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isObj(raw)) throw new BoardConfigError('board.json: azure tem que ser um objeto');
  const org = str(raw.org, 'azure.org').replace(/\/+$/, '');
  let orgName: string;
  try {
    orgName = decodeURIComponent(new URL(org).pathname.split('/').filter(Boolean)[0] ?? '');
  } catch {
    throw new BoardConfigError('board.json: azure.org tem que ser um endereço (https://dev.azure.com/<organizacao>)');
  }
  if (!orgName) throw new BoardConfigError('board.json: azure.org sem o nome da organização');
  if (!isObj(raw.me)) throw new BoardConfigError('board.json: azure.me tem que ser um objeto {name, user, email}');
  const me = { name: str(raw.me.name, 'azure.me.name'), user: str(raw.me.user, 'azure.me.user'), email: str(raw.me.email, 'azure.me.email') };

  let identityFields = DEFAULT_IDENTITY_FIELDS;
  if (raw.identityFields !== undefined) {
    if (!Array.isArray(raw.identityFields)) throw new BoardConfigError('board.json: azure.identityFields tem que ser uma lista');
    identityFields = raw.identityFields.map((f, i) => {
      // Aceita só o nome do campo: o papel sai do último pedaço ("Custom.Frontend" -> "frontend").
      if (typeof f === 'string') return { field: f, role: f === 'System.AssignedTo' ? 'assignee' : (f.split('.').pop() ?? f).toLowerCase() };
      if (!isObj(f)) throw new BoardConfigError(`board.json: azure.identityFields[${i}] inválido`);
      const field = str(f.field, `azure.identityFields[${i}].field`);
      const role = str(f.role ?? (field.split('.').pop() ?? field).toLowerCase(), `azure.identityFields[${i}].role`);
      const label = optStr(f.label, `azure.identityFields[${i}].label`);
      return { field, role, ...(label ? { label } : {}) };
    });
    // O nome do campo entra na consulta WIQL entre colchetes: só o que um nome de campo pode ter.
    for (const f of identityFields) {
      if (!/^[A-Za-z][A-Za-z0-9_.]*$/.test(f.field)) throw new BoardConfigError(`board.json: azure.identityFields: "${f.field}" não é um nome de campo`);
      if (!/^[a-z][a-z0-9_-]*$/.test(f.role)) throw new BoardConfigError(`board.json: azure.identityFields: papel "${f.role}" inválido (minúsculas, dígitos, - e _)`);
    }
  }
  let hiddenChildStates = DEFAULT_HIDDEN_CHILD_STATES;
  if (raw.hiddenChildStates !== undefined) {
    if (!Array.isArray(raw.hiddenChildStates) || raw.hiddenChildStates.some((s) => typeof s !== 'string')) {
      throw new BoardConfigError('board.json: azure.hiddenChildStates tem que ser uma lista de textos');
    }
    hiddenChildStates = (raw.hiddenChildStates as string[]).map((s) => s.trim().toLowerCase()).filter(Boolean);
  }
  const typePrefixes: Record<string, string> = {};
  if (raw.typePrefixes !== undefined && raw.typePrefixes !== null) {
    if (!isObj(raw.typePrefixes)) throw new BoardConfigError('board.json: azure.typePrefixes tem que ser um objeto {"tipo": "PREFIXO"}');
    for (const [type, prefix] of Object.entries(raw.typePrefixes)) {
      const key = type.trim().toLowerCase();
      if (!key) throw new BoardConfigError('board.json: azure.typePrefixes tem um tipo sem nome');
      // O prefixo vai na referência do card ("CHG#1234"), que os agentes digitam: só maiúsculas e dígitos.
      if (typeof prefix !== 'string' || !TYPE_PREFIX_RE.test(prefix)) {
        throw new BoardConfigError(`board.json: azure.typePrefixes["${type}"] tem que ser de 1 a 12 letras maiúsculas ou dígitos, começando por letra (ex.: "CHG")`);
      }
      typePrefixes[key] = prefix;
    }
  }
  return {
    org,
    orgName,
    me,
    identityFields,
    maxItems: posInt(raw.maxItems, 150, 'azure.maxItems'),
    recentDays: posInt(raw.recentDays, 30, 'azure.recentDays', 3650),
    hiddenChildStates,
    typePrefixes,
  };
}

function parseGitlab(raw: unknown): GitlabHostConfig[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new BoardConfigError('board.json: gitlab tem que ser uma lista de hosts');
  return raw.map((h, i) => {
    if (!isObj(h)) throw new BoardConfigError(`board.json: gitlab[${i}] inválido`);
    const host = str(h.host, `gitlab[${i}].host`).toLowerCase();
    if (!/^[a-z0-9.-]+(:\d+)?$/.test(host)) throw new BoardConfigError(`board.json: gitlab[${i}].host tem que ser só o host (sem https://)`);
    if (!isObj(h.me)) throw new BoardConfigError(`board.json: gitlab[${i}].me tem que ser um objeto {name, userId, username, email}`);
    const userId = h.me.userId;
    if (typeof userId !== 'number' || !Number.isInteger(userId)) throw new BoardConfigError(`board.json: gitlab[${i}].me.userId tem que ser um número`);
    let priorityLabels = DEFAULT_PRIORITY_LABELS;
    if (h.priorityLabels !== undefined) {
      if (!isObj(h.priorityLabels)) throw new BoardConfigError(`board.json: gitlab[${i}].priorityLabels tem que ser um objeto {rótulo: 1..4}`);
      priorityLabels = {};
      for (const [k, v] of Object.entries(h.priorityLabels)) {
        if (typeof v !== 'number' || v < 1 || v > 4) throw new BoardConfigError(`board.json: gitlab[${i}].priorityLabels["${k}"] tem que ser de 1 a 4`);
        priorityLabels[k.trim().toLowerCase()] = v;
      }
    }
    return {
      host,
      me: {
        name: str(h.me.name, `gitlab[${i}].me.name`),
        userId,
        username: str(h.me.username, `gitlab[${i}].me.username`),
        email: str(h.me.email, `gitlab[${i}].me.email`),
      },
      statusLabelPrefix: optStr(h.statusLabelPrefix, `gitlab[${i}].statusLabelPrefix`),
      priorityLabelPrefix: optStr(h.priorityLabelPrefix, `gitlab[${i}].priorityLabelPrefix`),
      priorityLabels,
    };
  });
}

export const DEFAULT_JIRA_PRIORITIES: Record<string, number> = { highest: 1, high: 2, medium: 3, low: 4, lowest: 4 };

/** A chave de um espaço do Jira ("SCRUM"): entra no JQL, então só o que uma chave pode ter. */
export const JIRA_KEY_RE = /^[A-Z][A-Z0-9_]{0,19}$/;

function parseJira(raw: unknown): JiraConfig[] {
  if (raw === undefined || raw === null) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const names = new Set<string>();
  return list.map((j, i) => {
    const at = `jira[${i}]`;
    if (!isObj(j)) throw new BoardConfigError(`board.json: ${at} inválido`);
    const name = str(j.name, `${at}.name`).toLowerCase();
    // O nome vira parte das chaves do .env (BOARD_JIRA_<NOME>_TOKEN) e do id dos cards.
    if (!/^[a-z][a-z0-9_]{0,30}$/.test(name)) throw new BoardConfigError(`board.json: ${at}.name tem que ter só letras minúsculas, dígitos e _ (ex.: "runica")`);
    if (names.has(name)) throw new BoardConfigError(`board.json: ${at}.name repetido: "${name}"`);
    names.add(name);
    const site = str(j.site, `${at}.site`).toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
    if (!/^[a-z0-9.-]+$/.test(site)) throw new BoardConfigError(`board.json: ${at}.site tem que ser só o host (ex.: "empresa.atlassian.net")`);
    const authEmail = str(j.authEmail, `${at}.authEmail`);
    const me = isObj(j.me) ? j.me : {};
    const email = optStr(me.email, `${at}.me.email`);
    const accountId = optStr(me.accountId, `${at}.me.accountId`);
    if (!email && !accountId) throw new BoardConfigError(`board.json: ${at}.me precisa de email ou accountId`);
    if (!Array.isArray(j.projects) || !j.projects.length) throw new BoardConfigError(`board.json: ${at}.projects tem que ser uma lista de chaves de espaço (ex.: ["SCRUM"])`);
    const projects = [
      ...new Set(
        j.projects.map((p, k) => {
          const key = str(p, `${at}.projects[${k}]`).toUpperCase();
          if (!JIRA_KEY_RE.test(key)) throw new BoardConfigError(`board.json: ${at}.projects[${k}] não é uma chave de espaço: "${key}"`);
          return key;
        }),
      ),
    ];
    const scope = j.scope === undefined || j.scope === null ? 'project' : j.scope;
    if (scope !== 'project' && scope !== 'mine') throw new BoardConfigError(`board.json: ${at}.scope tem que ser "project" ou "mine"`);
    let priorityMap = DEFAULT_JIRA_PRIORITIES;
    if (j.priorityMap !== undefined && j.priorityMap !== null) {
      if (!isObj(j.priorityMap)) throw new BoardConfigError(`board.json: ${at}.priorityMap tem que ser um objeto {"nome": 1..4}`);
      priorityMap = { ...DEFAULT_JIRA_PRIORITIES };
      for (const [k, v] of Object.entries(j.priorityMap)) {
        if (typeof v !== 'number' || v < 1 || v > 4) throw new BoardConfigError(`board.json: ${at}.priorityMap["${k}"] tem que ser de 1 a 4`);
        priorityMap[k.trim().toLowerCase()] = v;
      }
    }
    const sprintField = optStr(j.sprintField, `${at}.sprintField`);
    if (sprintField && !/^customfield_\d+$/.test(sprintField)) throw new BoardConfigError(`board.json: ${at}.sprintField tem que ser "customfield_<número>"`);
    const repoLabels: Record<string, string> = {};
    if (j.repoLabels !== undefined && j.repoLabels !== null) {
      if (!isObj(j.repoLabels)) throw new BoardConfigError(`board.json: ${at}.repoLabels tem que ser um objeto {"projeto": "pasta"}`);
      for (const [k, v] of Object.entries(j.repoLabels)) {
        repoLabels[k.trim().toLowerCase()] = str(v, `${at}.repoLabels["${k}"]`).replace(/\\/g, '/').replace(/\/+$/, '');
      }
    }
    return {
      name,
      site,
      authEmail,
      me: { email, accountId },
      projects,
      scope,
      priorityMap,
      sprintField,
      repoLabels,
      maxIssues: posInt(j.maxIssues, 500, `${at}.maxIssues`, 2000),
    };
  });
}

const GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;

function parseGithub(raw: unknown, jiraNames: string[]): GithubConfig[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new BoardConfigError('board.json: github tem que ser uma lista de contas');
  const names = new Set<string>();
  const owners = new Set<string>();
  return raw.map((g, i) => {
    const at = `github[${i}]`;
    if (!isObj(g)) throw new BoardConfigError(`board.json: ${at} inválido`);
    const name = str(g.name, `${at}.name`).toLowerCase();
    if (!/^[a-z][a-z0-9_]{0,30}$/.test(name)) throw new BoardConfigError(`board.json: ${at}.name tem que ter só letras minúsculas, dígitos e _ (ex.: "acme")`);
    if (names.has(name)) throw new BoardConfigError(`board.json: ${at}.name repetido: "${name}"`);
    names.add(name);
    const owner = str(g.owner, `${at}.owner`);
    if (!GITHUB_OWNER_RE.test(owner)) throw new BoardConfigError(`board.json: ${at}.owner tem que ser o nome da conta ou da organização no GitHub`);
    // O dono é a origem dos PRs: duas entradas com o mesmo apagariam os PRs uma da outra no sync.
    if (owners.has(owner.toLowerCase())) throw new BoardConfigError(`board.json: ${at}.owner repetido: "${owner}" (junte os repositórios numa entrada só)`);
    owners.add(owner.toLowerCase());
    if (!isObj(g.me)) throw new BoardConfigError(`board.json: ${at}.me tem que ser um objeto {login}`);
    const login = str(g.me.login, `${at}.me.login`);
    if (!Array.isArray(g.repos) || !g.repos.length) throw new BoardConfigError(`board.json: ${at}.repos tem que ser uma lista de nomes de repositório (ex.: ["loja-web"])`);
    const repos: string[] = [];
    g.repos.forEach((r, k) => {
      const repo = str(r, `${at}.repos[${k}]`);
      if (!GITHUB_REPO_RE.test(repo) || repo === '.' || repo === '..') throw new BoardConfigError(`board.json: ${at}.repos[${k}] tem que ser só o nome do repositório, sem o dono: "${repo}"`);
      if (!repos.some((x) => x.toLowerCase() === repo.toLowerCase())) repos.push(repo);
    });
    const jira = optStr(g.jira, `${at}.jira`)?.toLowerCase() ?? null;
    if (jira && !jiraNames.includes(jira)) throw new BoardConfigError(`board.json: ${at}.jira aponta para um site do Jira que não está em jira[]: "${jira}"`);
    return { name, owner, me: { login }, repos, jira };
  });
}

/** Os repositórios do GitHub configurados, como "dono/repo" (o que o `gh api` pode ler: cli.ts). */
export const githubRepoPaths = (config: BoardConfig): string[] => config.github.flatMap((g) => g.repos.map((r) => `${g.owner}/${r}`));

function parsePlugins(raw: unknown): BoardConfig['plugins'] {
  if (raw === undefined || raw === null) return {};
  if (!isObj(raw)) throw new BoardConfigError('board.json: plugins tem que ser um objeto {"<id>": {"enabled": true}}');
  const out: BoardConfig['plugins'] = {};
  for (const [id, section] of Object.entries(raw)) {
    if (section === true || section === false) {
      out[id] = { enabled: section, config: {} };
      continue;
    }
    if (!isObj(section)) throw new BoardConfigError(`board.json: plugins.${id} inválido`);
    const { enabled, ...config } = section;
    out[id] = { enabled: enabled !== false, config };
  }
  return out;
}

function parseExtraRepos(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new BoardConfigError('board.json: extraRepos tem que ser uma lista de pastas');
  return [...new Set(raw.map((dir, i) => resolve(str(dir, `extraRepos[${i}]`))))];
}

/** Valida o conteúdo do board.json (já lido como JSON). Lança BoardConfigError com o campo errado. */
export function parseBoardConfig(raw: unknown): BoardConfig {
  if (!isObj(raw)) throw new BoardConfigError('board.json tem que ser um objeto');
  const reposRoot = optStr(raw.reposRoot, 'reposRoot');
  const jira = parseJira(raw.jira);
  return {
    azure: parseAzure(raw.azure),
    gitlab: parseGitlab(raw.gitlab),
    jira,
    github: parseGithub(raw.github, jira.map((j) => j.name)),
    doneWindowDays: posInt(raw.doneWindowDays, 14, 'doneWindowDays', 3650),
    mergeRequestDays: posInt(raw.mergeRequestDays, 30, 'mergeRequestDays', 3650),
    reposRoot: reposRoot ? resolve(reposRoot) : null,
    extraRepos: parseExtraRepos(raw.extraRepos),
    reposScanDepth: posInt(raw.reposScanDepth, 3, 'reposScanDepth', 6),
    plugins: parsePlugins(raw.plugins),
  };
}

export const EMPTY_BOARD_CONFIG: BoardConfig = parseBoardConfig({});

export const boardConfigPath = (dataDir: string): string => join(dataDir, 'board.json');

export interface BoardConfigStore {
  /** A configuração em uso. Relê o arquivo quando ele muda no disco. */
  get(): BoardConfig;
  /** Erro da última leitura (arquivo inválido): o quadro continua com a configuração anterior. */
  error(): string | undefined;
  readonly file: string;
}

/** Lê o board.json sob demanda (confere a data do arquivo no máximo a cada 2 s). */
export function createBoardConfigStore(dataDir: string, now: () => number = Date.now): BoardConfigStore {
  const file = boardConfigPath(dataDir);
  let current = EMPTY_BOARD_CONFIG;
  let error: string | undefined;
  let mtime = -1;
  let checkedAt = -Infinity;
  const refresh = () => {
    if (now() - checkedAt < 2000) return;
    checkedAt = now();
    let m = 0;
    try {
      m = statSync(file).mtimeMs;
    } catch {
      m = 0;
    }
    if (m === mtime) return;
    mtime = m;
    if (!m) {
      current = EMPTY_BOARD_CONFIG;
      error = undefined;
      return;
    }
    try {
      current = parseBoardConfig(JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')));
      error = undefined;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  };
  return {
    file,
    get: () => {
      refresh();
      return current;
    },
    error: () => {
      refresh();
      return error;
    },
  };
}
