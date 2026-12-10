// Fork (Board): quem chama as CLIs `az`, `glab`, `gh` e `git`. As credenciais delas nesta máquina podem escrever; o
// quadro não deve. Por isso todo comando passa por `assertReadOnly` antes de rodar, e o que não está na lista é
// recusado. Os plugins declaram os comandos a mais de que precisam (shared/board-plugin.ts `PluginCliRule`), que também
// só leem.
//
// A única escrita é a dos PRs do GitHub, por um canal à parte (`ghWrite`): só as operações de GH_WRITES, e só nos
// repositórios que o usuário pôs na lista de escrita das configurações (`assertWriteAllowed`).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { PluginCliRule } from '../../shared/board-plugin';

export type Cli = 'az' | 'glab' | 'gh' | 'git';

export class CliError extends Error {
  constructor(
    message: string,
    readonly cli: Cli,
    readonly args: string[],
    readonly stderr = '',
  ) {
    super(message);
    this.name = 'CliError';
  }
}

// --- Allowlist só de leitura -----------------------------------------------------------------------------------------

const AZ_ALLOWED: string[][] = [
  ['boards', 'query'],
  ['boards', 'work-item', 'show'],
  ['repos', 'list'],
  ['repos', 'pr', 'list'],
  ['repos', 'pr', 'show'],
  ['repos', 'pr', 'work-item', 'list'],
];

/** `az devops invoke` chama qualquer API REST: só passam GETs destes recursos (comentários de work item e de PR). */
const AZ_INVOKE_RESOURCES: Record<string, string[]> = { wit: ['comments'], git: ['pullRequestThreads'] };

/** Flags do `glab api` que mudam o método ou mandam corpo. */
const GLAB_WRITE_FLAGS = ['-X', '--method', '-f', '-F', '--field', '--raw-field', '--input'];

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i >= 0) return args[i + 1];
  const eq = args.find((a) => a.startsWith(`${name}=`));
  return eq?.slice(name.length + 1);
}

const startsWith = (args: string[], prefix: string[]) => prefix.every((part, i) => args[i] === part);

/**
 * O que o `gh api` pode ler de um repositório configurado: os PRs, os comentários deles, os commits (o CI) e as
 * execuções de um workflow (o merge espera o job que grava a versão: mrs/write.ts).
 */
const GH_ENDPOINT = /^repos\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/(?:pulls|issues|commits|actions\/workflows\/[A-Za-z0-9._-]+\/runs)(?:[/?]|$)/;

export interface ReadOnlyScope {
  /** Hosts do GitLab aceitos no --hostname (os do board.json e os que os plugins declararam). */
  gitlabHosts: string[];
  /** Repositórios do GitHub que o `gh api` pode ler ("dono/repo", os do board.json). */
  githubRepos?: string[];
  /** Regras a mais (de um plugin). */
  rules?: PluginCliRule[];
}

export type GhWriteMethod = 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/** Tudo o que o quadro pode escrever num PR do GitHub: o método e o resto do caminho depois de `repos/<dono>/<repo>/`. */
const GH_WRITES: { method: GhWriteMethod; path: RegExp }[] = [
  // Comentar na conversa do PR.
  { method: 'POST', path: /^issues\/\d+\/comments$/ },
  // Responder a um comentário de revisão.
  { method: 'POST', path: /^pulls\/\d+\/comments\/\d+\/replies$/ },
  // Editar: título, descrição, destino, fechar e reabrir.
  { method: 'PATCH', path: /^pulls\/\d+$/ },
  // Pedir e tirar revisores.
  { method: 'POST', path: /^pulls\/\d+\/requested_reviewers$/ },
  { method: 'DELETE', path: /^pulls\/\d+\/requested_reviewers$/ },
  // Revisar: aprovar, pedir mudanças ou comentar.
  { method: 'POST', path: /^pulls\/\d+\/reviews$/ },
  // Mergear.
  { method: 'PUT', path: /^pulls\/\d+\/merge$/ },
];

/**
 * Lança CliError se a escrita não é uma das operações conhecidas ou se o repositório não está na lista de escrita
 * (`writeRepos`, "dono/repo").
 */
export function assertWriteAllowed(method: string, endpoint: string, writeRepos: string[]): void {
  const args = ['api', '--method', method, endpoint];
  const deny = (why: string): never => {
    throw new CliError(`Escrita bloqueada: gh api ${method} ${endpoint} — ${why}`, 'gh', args);
  };
  const m = /^repos\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/(.+)$/.exec(endpoint);
  if (!m || endpoint.split('/').includes('..')) return deny('só os PRs de um repositório');
  if (!writeRepos.some((r) => r.toLowerCase() === `${m[1]}/${m[2]}`.toLowerCase())) return deny('repositório fora da lista de escrita');
  if (!GH_WRITES.some((w) => w.method === method && w.path.test(m[3]!))) deny('operação fora da lista');
}

