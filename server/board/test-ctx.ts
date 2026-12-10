// Fork (Board): o contexto dos testes do quadro: banco em memória, board.json passado na mão, relógio que o teste
// controla e uma CLI de mentira. A CLI de mentira ainda passa todo comando pelo `assertReadOnly`, para o teste pegar
// um comando que a de verdade recusaria.
import type { PluginCliRule } from '../../shared/board-plugin';
import { assertReadOnly, assertWriteAllowed, CliError, type BoardCli, type Cli } from './cli';
import { githubRepoPaths, parseBoardConfig, type BoardConfig } from './config';
import type { BoardCtx } from './ctx';
import { openBoardDb } from './db';
import { getMrWriteRepos } from './mrs/write-list';

/** Responde no lugar da CLI: devolve o stdout (ou lança, como a CLI que sai com erro). */
export type TestCliHandler = (cli: Cli, args: string[]) => string | Promise<string>;

export interface TestCtxOptions {
  /** O board.json cru (passa pelo parseBoardConfig). Padrão: {} (só cards locais). */
  config?: unknown;
  cli?: TestCliHandler;
  /** Relógio parado nesta hora. Sem isto, a hora de verdade. */
  now?: Date;
  /** As chaves `BOARD_*` (o .env de mentira) e o fetch do Jira. */
  secrets?: Record<string, string>;
  fetch?: typeof fetch;
}

export interface TestCtx extends BoardCtx {
  /** Os comandos que chegaram à CLI de mentira (os bloqueados não entram), na ordem. */
  calls: { cli: Cli; args: string[]; body?: unknown }[];
  /** O que foi para o log: "info: ..." e "warn: ...". */
  logs: string[];
  /** Para o relógio nesta hora (número = milissegundos). */
  setNow(now: Date | number): void;
  /** Anda o relógio (parado) tantos milissegundos. */
  advance(ms: number): void;
  /** Troca o board.json (cru), como se o arquivo tivesse mudado. */
  setConfig(raw: unknown): void;
}

export function createTestCtx(opts: TestCtxOptions = {}): TestCtx {
  let config: BoardConfig = parseBoardConfig(opts.config ?? {});
  let fixed: number | undefined = opts.now?.getTime();
  const calls: TestCtx['calls'] = [];
  const logs: string[] = [];

  const makeCli = (rules: PluginCliRule[]): BoardCli => {
    const run = async (cli: Cli, args: string[]): Promise<string> => {
      assertReadOnly(cli, args, { gitlabHosts: config.gitlab.map((h) => h.host), githubRepos: githubRepoPaths(config), rules });
      calls.push({ cli, args });
      if (!opts.cli) throw new CliError(`${cli} sem resposta no teste: ${args.join(' ')}`, cli, args);
      return opts.cli(cli, args);
    };
    return {
      run,
      json: async (cli, args) => {
        const stdout = await run(cli, args);
        try {
          return JSON.parse(stdout) as unknown;
        } catch {
          throw new CliError(`${cli} não retornou JSON válido: ${stdout.slice(0, 200)}`, cli, args);
        }
      },
      // O script do plugin não passa pela allowlist (como na CLI de verdade): chega ao teste como `az <script> ...`.
      azPython: async (script, args) => {
        calls.push({ cli: 'az', args: [script, ...args] });
        if (!opts.cli) throw new CliError(`az (python) sem resposta no teste: ${script}`, 'az', args);
        return opts.cli('az', [script, ...args]);
      },
      withRules: (more) => makeCli([...rules, ...more]),
      // A escrita de mentira passa pela mesma conferência da de verdade e chega ao teste como `gh api --method ...`.
      ghWrite: async (method, endpoint, body) => {
        assertWriteAllowed(method, endpoint, getMrWriteRepos(ctx));
        const args = ['api', '--method', method, endpoint, '--input', '-'];
        calls.push({ cli: 'gh', args, body });
        if (!opts.cli) throw new CliError(`gh sem resposta no teste: ${args.join(' ')}`, 'gh', args);
        const stdout = await opts.cli('gh', args);
        return stdout.trim() ? (JSON.parse(stdout) as unknown) : null;
      },
    };
  };

  const ctx: TestCtx = {
    db: openBoardDb(':memory:'),
    config: () => config,
    cli: makeCli([]),
    dataDir: '',
    now: () => new Date(fixed ?? Date.now()),
    log: { info: (msg) => logs.push(`info: ${msg}`), warn: (msg) => logs.push(`warn: ${msg}`) },
    secret: (key) => opts.secrets?.[key],
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    calls,
    logs,
    setNow: (now) => {
      fixed = typeof now === 'number' ? now : now.getTime();
    },
    advance: (ms) => {
      fixed = (fixed ?? Date.now()) + ms;
    },
    setConfig: (raw) => {
      config = parseBoardConfig(raw);
    },
  };
  return ctx;
}
