// Fork (Iris): as ferramentas do servidor MCP `iris` (a assistente de desktop, repositório assistent-iris) em
// atividades legíveis, e a leitura da resposta de um iris_ask. Puro: usado pelo describeMcp (shared/activity.ts, com um
// gancho curto) e pelo parser de transcript do servidor (server/iris/asks.ts). Ver docs/iris.md.
import type { ActivityDescription } from './activity';
import { maskSecrets, truncate } from './activity';
import { tr } from './i18n';
import { IRIS_ASK_TEXT_MAX, type IrisAskOutcome } from './iris';

/** Os mesmos limites de make() em shared/activity.ts (texto do balão e detalhe). */
const MAX_TEXT = 46;
const MAX_DETAIL = 300;

/** As ferramentas do servidor MCP da Iris (src/main/mcp.ts do assistent-iris). */
export type IrisTool = 'iris_ask' | 'iris_notify' | 'iris_inbox' | 'iris_status';
const TOOLS: ReadonlySet<string> = new Set<IrisTool>(['iris_ask', 'iris_notify', 'iris_inbox', 'iris_status']);

let enabled = true;

/** Liga/desliga as descrições próprias (o servidor desliga com HABBLAUD_IRIS=0: fica o "🔌 iris: ..." do original). */
export function setIrisActivities(on: boolean): void {
  enabled = on;
}

/** O servidor MCP é o da Iris? ("iris" ou o de um plugin, "plugin_<nome>_iris"). */
function isIrisServer(server: string): boolean {
  return server === 'iris' || /^plugin_[\w-]+_iris$/.test(server);
}

/** A ferramenta da Iris de um nome completo "mcp__<servidor>__<ferramenta>" (undefined = outra coisa). */
export function irisToolOf(name: string): IrisTool | undefined {
  if (!enabled || !name.startsWith('mcp__')) return undefined;
  const [, server = '', ...rest] = name.split('__');
  const tool = rest.join('__');
  return isIrisServer(server.replace(/^claude_ai_/, '')) && TOOLS.has(tool) ? (tool as IrisTool) : undefined;
}

function make(kind: ActivityDescription['kind'], icon: string, text: string, detail?: string): ActivityDescription {
  // como em activity.ts: mascara antes de cortar (um segredo cortado ao meio vazaria o começo)
  return {
    kind,
    icon,
    text: truncate(maskSecrets(text.slice(0, MAX_TEXT * 8)), MAX_TEXT),
    ...(detail ? { detail: truncate(maskSecrets(detail.slice(0, MAX_DETAIL * 4)), MAX_DETAIL) } : {}),
  };
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * A atividade de uma chamada ao servidor da Iris (undefined = não é dela). `server` já vem sem o prefixo claude_ai_.
 * iris_ask: "💬 Perguntando à Iris: <começo da pergunta>", com a pergunta inteira no detalhe.
 */
export function describeIrisMcp(server: string, tool: string, input: Record<string, unknown>): ActivityDescription | undefined {
  if (!enabled || !isIrisServer(server) || !TOOLS.has(tool)) return undefined;
  const message = str(input.message).trim();
  switch (tool as IrisTool) {
    case 'iris_ask':
      return make('communicate', '💬', message ? tr('Perguntando à Iris: {0}', [message]) : tr('Perguntando à Iris'), message || undefined);
    case 'iris_notify':
      return make('communicate', '📝', tr('Avisando a Iris'), message || undefined);
    case 'iris_inbox':
      return make('communicate', '📬', tr('Lendo recados da Iris'));
    default:
      return make('mcp', '🔌', tr('Consultando a Iris'));
  }
}

/** A pergunta de um iris_ask (mascarada e cortada), ou undefined sem texto. */
export function irisAskQuestion(input: unknown): string | undefined {
  const r = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  return clean(r.message);
}

function clean(v: unknown): string | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  return truncate(maskSecrets(v.slice(0, IRIS_ASK_TEXT_MAX * 4)), IRIS_ASK_TEXT_MAX);
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : ''))
    .join('\n');
}

/**
 * O desfecho de um iris_ask pelo tool_result. O servidor da Iris devolve um JSON `{answered, reply, inbox}` num bloco
 * de texto: `answered: false` = ela recusou (sem chave, orçamento, limite por hora...) e o `reply` é o motivo. Erro da
 * ferramenta (is_error) = falhou. Texto que não é JSON vale como a resposta.
 */
export function parseIrisAskResult(content: unknown, isError: boolean): { outcome: IrisAskOutcome; reply?: string } {
  if (isError) return { outcome: 'failed' };
  const text = textOf(content).trim();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    const reply = clean(text);
    return reply ? { outcome: 'answered', reply } : { outcome: 'failed' };
  }
  const r = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : undefined;
  const reply = clean(r?.reply);
  if (r?.answered === false) return reply ? { outcome: 'refused', reply } : { outcome: 'refused' };
  return reply ? { outcome: 'answered', reply } : { outcome: 'failed' };
}