/** Lança CliError se o comando não é de leitura conhecida. */
export function assertReadOnly(cli: Cli, args: string[], scope: ReadOnlyScope): void {
  const deny = (why: string): never => {
    throw new CliError(`Comando bloqueado (somente leitura): ${cli} ${args.join(' ')} — ${why}`, cli, args);
  };
  const rules = scope.rules ?? [];

  switch (cli) {
    case 'az': {
      if (startsWith(args, ['devops', 'invoke'])) {
        if (flag(args, '--http-method')?.toUpperCase() !== 'GET') deny('devops invoke só com --http-method GET');
        if (args.some((a) => a === '--in-file' || a.startsWith('--in-file='))) deny('devops invoke sem corpo');
        const area = flag(args, '--area') ?? '';
        const resource = flag(args, '--resource') ?? '';
        const core = AZ_INVOKE_RESOURCES[area]?.includes(resource);
        const extra = rules.some((r) => r.cli === 'az' && 'invoke' in r && r.invoke.area === area && r.invoke.resources.includes(resource));
        if (!core && !extra) deny('devops invoke fora da allowlist');
        return;
      }
      // Nenhum subcomando de leitura precisa mandar um arquivo: corta o que poderia virar corpo.
      if (args.some((a) => a.startsWith('@'))) deny('argumento com @arquivo');
      const allowed = [...AZ_ALLOWED, ...rules.flatMap((r) => (r.cli === 'az' && 'args' in r ? [r.args] : []))];
      if (!allowed.some((prefix) => prefix.length > 0 && startsWith(args, prefix))) deny('subcomando az fora da allowlist');
      return;
    }

    case 'glab': {
      if (args[0] !== 'api') deny('só `glab api` é permitido');
      const hostname = flag(args, '--hostname');
      const hosts = new Set([...scope.gitlabHosts, ...rules.flatMap((r) => (r.cli === 'glab' ? (r.hosts ?? []) : []))].map((h) => h.toLowerCase()));
      if (!hostname || !hosts.has(hostname.toLowerCase())) deny('--hostname fora dos hosts configurados');
      // O endpoint é o primeiro argumento que não é flag nem valor do --hostname.
      const rest = args.slice(1).filter((a, i, list) => !a.startsWith('-') && list[i - 1] !== '--hostname');
      const endpoint = rest[0];
      if (!endpoint) deny('endpoint ausente');
      if (endpoint!.startsWith('graphql')) deny('graphql usa POST');
      if (/^https?:/i.test(endpoint!)) deny('endpoint tem que ser um caminho da API, não um endereço');
      for (const arg of args) {
        if (GLAB_WRITE_FLAGS.some((f) => arg === f || arg.startsWith(`${f}=`))) deny(`flag de escrita ${arg}`);
      }
      return;
    }

    case 'gh': {
      // Só `gh api <caminho>`, sem flag nenhuma: sem campo nem corpo o `gh api` faz GET, e sem --hostname fala com o
      // github.com.
      if (args[0] !== 'api') deny('só `gh api` é permitido');
      if (args.length !== 2) deny('só `gh api <caminho>`, sem flags');
      const endpoint = args[1]!;
      if (endpoint.startsWith('-')) deny('endpoint ausente');
      if (/^https?:/i.test(endpoint)) deny('endpoint tem que ser um caminho da API, não um endereço');
      if (endpoint.startsWith('graphql')) deny('graphql usa POST');
      if (endpoint.split(/[/?]/).includes('..')) deny('caminho com ".."');
      const m = GH_ENDPOINT.exec(endpoint);
      if (!m) deny('só os pulls, issues, commits e execuções de workflow de um repositório');
      const repos = new Set((scope.githubRepos ?? []).map((r) => r.toLowerCase()));
      if (!repos.has(`${m![1]}/${m![2]}`.toLowerCase())) deny('repositório fora dos configurados');
      return;
    }

    case 'git': {
      // Só `git -C <pasta> remote get-url <nome>`.
      const rest = args[0] === '-C' ? args.slice(2) : args;
      if (!startsWith(rest, ['remote', 'get-url']) || rest.length !== 3) deny('só `git remote get-url`');
      return;
    }
  }
}

