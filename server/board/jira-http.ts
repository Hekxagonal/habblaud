// Fork (Board): as leituras do Jira Cloud, por HTTPS e só com GET. O quadro nunca escreve no Jira: quem cria e edita
// é a Iris, com a conta e o token dela, depois que o usuário aprova. Aqui só passam os caminhos da lista abaixo.
//
// Endereço: o gateway da Atlassian (https://api.atlassian.com/ex/jira/<cloudId>/rest/api/3), com autenticação Basic
// (e-mail da conta dona do token + o token). O token e o cloudId vêm de `BOARD_JIRA_<NOME>_TOKEN` e
// `BOARD_JIRA_<NOME>_CLOUD_ID` (ambiente ou .env do Habblaud); `BOARD_JIRA_<NOME>_EMAIL` troca o `authEmail`.
import type { JiraConfig } from './config';
import type { BoardCtx } from './ctx';

export class JiraError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'JiraError';
  }
}

/** Os caminhos (depois de /rest/api/3) que o quadro pode ler. */
const ALLOWED_PATHS: RegExp[] = [
  /^\/search\/jql$/,
  /^\/issue\/[A-Za-z0-9_-]+$/,
  /^\/issue\/[A-Za-z0-9_-]+\/comment$/,
  /^\/field$/,
  /^\/myself$/,
  /^\/user\/search$/,
  /^\/user\/assignable\/search$/,
  /^\/project\/[A-Z][A-Z0-9_]*\/statuses$/,
];

export const isAllowedJiraPath = (path: string): boolean => ALLOWED_PATHS.some((re) => re.test(path));

const REQUEST_TIMEOUT_MS = 30_000;
/** Teto de espera quando o Jira pede para esperar (429). */
const MAX_RETRY_WAIT_MS = 10_000;

export const jiraEnvKey = (cfg: JiraConfig, what: 'TOKEN' | 'CLOUD_ID' | 'EMAIL'): string => `BOARD_JIRA_${cfg.name.toUpperCase()}_${what}`;

export interface JiraReader {
  /** GET <path>?<query>, com o JSON da resposta. Lança JiraError (sem nunca pôr o token na mensagem). */
  get(path: string, query?: Record<string, string | number | undefined>): Promise<unknown>;
}

export function jiraReader(ctx: BoardCtx, cfg: JiraConfig): JiraReader {
  const doFetch = ctx.fetch ?? fetch;
  return {
    async get(path, query = {}) {
      if (!isAllowedJiraPath(path)) throw new JiraError(`caminho do Jira fora da lista de leitura: ${path}`);
      const token = ctx.secret?.(jiraEnvKey(cfg, 'TOKEN'));
      const cloudId = ctx.secret?.(jiraEnvKey(cfg, 'CLOUD_ID'));
      if (!token || !cloudId) {
        throw new JiraError(`faltam ${jiraEnvKey(cfg, 'TOKEN')} e ${jiraEnvKey(cfg, 'CLOUD_ID')} no .env do Habblaud (ou no ambiente)`);
      }
      if (!/^[0-9a-f-]{36}$/i.test(cloudId)) throw new JiraError(`${jiraEnvKey(cfg, 'CLOUD_ID')} não é um cloudId (um UUID)`);
      const email = ctx.secret?.(jiraEnvKey(cfg, 'EMAIL')) ?? cfg.authEmail;
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, String(v));
      const qs = params.toString();
      const url = `https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3${path}${qs ? `?${qs}` : ''}`;
      const headers = { Accept: 'application/json', Authorization: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}` };

      for (let attempt = 0; ; attempt++) {
        let res: Response;
        try {
          res = await doFetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        } catch (err) {
          const why = err instanceof Error ? (err.name === 'TimeoutError' ? 'sem resposta em 30 s' : err.message) : String(err);
          throw new JiraError(`o Jira não respondeu (${path}): ${why}`);
        }
        if (res.status === 429 && attempt === 0) {
          const after = Number(res.headers.get('retry-after'));
          await new Promise((r) => setTimeout(r, Math.min(MAX_RETRY_WAIT_MS, Number.isFinite(after) && after > 0 ? after * 1000 : 2000)));
          continue;
        }
        if (!res.ok) {
          const hint =
            res.status === 401
              ? ': o token foi recusado (confira o token e o e-mail da conta dona dele)'
              : res.status === 403
                ? ': a conta do token não tem acesso'
                : res.status === 404
                  ? ': não encontrado (ou sem permissão para ver)'
                  : '';
          let detail = '';
          try {
            const body = (await res.json()) as { errorMessages?: unknown };
            if (Array.isArray(body.errorMessages) && body.errorMessages.length) detail = ` (${body.errorMessages.filter((m) => typeof m === 'string').join('; ')})`;
          } catch {
            /* sem corpo JSON */
          }
          throw new JiraError(`Jira respondeu ${res.status} em ${path}${hint}${detail}`, res.status);
        }
        try {
          return await res.json();
        } catch {
          throw new JiraError(`o Jira devolveu uma resposta que não é JSON em ${path}`, res.status);
        }
      }
    },
  };
}
