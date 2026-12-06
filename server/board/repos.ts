// Fork (Board): os checkouts locais debaixo de `reposRoot` (board.json) e em qual deles cada card mora. Sem
// `reposRoot`, não há varredura nem pasta nenhuma.
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parseWorkLabel, type BoardSource, type RepoFolderSource } from '../../shared/board';
import type { BoardCtx } from './ctx';

// --- Remotos ---------------------------------------------------------------------------------------------------------
// Todo formato de endereço de remoto vira uma chave só, comparável, em minúsculas:
//   git@gitlab.example.com:grupo/x/frontend.git            -> gitlab.example.com/grupo/x/frontend
//   https://gitlab.example.com/grupo/x/frontend            -> gitlab.example.com/grupo/x/frontend
//   git@ssh.dev.azure.com:v3/org/Meu%20Projeto/repo        -> azure/org/meu projeto/repo
//   https://org@dev.azure.com/org/Meu%20Projeto/_git/repo  -> azure/org/meu projeto/repo

const join = (...parts: string[]): string =>
  parts
    .map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    })
    .join('/')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')
    .toLowerCase();

export function normalizeRemote(url: string | null | undefined): string | null {
  if (!url?.trim()) return null;
  const u = url.trim();
  let m: RegExpMatchArray | null;

  if ((m = u.match(/^(?:ssh:\/\/)?[^@/]+@ssh\.dev\.azure\.com[:/]v3\/([^/]+)\/([^/]+)\/([^/]+?)\/?$/i))) {
    return join('azure', m[1]!, m[2]!, m[3]!);
  }
  if ((m = u.match(/^https?:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/?#]+)/i))) {
    return join('azure', m[1]!, m[2]!, m[3]!);
  }
  if ((m = u.match(/^https?:\/\/(?:[^@/]+@)?([^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/?#]+)/i))) {
    return join('azure', m[1]!, m[2]!, m[3]!);
  }
  // Estilo scp: git@host:caminho
  if ((m = u.match(/^[^@/\s]+@([^:/\s]+):(?!\/)(.+)$/))) return join(m[1]!, m[2]!);
  try {
    const parsed = new URL(u);
    return join(parsed.hostname, parsed.pathname.replace(/^\/+/, ''));
  } catch {
    return null;
  }
}

// --- Varredura -------------------------------------------------------------------------------------------------------

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'vendor', 'target']);

/** Pastas com .git até `depth` níveis abaixo da raiz. Achou um repositório, não desce nele. */
function findRepoDirs(root: string, depth: number): string[] {
  const found: string[] = [];
  const walk = (dir: string, level: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (existsSync(path.join(full, '.git'))) found.push(full);
      else if (level < depth) walk(full, level + 1);
    }
  };
  walk(root, 1);
  return found;
}

export const toFolder = (root: string, abs: string): string => path.relative(root, abs).split(path.sep).join('/');

/**
 * Os checkouts de fora de `reposRoot` (`extraRepos`) que existem: o nome é o da própria pasta ("C:/app" -> "app") ou,
 * se já há uma pasta com esse nome, o caminho inteiro.
 */
function extraRepoDirs(extra: readonly string[], found: readonly { folder: string; abs: string }[]): { folder: string; abs: string }[] {
  const out: { folder: string; abs: string }[] = [];
  const known = new Set(found.map((d) => d.abs));
  const taken = new Set(found.map((d) => d.folder.toLowerCase()));
  for (const abs of extra) {
    if (known.has(abs) || !existsSync(path.join(abs, '.git'))) continue;
    const name = path.basename(abs);
    const folder = taken.has(name.toLowerCase()) ? abs.split(path.sep).join('/') : name;
    taken.add(folder.toLowerCase());
    out.push({ folder, abs });
  }
  return out;
}

export interface ScanResult {
  /** '' sem `reposRoot` configurado. */
  root: string;
  count: number;
  withRemote: number;
}

export interface RepoRow {
  folder: string;
  abs_path: string;
  remote_url: string | null;
  remote_key: string | null;
  scanned_at: string;
}

/** Quantos `git remote get-url` rodam ao mesmo tempo. */
const SCAN_CONCURRENCY = 8;

/** Varre `reposRoot` (e confere os `extraRepos`) de novo e troca a tabela `repos`. Sem `reposRoot`, a tabela fica vazia. */
export async function scanRepos(ctx: BoardCtx): Promise<ScanResult> {
  const config = ctx.config();
  const root = config.reposRoot;
  if (!root) {
    ctx.db.run('DELETE FROM repos');
    return { root: '', count: 0, withRemote: 0 };
  }
  const inRoot = findRepoDirs(root, config.reposScanDepth).map((abs) => ({ folder: toFolder(root, abs), abs }));
  const dirs = [...inRoot, ...extraRepoDirs(config.extraRepos, inRoot)];
  const now = ctx.now().toISOString();

  const rows: RepoRow[] = new Array<RepoRow>(dirs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(SCAN_CONCURRENCY, dirs.length) }, async () => {
      for (let i = next++; i < dirs.length; i = next++) {
        const { folder, abs } = dirs[i]!;
        let remoteUrl: string | null = null;
        try {
          remoteUrl = (await ctx.cli.run('git', ['-C', abs, 'remote', 'get-url', 'origin'], { timeoutMs: 10_000 })).trim() || null;
        } catch {
          // Sem "origin" (repositório só local): entra na lista mesmo assim, para a escolha à mão.
        }
        rows[i] = { folder, abs_path: abs, remote_url: remoteUrl, remote_key: normalizeRemote(remoteUrl), scanned_at: now };
      }
    }),
  );

  ctx.db.tx(() => {
    ctx.db.run('DELETE FROM repos');
    for (const r of rows) {
      ctx.db.run(
        'INSERT OR REPLACE INTO repos (folder, abs_path, remote_url, remote_key, scanned_at) VALUES (?, ?, ?, ?, ?)',
        r.folder,
        r.abs_path,
        r.remote_url,
        r.remote_key,
        r.scanned_at,
      );
    }
  });
  return { root, count: rows.length, withRemote: rows.filter((r) => r.remote_key).length };
}

// --- Card -> pasta ---------------------------------------------------------------------------------------------------

export interface RepoRuleRow {
  id: number;
  source: BoardSource | 'any';
  match: string;
  folder: string;
  position: number;
}

export interface RepoContext {
  folderByKey: Map<string, string>;
  absPathByFolder: Map<string, string>;
  azureRepoKeyById: Map<string, string>;
  rules: RepoRuleRow[];
  /** Último pedaço da pasta, em minúsculas ("forseti") -> a pasta ("runica-digital/forseti"); a primeira em ordem alfabética. */
  folderByBasename: Map<string, string>;
  /** Jira: nome do site ("runica") -> projeto da etiqueta -> pasta (`jira[].repoLabels` do board.json). */
  jiraRepoLabels: Map<string, Record<string, string>>;
}

export function loadRepoContext(ctx: BoardCtx): RepoContext {
  // Sem `reposRoot` não há pastas: nem as de uma varredura antiga, nem as das regras.
  if (!ctx.config().reposRoot) {
    return { folderByKey: new Map(), absPathByFolder: new Map(), azureRepoKeyById: new Map(), rules: [], folderByBasename: new Map(), jiraRepoLabels: new Map() };
  }

  const repoRows = ctx.db.all<RepoRow>('SELECT folder, abs_path, remote_url, remote_key, scanned_at FROM repos ORDER BY folder');
  const folderByKey = new Map<string, string>();
  // Dois checkouts do mesmo remoto: vale a primeira pasta (em ordem alfabética).
  for (const r of repoRows) if (r.remote_key && !folderByKey.has(r.remote_key)) folderByKey.set(r.remote_key, r.folder);
  const folderByBasename = new Map<string, string>();
  for (const r of repoRows) {
    const base = (r.folder.split(/[\\/]/).pop() ?? r.folder).toLowerCase();
    if (!folderByBasename.has(base)) folderByBasename.set(base, r.folder);
  }

  return {
    folderByKey,
    absPathByFolder: new Map(repoRows.map((r) => [r.folder, r.abs_path])),
    azureRepoKeyById: new Map(ctx.db.all<{ id: string; remote_key: string }>('SELECT id, remote_key FROM azure_repos').map((r) => [r.id, r.remote_key])),
    rules: ctx.db.all<RepoRuleRow>('SELECT id, source, match, folder, position FROM repo_rules ORDER BY position'),
    folderByBasename,
    jiraRepoLabels: new Map(ctx.config().jira.map((j) => [j.name, j.repoLabels])),
  };
}

export interface RuleTarget {
  source: BoardSource;
  title: string;
  type: string;
  project: string;
  tags: string[];
}

/** Um trecho do texto, ou /regex/flags; nunca diferencia maiúsculas. */
export function ruleMatches(rule: Pick<RepoRuleRow, 'source' | 'match'>, card: RuleTarget): boolean {
  if (rule.source !== 'any' && rule.source !== card.source) return false;
  const text = [card.title, card.type, card.project, ...card.tags].join('\n');
  const re = rule.match.match(/^\/(.+)\/([a-z]*)$/);
  if (re) {
    try {
      return new RegExp(re[1]!, re[2]!.includes('i') ? re[2]! : `${re[2]!}i`).test(text);
    } catch {
      return false;
    }
  }
  return text.toLowerCase().includes(rule.match.trim().toLowerCase());
}

export interface ResolvedFolder {
  folder: string | null;
  source: RepoFolderSource | null;
}

/**
 * Ordem: escolhida à mão > remoto do GitLab > link de commit/PR/branch do Azure > regra > pasta em que uma sessão de
 * agente trabalhou no card.
 */
/**
 * Jira: as pastas das etiquetas `Função:Projeto` do card, na ordem das etiquetas. O projeto vira pasta pelo
 * `repoLabels` do board.json ou, sem ele, pela pasta varrida cujo último pedaço tem o nome do projeto ("forseti" ->
 * "runica-digital/forseti"). Projeto sem pasta (como um de marketing) não entra.
 */
export function workLabelFolders(card: Pick<RuleTarget, 'source' | 'tags'> & { origin: string }, repos: RepoContext): string[] {
  if (card.source !== 'jira') return [];
  const overrides = repos.jiraRepoLabels.get(card.origin) ?? {};
  const folders: string[] = [];
  for (const t of card.tags) {
    const work = parseWorkLabel(t);
    if (!work) continue;
    const folder = overrides[work.project] ?? repos.folderByBasename.get(work.project);
    if (folder && !folders.includes(folder)) folders.push(folder);
  }
  return folders;
}

export function resolveRepoFolder(
  card: RuleTarget & { origin: string; linkedRepoIds: string[] | null },
  local: { manual: string | null; agent: string | null },
  repos: RepoContext,
): ResolvedFolder {
  const manual = local.manual;
  if (manual) return { folder: manual, source: 'manual' };

  if (card.source === 'jira') {
    const folder = workLabelFolders(card, repos)[0];
    if (folder) return { folder, source: 'label' };
  }

  if (card.source === 'gitlab') {
    const folder = repos.folderByKey.get(`${card.origin}/${card.project}`.toLowerCase());
    if (folder) return { folder, source: 'remote' };
  }
  if (card.source === 'azure') {
    for (const id of card.linkedRepoIds ?? []) {
      const key = repos.azureRepoKeyById.get(id);
      const folder = key && repos.folderByKey.get(key);
      if (folder) return { folder, source: 'link' };
    }
  }
  const rule = repos.rules.find((r) => ruleMatches(r, card));
  if (rule) return { folder: rule.folder, source: 'rule' };

  if (local.agent) return { folder: local.agent, source: 'agent' };
  return { folder: null, source: null };
}