// --- Processo ----------------------------------------------------------------------------------------------------------

export interface RunOptions {
  timeoutMs?: number;
  cwd?: string;
  signal?: AbortSignal;
}

interface Command {
  file: string;
  prefixArgs: string[];
  env?: Record<string, string>;
}

export interface ExecResult {
  code: number | null;
  stdout: Buffer;
  stderr: Buffer;
  timedOut: boolean;
  aborted: boolean;
  /** O executável não existe (ENOENT). */
  missing: boolean;
}

/** Roda um processo e junta a saída em bytes (decodificada uma vez só, no fim: acento partido entre pedaços não quebra). */
export type Exec = (file: string, args: string[], opts: { cwd?: string; timeoutMs: number; env?: Record<string, string>; signal?: AbortSignal; input?: string }) => Promise<ExecResult>;

export const spawnExec: Exec = (file, args, opts) =>
  new Promise((done) => {
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    let aborted = false;
    let missing = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, args, {
        cwd: opts.cwd,
        windowsHide: true,
        stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        env: { ...process.env, ...opts.env },
      });
    } catch (e) {
      done({ code: null, stdout: Buffer.alloc(0), stderr: Buffer.from(String(e)), timedOut: false, aborted: false, missing: true });
      return;
    }
    const kill = () => {
      try {
        child.kill();
      } catch {
        /* já saiu */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, opts.timeoutMs);
    const onAbort = () => {
      aborted = true;
      kill();
    };
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener('abort', onAbort, { once: true });
    if (opts.input !== undefined) {
      // O processo pode sair antes de ler tudo: o erro do pipe não derruba o servidor.
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(opts.input);
    }
    child.stdout?.on('data', (b: Buffer) => out.push(b));
    child.stderr?.on('data', (b: Buffer) => err.push(b));
    child.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') missing = true;
      err.push(Buffer.from(e.message));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      done({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err), timedOut, aborted, missing });
    });
  });

const CLI_ENV: Record<string, string> = {
  // O az é Python: sem isto a saída redirecionada sai em cp1252 e os acentos quebram.
  PYTHONIOENCODING: 'utf-8',
  PYTHONUTF8: '1',
  // Sem avisos do az no stderr (ex.: a detecção do remote do git).
  AZURE_CORE_ONLY_SHOW_ERRORS: 'true',
  // O glab não pergunta nada nem pagina.
  // (Só o GLAB_NO_PROMPT: o NO_PROMPT antigo faz o glab novo abrir o stderr com um aviso de depreciação.)
  GLAB_NO_PROMPT: '1',
  // O gh também não pergunta nada nem avisa de versão nova.
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  PAGER: '',
};

/** A primeira linha do stderr que diz o erro (pula os avisos que as CLIs põem na frente). */
export function firstErrorLine(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.find((l) => !/^(deprecation )?warning\b/i.test(l)) ?? lines[0] ?? '';
}

export interface BoardCli {
  /** Roda e devolve o stdout (UTF-8). Lança CliError se bloqueado, se sair com erro ou se passar do tempo. */
  run(cli: Cli, args: string[], opts?: RunOptions): Promise<string>;
  /** Como `run`, com o stdout lido como JSON (quem chama confere o formato). */
  json(cli: Cli, args: string[], opts?: RunOptions): Promise<unknown>;
  /** Um script Python rodado com o Python do `az` (dados de extensão do Azure DevOps). Só para plugins. */
  azPython(script: string, args: string[], opts?: RunOptions): Promise<string>;
  /** O mesmo executor com regras a mais (de um plugin). */
  withRules(rules: PluginCliRule[]): BoardCli;
  /**
   * A única escrita: `gh api --method <método> <caminho>` com o corpo em JSON pela entrada padrão. Só as operações de
   * PR conhecidas, só nos repositórios da lista de escrita. Devolve a resposta lida como JSON (null se veio vazia).
   */
  ghWrite(method: GhWriteMethod, endpoint: string, body: unknown, opts?: RunOptions): Promise<unknown>;
}

export interface BoardCliDeps {
  gitlabHosts: () => string[];
  githubRepos?: () => string[];
  /** Os repositórios do GitHub com escrita agora ("dono/repo"). Sem isto, nenhum. */
  githubWriteRepos?: () => string[];
  exec?: Exec;
  platform?: NodeJS.Platform;
  rules?: PluginCliRule[];
}

