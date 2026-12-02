// Ponte com a Iris (assistente de desktop, repositório assistent-iris): o protocolo entre ela e o Habblaud.
// Coisa só deste fork; o código fica em pastas próprias (shared/iris.ts, server/iris/, client/src/iris/) para o
// `git merge upstream/main` continuar simples. Ver docs/iris.md.
//
// A Iris é quem liga: empurra o estado dela (tarefas de agentes ligadas a cards do My Workflow, humor) a cada
// mudança e a cada ~30 s, empurra as falas e recebe as mensagens escritas no escritório por um callback.
// Nada disso entra em `agents` nem vai ao Habblaud World: fica só em `OfficeSnapshot.iris`.

import type { AskQuestion, PermissionAnswer } from './types';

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
  /** Mensagem do escritório: em qual conversa dela entrou. */
  mode?: IrisMode;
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
  /** O que ela está fazendo agora (pensando, respondendo, usando uma ferramenta...). */
  activity?: IrisActivity;
  /** Números de hoje e do consumo da API. */
  stats?: IrisStats;
  /** As duas conversas dela (as últimas mensagens de cada sessão). */
  chat?: Partial<Record<IrisMode, IrisChatMessage[]>>;
  /** A sessão em que ela está agora (onde um pedido falado cai). */
  mode?: IrisMode;
  /** Sessões do Claude Code que ela abriu (criar_sessao_claude). */
  spawned?: IrisSpawned[];
  /** O que ela fez, do mais antigo para o mais recente (pedidos, ferramentas, respostas, avisos). */
  timeline?: IrisTimelineItem[];
  /** Sobe a cada emoção pedida (a mesma emoção pode tocar de novo no Avatar 3D). */
  emotionSeq?: number;
  /** O modelo 3D que ela veste: muda a versão quando ele muda (o Avatar 3D recarrega). */
  avatar?: { version: string };
  /** As perguntas dela ao usuário (pendentes e as respondidas há pouco). */
  questions?: IrisQuestion[];
  /** Celulares que ela liberou na porta remota, pelo IP e até quando (server/iris/phone-pass.ts). */
  phonePasses?: IrisPhonePass[];
  /** O My Workflow está sincronizando agora (a Iris vai ao quadro da recepção; client/src/iris/boards.ts). */
  workflowSyncing?: boolean;
}

/** Um celular liberado pela Iris na porta remota: entra sem login enquanto `until` (epoch ms) não passar. */
export interface IrisPhonePass {
  ip: string;
  until: number;
}

/**
 * Uma pergunta da Iris ao usuário (ferramenta perguntar_ao_usuario dela): opções por posição, como o AskUserQuestion
 * dos agentes. Aparece na conversa dela no perfil (com as opções, para responder por aqui) e, pendente, como o balão
 * "Responder uma pergunta" sobre ela. Vale a primeira resposta (o chat dela no PC, o celular ou aqui).
 */
export interface IrisQuestion {
  id: string;
  mode: IrisMode;
  createdAt: number;
  questions: AskQuestion[];
  /** Já respondida (fica minimizada um tempo): como terminou e o que foi decidido. */
  answered?: { at: number; outcome: string; decisions: string[] };
}

/** O que a página manda em POST /api/iris/answer: as respostas por posição, ou `decline` (prefere não responder). */
export interface IrisAnswerPush {
  id: string;
  answers?: PermissionAnswer[];
  decline?: boolean;
}

/** GET /api/iris/avatar: o modelo 3D dela (os arquivos vêm de /api/iris/avatar/model e /api/iris/avatar/clip/<nome>). */
export interface IrisAvatarMeta {
  version: string;
  format: 'vrm' | 'glb';
  name: string;
  /** Clipes extras do modelo (ex.: idle_flying), pelo nome. */
  clips: string[];
  hologram: boolean;
  hologramOpacity: number;
  breeze: number;
}

/** As duas sessões de conversa da Iris. */
export type IrisMode = 'work' | 'casual';
export const IRIS_MODES: readonly IrisMode[] = ['work', 'casual'];

export interface IrisActivity {
  icon: string;
  text: string;
  /** Epoch ms do começo da atividade. */
  since: number;
  /** Quem pediu (ex.: "você", "o celular", o nome de um agente, "por conta própria"). */
  by?: string;
}

