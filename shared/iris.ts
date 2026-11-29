// Ponte com a Iris (assistente de desktop, repositório assistent-iris): o protocolo entre ela e o Habblaud.
// Coisa só deste fork; o código fica em pastas próprias (shared/iris.ts, server/iris/, client/src/iris/) para o
// `git merge upstream/main` continuar simples. Ver docs/iris.md.
//
// A Iris é quem liga: empurra o estado dela (tarefas de agentes ligadas a cards do My Workflow, humor) a cada
// mudança e a cada ~30 s, empurra as falas e recebe as mensagens escritas no escritório por um callback.
// Nada disso entra em `agents` nem vai ao Habblaud World: fica só em `OfficeSnapshot.iris`.

/** Versão do protocolo; sobe quando um campo muda de sentido. */
export const IRIS_PROTOCOL = 1;

/** Sem receber o estado por este tempo, a Iris aparece como fora do ar. */
export const IRIS_OFFLINE_MS = 75_000;

/** Falas guardadas (a conversa do painel e o balão da personagem). */
export const IRIS_MAX_LINES = 40;
/** Tamanho máximo de uma fala ou mensagem. */
export const IRIS_TEXT_MAX = 4000;
/** Tarefas aceitas num estado. */
export const IRIS_MAX_TASKS = 100;

export type IrisEmotion = 'neutral' | 'joy' | 'surprise' | 'worry' | 'wave';
export type IrisMood = 'idle' | 'listening' | 'thinking' | 'speaking';
/** Os estados de uma tarefa de agente na Iris (src/shared/types.ts, AgentStatus). */
export type IrisTaskStatus = 'working' | 'waiting' | 'done' | 'failed' | 'abandoned';
export type IrisLevel = 'info' | 'success' | 'warn' | 'alert';

/** O card do My Workflow a que a tarefa pertence. */
export interface IrisCard {
  /** Id no My Workflow (ex.: "ado:158303", "local:4fd61b"). */
  id: string;
  /** Referência curta (ex.: "BUG#158303", "L-62"). */
  ref: string;
  title: string;
  project?: string;
  /** Endereço do card na origem (Azure DevOps, GitLab) ou no My Workflow. */
  url?: string;
}

/** Uma tarefa de agente que a Iris acompanha, com o que liga ela ao escritório (sessão e pasta). */
export interface IrisTask {
  id: string;
  title: string;
  status: IrisTaskStatus;
  /** Sessão do Claude Code: casa com `AgentInfo.sessionId`. */
  sessionId?: string;
  /** Pasta de trabalho: casa com `RoomInfo.path`. */
  cwd?: string;
  card?: IrisCard;
  /** Última nota do agente sobre o andamento. */
  note?: string;
  /** Epoch ms da última notícia do agente. */
  updatedAt: number;
}

/** Uma fala na conversa com a Iris (dela ou de quem escreveu no escritório). */
export interface IrisLine {
  id: string;
  from: 'iris' | 'user';
  text: string;
  at: number;
  emotion?: IrisEmotion;
  level?: IrisLevel;
  /** Fala da Iris que responde a uma mensagem do escritório (id da mensagem). */
  replyTo?: string;
  /** Mensagem do escritório: 'sent' até a resposta chegar; 'failed' se a Iris não a recebeu. */
  delivery?: 'sent' | 'answered' | 'failed';
  /** Motivo da falha de entrega. */
  error?: string;
}

/** O que a Iris manda em PUT /api/iris/state. */
export interface IrisStatePush {
  protocol: number;
  name?: string;
  mood?: IrisMood;
  emotion?: IrisEmotion;
  tasks?: IrisTask[];
  /** Endereço do My Workflow, para os links dos cards. */
  workflowUrl?: string;
  /** Para onde o Habblaud entrega as mensagens escritas no escritório (sempre no próprio computador). */
  callback?: { url: string; token: string };
}

/** O que a Iris manda em POST /api/iris/say. */
export interface IrisSayPush {
  id?: string;
  text: string;
  emotion?: IrisEmotion;
  level?: IrisLevel;
  replyTo?: string;
}

/** A Iris no snapshot do escritório (`OfficeSnapshot.iris`). */
export interface IrisInfo {
  online: boolean;
  name: string;
  mood: IrisMood;
  emotion: IrisEmotion;
  /** Dá para escrever para ela pelo escritório agora (online e com callback). */
  canChat: boolean;
  tasks: IrisTask[];
  /** As últimas falas, da mais antiga para a mais recente. */
  lines: IrisLine[];
  workflowUrl?: string;
  /** Epoch ms do último estado recebido. */
  lastSeenAt: number;
}

/** Tarefa ainda aberta (o selo some quando ela termina e o usuário já viu). */
export const irisTaskOpen = (t: IrisTask): boolean => t.status === 'working' || t.status === 'waiting';

/** A tarefa da Iris de um agente: pela sessão; sem sessão conhecida, a aberta mais recente da mesma pasta. */
export function irisTaskFor(iris: IrisInfo | undefined, agent: { sessionId: string; roomId: string; kind: string }): IrisTask | undefined {
  if (!iris || agent.kind !== 'main') return undefined;
  const bySession = iris.tasks.filter((t) => t.sessionId && t.sessionId === agent.sessionId);
  const pick = (list: IrisTask[]) => list.sort((a, b) => Number(irisTaskOpen(b)) - Number(irisTaskOpen(a)) || b.updatedAt - a.updatedAt)[0];
  if (bySession.length) return pick(bySession);
  const room = normPath(agent.roomId);
  return pick(iris.tasks.filter((t) => !t.sessionId && t.cwd && irisTaskOpen(t) && normPath(t.cwd) === room));
}

/** Tarefas abertas com card numa sala (pela pasta). */
export function irisRoomCards(iris: IrisInfo | undefined, roomPath: string): IrisCard[] {
  if (!iris) return [];
  const room = normPath(roomPath);
  const seen = new Map<string, IrisCard>();
  for (const t of iris.tasks) if (t.card && irisTaskOpen(t) && t.cwd && normPath(t.cwd) === room) seen.set(t.card.id, t.card);
  return [...seen.values()];
}

/** Caminho comparável: barras normais, sem barra no fim, sem diferença de maiúsculas no Windows. */
export function normPath(p: string): string {
  const s = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[A-Za-z]:\//.test(s) || /^\/[A-Za-z]:\//.test(s) ? s.replace(/^\//, '').toLowerCase() : s;
}