export function createBoardCli(deps: BoardCliDeps): BoardCli {
  const exec = deps.exec ?? spawnExec;
  const platform = deps.platform ?? process.platform;
  const rules = deps.rules ?? [];
  let azCommand: Promise<Command> | undefined;

  // No Windows o `az` é az.cmd, que o Node não executa sem shell (e o escape do cmd estragaria as aspas da WIQL). O
  // az.cmd só roda o Python que vem junto: chama esse Python direto, com os mesmos argumentos.
  const resolveAz = (): Promise<Command> => {
    azCommand ??= (async (): Promise<Command> => {
      if (platform !== 'win32') return { file: 'az', prefixArgs: [] };
      const where = await exec('where.exe', ['az.cmd'], { timeoutMs: 10_000 });
      const azCmd = where.stdout.toString('utf8').split(/\r?\n/).find(Boolean);
      if (azCmd) {
        const python = resolve(dirname(azCmd), '..', 'python.exe');
        // -I (isolado) faz o Python ignorar PYTHONIOENCODING/PYTHONUTF8: o modo UTF-8 é ligado com -X.
        if (existsSync(python)) return { file: python, prefixArgs: ['-X', 'utf8', '-IBm', 'azure.cli'], env: { AZ_INSTALLER: 'MSI' } };
      }
      return { file: 'az', prefixArgs: [] };
    })();
    return azCommand;
  };

  const launch = async (cli: Cli, cmd: Command, prefixArgs: string[], args: string[], opts: RunOptions & { input?: string }): Promise<string> => {
    const timeoutMs = opts.timeoutMs ?? 30_000;
    const r = await exec(cmd.file, [...prefixArgs, ...args], { cwd: opts.cwd, timeoutMs, env: { ...cmd.env, ...CLI_ENV }, signal: opts.signal, ...(opts.input === undefined ? {} : { input: opts.input }) });
    const stderr = r.stderr.toString('utf8').trim();
    if (r.aborted) throw new CliError(`${cli} cancelado`, cli, args, stderr);
    if (r.timedOut) throw new CliError(`${cli} excedeu ${timeoutMs}ms`, cli, args, stderr);
    if (r.missing) throw new CliError(`${cli} não encontrado: instale a CLI e entre com a sua conta`, cli, args, stderr);
    if (r.code !== 0) throw new CliError(`${cli} saiu com código ${r.code}: ${firstErrorLine(stderr) || 'sem stderr'}`, cli, args, stderr);
    return r.stdout.toString('utf8');
  };

  const scope = (): ReadOnlyScope => ({ gitlabHosts: deps.gitlabHosts(), githubRepos: deps.githubRepos?.() ?? [], rules });

  const run = async (cli: Cli, args: string[], opts: RunOptions = {}): Promise<string> => {
    assertReadOnly(cli, args, scope());
    const cmd: Command = cli === 'az' ? await resolveAz() : { file: cli, prefixArgs: [] };
    const out = await launch(cli, cmd, cmd.prefixArgs, args, opts);
    // De vez em quando (visto com `az repos pr list` em paralelo) o az escreve todo acento como U+FFFD, mesmo com a
    // API mandando UTF-8. Uma segunda rodada volta limpa.
    if (cli === 'az' && out.includes('�')) return launch(cli, cmd, cmd.prefixArgs, args, opts);
    return out;
  };

  return {
    run,
    json: async (cli, args, opts) => {
      const stdout = await run(cli, args, opts);
      try {
        return JSON.parse(stdout) as unknown;
      } catch {
        throw new CliError(`${cli} não retornou JSON válido: ${stdout.slice(0, 200)}`, cli, args);
      }
    },
    azPython: async (script, args, opts = {}) => {
      const az = await resolveAz();
      if (az.file === 'az') throw new CliError('Python do az não encontrado: isto só funciona com o az do Windows (instalador MSI)', 'az', args);
      return launch('az', az, ['-X', 'utf8', '-IB', script], args, { timeoutMs: 90_000, ...opts });
    },
    withRules: (more) => createBoardCli({ ...deps, exec, platform, rules: [...rules, ...more] }),
    ghWrite: async (method, endpoint, body, opts = {}) => {
      assertWriteAllowed(method, endpoint, deps.githubWriteRepos?.() ?? []);
      const args = ['api', '--method', method, endpoint, '--input', '-'];
      const stdout = await launch('gh', { file: 'gh', prefixArgs: [] }, [], args, { ...opts, input: JSON.stringify(body ?? {}) });
      if (!stdout.trim()) return null;
      try {
        return JSON.parse(stdout) as unknown;
      } catch {
        throw new CliError(`gh não retornou JSON válido: ${stdout.slice(0, 200)}`, 'gh', args);
      }
    },
  };
}