export interface IrisStats {
  /** Hoje (dia local do computador da Iris). */
  toolCallsToday: number;
  tokensInToday: number;
  tokensOutToday: number;
  agentsSpawnedToday: number;
  callsToday: number;
  /** Epoch ms da primeira atividade de hoje (ausente se ainda não fez nada hoje). */
  firstActivityToday?: number;
  /** Consumo da API em US$. */
  costTodayUsd: number;
  costMonthUsd: number;
  /** Orçamento diário (0 = sem limite) e quanto ainda sobra dele hoje. */
  dailyBudgetUsd: number;
  remainingTodayUsd?: number;
}

export interface IrisChatMessage {
  id: string;
  role: 'user' | 'iris';
  text: string;
  at: number;
  /** Aviso dela (tarefa, lembrete), não resposta a um pedido. */
  notice?: boolean;
  /** De onde veio o pedido: 'mobile', 'office' ou o nome de um agente. */
  origin?: string;
  error?: string;
}

export interface IrisSpawned {
  id: string;
  name: string;
  folder: string;
  /** Ref do card do My Workflow, se a sessão foi aberta para um card. */
  card?: string;
  at: number;
  ok: boolean;
  /** Motivo, quando não abriu. */
  error?: string;
}

export interface IrisTimelineItem {
  at: number;
  icon: string;
  text: string;
  kind: 'request' | 'tool' | 'reply' | 'notice' | 'spawn' | 'error';
}

/** O perfil completo (GET /api/iris/profile): o que é pesado demais para ir em todo snapshot. */
export interface IrisProfile {
  chat: Record<IrisMode, IrisChatMessage[]>;
  mode: IrisMode;
  spawned: IrisSpawned[];
  timeline: IrisTimelineItem[];
  /** Igual a IrisInfo.profileRev quando o perfil foi lido. */
  rev: number;
}

/** O que a Iris manda em POST /api/iris/say. */
/** O que a página manda em POST /api/iris/messages. */
export interface IrisMessagePush {
  text: string;
  /** Em qual das conversas dela a mensagem entra (padrão: trabalho). */
  mode?: IrisMode;
}

/** O que o Habblaud entrega no callback da Iris. */
export type IrisDelivery =
  | { kind: 'message'; id: string; text: string; mode: IrisMode }
  | { kind: 'open-chat'; mode: IrisMode }
  | { kind: 'answer'; id: string; answers?: PermissionAnswer[]; decline?: boolean };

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
  activity?: IrisActivity;
  stats?: IrisStats;
  mode: IrisMode;
  /** Muda quando o perfil (chat, sessões abertas, linha do tempo) muda: a página relê GET /api/iris/profile. */
  profileRev: number;
  /** Contagens do perfil, para o resumo sem buscá-lo. */
  spawnedCount: number;
  emotionSeq: number;
  /** Versão do modelo 3D (ausente: ela não informou um modelo). */
  avatarVersion?: string;
  /**
   * Perguntas dos agentes à Iris (mcp__iris__iris_ask) vistas AO VIVO nos transcripts, da mais antiga para a mais nova:
   * a cena do escritório em que o agente vai até ela (client/src/iris/ask-scene.ts). Ausente sem nenhuma recente.
   */
  asks?: IrisAsk[];
  /** As perguntas dela ao usuário (pendentes e as respondidas há pouco). Ausente sem nenhuma. */
  questions?: IrisQuestion[];
  /** O My Workflow está sincronizando agora (só com ela no ar; ausente = não). */
  workflowSyncing?: boolean;
}

/** O desfecho de uma pergunta de agente: ela respondeu, recusou (o `reply` é o motivo) ou a chamada falhou. */
export type IrisAskOutcome = 'answered' | 'refused' | 'failed';

/** Uma pergunta de um agente à Iris (server/iris/asks.ts). Textos já mascarados e cortados. */
export interface IrisAsk {
  /** tool_use id da chamada (único). */
  id: string;
  /** AgentInfo.id de quem perguntou (principal ou subagente). */
  agentId: string;
  question: string;
  /** Epoch ms da chamada. */
  at: number;
  /** Ausente enquanto a resposta não chega. */
  outcome?: IrisAskOutcome;
  /** O `reply` da Iris (a resposta ou o motivo da recusa). */
  reply?: string;
  repliedAt?: number;
}

/** Uma pergunta fica no snapshot por este tempo (a cena inteira cabe nele). */
export const IRIS_ASK_TTL_MS = 90_000;
/** Perguntas guardadas de uma vez. */
export const IRIS_MAX_ASKS = 8;
/** Tamanho máximo da pergunta e da resposta guardadas (o balão corta bem antes). */
export const IRIS_ASK_TEXT_MAX = 400;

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
