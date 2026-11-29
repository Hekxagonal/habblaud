// Fork (Iris): regras puras do lado do navegador (sem DOM nem canvas). A Iris fica atrás do balcão da recepção
// (iris/stage.ts), fala por balões e tem um painel de conversa (iris/ui/panel.ts); os agentes com tarefa dela ganham o
// selo do card (iris/ui/badge.ts) e as salas, os refs dos cards abertos na placa. Protocolo em shared/iris.ts.
import { irisRoomCards, irisTaskOpen, type IrisCard, type IrisInfo, type IrisLine, type IrisTask, type IrisTaskStatus } from '../../../shared/iris';
import { tr } from '../../../shared/i18n';

/** Id da personagem (nunca um id de agente: nem do escritório local, nem `world:`, nem o visitante). */
export const IRIS_ID = 'iris:recepcao';
/** Cor própria do crachá da Iris (cordão, selo da etiqueta e destaques do painel). */
export const IRIS_LANYARD = '#9b6bff';

/** O balão da fala fica na tela de 5 a 12 s, proporcional ao tamanho do texto. */
export const SAY_MIN_MS = 5_000;
export const SAY_MAX_MS = 12_000;
/** Texto mais longo que isto é cortado no balão (o painel mostra a fala inteira). */
export const BUBBLE_TEXT_MAX = 120;
/** Falas novas esperando a vez do balão (as mais antigas saem quando chegam muitas de uma vez). */
export const SAY_QUEUE_MAX = 3;

/** Quanto tempo a fala fica no balão. */
export function sayDurationMs(text: string): number {
  return Math.round(Math.min(SAY_MAX_MS, Math.max(SAY_MIN_MS, 2_500 + text.trim().length * 65)));
}

/** Texto do balão: uma linha só (sem quebras nem espaços repetidos), cortado com reticências. */
export function bubbleText(text: string, max = BUBBLE_TEXT_MAX): string {
  const s = text.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/**
 * Quais falas da Iris são novas. Na primeira chamada (o primeiro snapshot depois de carregar a página) só marca como
 * vistas as que já existiam: quem abre o escritório não ouve a conversa de antes. Compara pelo id (e guarda só os ids
 * que ainda estão na lista, que o servidor limita a IRIS_MAX_LINES).
 */
export class IrisLineTracker {
  private seen = new Set<string>();
  private primed = false;

  take(lines: readonly IrisLine[] | undefined): IrisLine[] {
    const list = lines ?? [];
    const fresh = this.primed ? list.filter((l) => l.from === 'iris' && !this.seen.has(l.id)) : [];
    this.primed = true;
    this.seen = new Set(list.map((l) => l.id));
    return fresh;
  }
}

/** Rótulo da sala na placa/pílula: o nome real seguido dos refs dos cards abertos nela ("habblaud · L-62"). */
export function roomLabel(name: string, cards: readonly Pick<IrisCard, 'ref'>[]): string {
  const refs = [...new Set(cards.map((c) => c.ref))];
  return refs.length ? `${name} · ${refs.join(', ')}` : name;
}

/** O rótulo da sala com a Iris do snapshot (sem Iris, o nome de sempre). */
export function irisRoomLabel(room: { name: string; path: string }, iris: IrisInfo | undefined): string {
  return iris ? roomLabel(room.name, irisRoomCards(iris, room.path)) : room.name;
}

/** Estado de uma tarefa da Iris, em palavras. */
export function taskStatusLabel(status: IrisTaskStatus): string {
  switch (status) {
    case 'working':
      return tr('trabalhando');
    case 'waiting':
      return tr('esperando');
    case 'done':
      return tr('concluída');
    case 'failed':
      return tr('falhou');
    default:
      return tr('abandonada');
  }
}

/** Texto curto do selo: o ref do card ou, sem card, "Iris". */
export function taskChipText(task: IrisTask): string {
  return task.card?.ref ?? 'Iris';
}

/** Dica (title) do selo: card, tarefa, estado e a última nota. */
export function taskChipTitle(task: IrisTask): string {
  const head = task.card ? `${task.card.ref} · ${task.card.title}` : tr('Tarefa da Iris');
  const lines = [head, `${task.title} (${taskStatusLabel(task.status)})`];
  if (task.note) lines.push(task.note);
  return lines.join('\n');
}

/** Tarefas que o painel lista: as abertas primeiro, depois as mais recentes. */
export function panelTasks(iris: IrisInfo | undefined, max = 8): IrisTask[] {
  if (!iris) return [];
  return [...iris.tasks].filter(irisTaskOpen).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, max);
}

/** Marca de entrega de uma mensagem do escritório ('' para as falas da Iris). */
export function deliveryLabel(line: IrisLine): string {
  if (line.from !== 'user') return '';
  if (line.delivery === 'failed') return line.error ? tr('não entregue: {0}', [line.error]) : tr('não entregue');
  if (line.delivery === 'answered') return tr('respondida');
  return tr('entregue');
}

/** Pode escrever para a Iris agora? Devolve null (pode) ou o motivo de não poder. */
export function chatBlocked(iris: IrisInfo | undefined, o: { mock: boolean; replaying: boolean }): string | null {
  if (o.mock) return tr('A conversa com a Iris não funciona no modo demonstração.');
  if (o.replaying) return tr('Volte ao vivo para conversar com a Iris.');
  if (!iris || !iris.online) return tr('A Iris está fora do ar.');
  if (!iris.canChat) return tr('A Iris está no ar, mas não recebe mensagens pelo escritório agora.');
  return null;
}

/** Mensagem de erro de POST /api/iris/messages. */
export function sendErrorText(status: number, body: unknown): string {
  const err = (body as { error?: unknown } | null)?.error;
  if (status === 503) return tr('A Iris não está conectada ao escritório agora.');
  if (status === 403) return tr('Só dá para conversar com a Iris pelo próprio computador.');
  return typeof err === 'string' && err ? err : tr('erro {0}', [status]);
}

/** A Iris espera uma resposta do usuário (o balão "Responder uma pergunta" sobre ela). */
export function irisAsking(iris: Pick<IrisInfo, 'online' | 'questions'> | undefined): boolean {
  return !!iris?.online && !!iris.questions?.some((q) => !q.answered);
}
