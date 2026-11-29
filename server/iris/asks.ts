// Fork (Iris): as perguntas dos agentes à Iris (mcp__iris__iris_ask) nos transcripts, para a cena do escritório em que o
// agente vai até ela (client/src/iris/ask-scene.ts). O parser (sources/transcript.ts) emite os sinais 'irisAsk' (a
// chamada) e 'irisReply' (o resultado) com um gancho curto; o watcher os repassa à ponte (bridge.ts), que guarda só as
// AO VIVO (o mesmo critério dos eventos do GitHub: fora do boot e com a linha de menos de GITHUB_LIVE_MS) e as põe em
// `IrisInfo.asks`. Nada disso entra em `AgentInfo` nem vai ao Habblaud World: o agente só ganha a atividade de sempre
// ("💬 Perguntando à Iris: ...", shared/iris-activity.ts).
import { IRIS_ASK_TTL_MS, IRIS_MAX_ASKS, type IrisAsk, type IrisAskOutcome } from '../../shared/iris';
import { irisAskQuestion, irisToolOf, parseIrisAskResult } from '../../shared/iris-activity';

/** Sinais do parser de transcript (entram em TranscriptSignal). */
export type IrisAskSignal =
  | { type: 'irisAsk'; toolUseId: string; question: string }
  | { type: 'irisReply'; toolUseId: string; outcome: IrisAskOutcome; reply?: string };

/** A chamada de um iris_ask (no tool_use), ou undefined se a ferramenta for outra. */
export function irisAskSignal(name: string, toolUseId: string, input: unknown): IrisAskSignal | undefined {
  if (irisToolOf(name) !== 'iris_ask') return undefined;
  return { type: 'irisAsk', toolUseId, question: irisAskQuestion(input) ?? '' };
}

/** O resultado de um iris_ask (no tool_result), ou undefined se a ferramenta for outra. */
export function irisReplySignal(name: string | undefined, toolUseId: string, content: unknown, isError: boolean): IrisAskSignal | undefined {
  if (!name || irisToolOf(name) !== 'iris_ask') return undefined;
  const r = parseIrisAskResult(content, isError);
  return { type: 'irisReply', toolUseId, outcome: r.outcome, ...(r.reply ? { reply: r.reply } : {}) };
}

/** As perguntas recentes (em memória; somem depois de IRIS_ASK_TTL_MS). */
export class IrisAskLog {
  private asks: IrisAsk[] = [];

  /** Uma pergunta nova; false se já existia. */
  ask(agentId: string, id: string, question: string, at: number): boolean {
    if (this.asks.some((a) => a.id === id)) return false;
    this.asks.push({ id, agentId, question, at });
    if (this.asks.length > IRIS_MAX_ASKS) this.asks.splice(0, this.asks.length - IRIS_MAX_ASKS);
    return true;
  }

  /** A resposta de uma pergunta conhecida; false se ela não está aqui (não foi vista ao vivo) ou já tinha resposta. */
  reply(id: string, outcome: IrisAskOutcome, reply: string | undefined, at: number): boolean {
    const a = this.asks.find((x) => x.id === id);
    if (!a || a.outcome) return false;
    a.outcome = outcome;
    if (reply) a.reply = reply;
    a.repliedAt = at;
    return true;
  }

  /** Tira as velhas; true se alguma saiu. */
  prune(now: number): boolean {
    const n = this.asks.length;
    this.asks = this.asks.filter((a) => now - a.at < IRIS_ASK_TTL_MS);
    return this.asks.length !== n;
  }

  clear(): void {
    this.asks = [];
  }

  list(): IrisAsk[] {
    return this.asks.map((a) => ({ ...a }));
  }
}
