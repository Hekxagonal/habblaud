// A Iris no escritório (ver shared/iris.ts e docs/iris.md): o último estado que ela mandou, as falas e a entrega das
// mensagens escritas no painel dela. Tudo em memória: reiniciar o Habblaud só espera o próximo estado da Iris.
import { randomUUID } from 'node:crypto';
import {
  IRIS_MAX_LINES,
  IRIS_MAX_TASKS,
  IRIS_OFFLINE_MS,
  IRIS_PROTOCOL,
  IRIS_TEXT_MAX,
  IRIS_MODES,
  type IrisActivity,
  type IrisCard,
  type IrisChatMessage,
  type IrisDelivery,
  type IrisMode,
  type IrisProfile,
  type IrisSpawned,
  type IrisStats,
  type IrisTimelineItem,
  type IrisEmotion,
  type IrisInfo,
  type IrisLevel,
  type IrisLine,
  type IrisMood,
  type IrisQuestion,
  type IrisTask,
  type IrisTaskStatus,
} from '../../shared/iris';
import { answerSummary, checkAnswers } from '../../shared/answers';
import type { AskQuestion } from '../../shared/types';
import { GITHUB_LIVE_MS } from '../model/office';
import { IrisAskLog, type IrisAskSignal } from './asks';
import { IrisPhonePasses } from './phone-pass';

const EMOTIONS: readonly IrisEmotion[] = ['neutral', 'joy', 'surprise', 'worry', 'wave'];
const MOODS: readonly IrisMood[] = ['idle', 'listening', 'thinking', 'speaking'];
const STATUSES: readonly IrisTaskStatus[] = ['working', 'waiting', 'done', 'failed', 'abandoned'];
const LEVELS: readonly IrisLevel[] = ['info', 'success', 'warn', 'alert'];
const DELIVERY_TIMEOUT_MS = 8_000;

export class IrisError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Entrega uma mensagem do escritório à Iris (POST no callback dela). Trocável nos testes. */
export type IrisDeliver = (callback: { url: string; token: string }, message: IrisDelivery) => Promise<void>;

const MAX_CHAT = 40;
const MAX_SPAWNED = 30;
const MAX_TIMELINE = 200;
const TIMELINE_KINDS: readonly IrisTimelineItem['kind'][] = ['request', 'tool', 'reply', 'notice', 'spawn', 'error'];
const ROLES = ['user', 'iris'] as const;

export interface IrisBridgeDeps {
  onChange: () => void;
  deliver?: IrisDeliver;
  /** Busca de arquivo do modelo 3D na Iris (trocável nos testes). */
  fetchAvatar?: (url: string, headers: Record<string, string>) => Promise<{ status: number; type: string; body: Buffer; etag?: string }>;
  now?: () => number;
}

const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined => (list.includes(v as T) ? (v as T) : undefined);

/** Só endereços deste computador: o Habblaud nunca entrega mensagens para fora. */
export function localCallback(raw: unknown): { url: string; token: string } | undefined {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined;
  const url = str(r?.url, 300);
  const token = str(r?.token, 300);
  if (!url || !token) return undefined;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return undefined;
  } catch {
    return undefined;
  }
  return { url, token };
}

function parseCard(raw: unknown): IrisCard | undefined {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined;
  const id = str(r?.id, 200);
  const ref = str(r?.ref, 80);
  if (!id || !ref) return undefined;
  const url = str(r?.url, 500);
  return {
    id,
    ref,
    title: str(r?.title, 300) ?? ref,
    ...(str(r?.project, 120) ? { project: str(r?.project, 120) } : {}),
    ...(url && /^https?:\/\//i.test(url) ? { url } : {}),
  };
}

export function parseTask(raw: unknown): IrisTask | undefined {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined;
  const id = str(r?.id, 120);
  const status = oneOf(r?.status, STATUSES);
  if (!id || !status) return undefined;
  const updatedAt = typeof r?.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : Date.parse(String(r?.updatedAt ?? '')) || 0;
  const card = parseCard(r?.card);
  const sessionId = str(r?.sessionId, 120);
  const cwd = str(r?.cwd, 1000);
  const note = str(r?.note, 500);
  return {
    id,
    title: str(r?.title, 300) ?? id,
    status,
    updatedAt,
    ...(sessionId ? { sessionId } : {}),
    ...(cwd ? { cwd } : {}),
    ...(card ? { card } : {}),
    ...(note ? { note } : {}),
  };
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
const epoch = (v: unknown): number | undefined => num(v) ?? (Date.parse(String(v ?? '')) || undefined);
const rec = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const list = <T>(v: unknown, max: number, parse: (x: unknown) => T | undefined): T[] =>
  Array.isArray(v) ? v.slice(-max).map(parse).filter((x): x is T => x !== undefined) : [];

export function parseActivity(raw: unknown): IrisActivity | undefined {
  const r = rec(raw);
  const text = str(r?.text, 120);
  if (!r || !text) return undefined;
  const by = str(r.by, 60);
  return { icon: str(r.icon, 8) ?? '•', text, since: epoch(r.since) ?? 0, ...(by ? { by } : {}) };
}

export function parseStats(raw: unknown): IrisStats | undefined {
  const r = rec(raw);
  if (!r) return undefined;
  const n = (k: string) => num(r[k]) ?? 0;
  const first = epoch(r.firstActivityToday);
  const remaining = num(r.remainingTodayUsd);
  return {
    toolCallsToday: n('toolCallsToday'),
    tokensInToday: n('tokensInToday'),
    tokensOutToday: n('tokensOutToday'),
    agentsSpawnedToday: n('agentsSpawnedToday'),
    callsToday: n('callsToday'),
    costTodayUsd: n('costTodayUsd'),
    costMonthUsd: n('costMonthUsd'),
    dailyBudgetUsd: n('dailyBudgetUsd'),
    ...(first ? { firstActivityToday: first } : {}),
    ...(remaining !== undefined ? { remainingTodayUsd: remaining } : {}),
  };
}

function parseChat(raw: unknown): IrisChatMessage | undefined {
  const r = rec(raw);
  const id = str(r?.id, 80);
  const role = oneOf(r?.role, ROLES);
  const text = typeof r?.text === 'string' ? r.text.slice(0, IRIS_TEXT_MAX) : undefined;
  if (!r || !id || !role || text === undefined) return undefined;
  const origin = str(r.origin, 60);
  const error = str(r.error, 300);
  return { id, role, text, at: epoch(r.at) ?? 0, ...(r.notice === true ? { notice: true } : {}), ...(origin ? { origin } : {}), ...(error ? { error } : {}) };
}

function parseSpawned(raw: unknown): IrisSpawned | undefined {
  const r = rec(raw);
  const id = str(r?.id, 80);
  if (!r || !id) return undefined;
  const card = str(r.card, 80);
  const error = str(r.error, 300);
  return { id, name: str(r.name, 80) ?? id, folder: str(r.folder, 1000) ?? '', at: epoch(r.at) ?? 0, ok: r.ok !== false, ...(card ? { card } : {}), ...(error ? { error } : {}) };
}

function parseTimeline(raw: unknown): IrisTimelineItem | undefined {
  const r = rec(raw);
  const text = str(r?.text, 200);
  const kind = oneOf(r?.kind, TIMELINE_KINDS);
  if (!r || !text || !kind) return undefined;
  return { at: epoch(r.at) ?? 0, icon: str(r.icon, 8) ?? '•', text, kind };
}

const MAX_QUESTIONS = 10;

function parseAskQuestion(raw: unknown): AskQuestion | undefined {
  const r = rec(raw);
  const question = str(r?.question, 300);
  if (!r || !question || typeof r.index !== 'number' || !Number.isInteger(r.index) || r.index < 0) return undefined;
  const options = (Array.isArray(r.options) ? r.options.slice(0, 8) : [])
    .map((o) => {
      const x = rec(o);
      const label = str(x?.label, 80);
      if (!x || !label || typeof x.index !== 'number' || !Number.isInteger(x.index) || x.index < 0) return undefined;
      const description = str(x.description, 200);
      return { index: x.index, label, ...(description ? { description } : {}) };
    })
    .filter((o): o is AskQuestion['options'][number] => !!o);
  if (!options.length) return undefined;
  const header = str(r.header, 30);
  return { index: r.index, question, ...(header ? { header } : {}), ...(r.multiSelect === true ? { multiSelect: true } : {}), options };
}

/** Uma pergunta da Iris ao usuário (IrisStatePush.questions). */
export function parseQuestion(raw: unknown): IrisQuestion | undefined {
  const r = rec(raw);
  const id = str(r?.id, 80);
  const questions = (Array.isArray(r?.questions) ? r.questions.slice(0, 4) : []).map(parseAskQuestion).filter((q): q is AskQuestion => !!q);
  if (!r || !id || !questions.length) return undefined;
  const a = rec(r.answered);
  return {
    id,
    mode: oneOf(r.mode, IRIS_MODES) ?? 'work',
    createdAt: epoch(r.createdAt) ?? 0,
    questions,
    ...(a ? { answered: { at: epoch(a.at) ?? 0, outcome: str(a.outcome, 200) ?? '', decisions: (Array.isArray(a.decisions) ? a.decisions : []).slice(0, 4).map((d) => str(d, 300)).filter((d): d is string => !!d) } } : {}),
  };
}

export const defaultDeliver: IrisDeliver = async (callback, message) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), DELIVERY_TIMEOUT_MS);
  try {
    const res = await fetch(callback.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${callback.token}` },
      body: JSON.stringify({ ...message, from: 'habblaud' }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`a Iris respondeu ${res.status}`);
  } finally {
    clearTimeout(timer);
  }
};

export class IrisBridge {
  private seen = false;
  private lastSeenAt = 0;
  private name = 'Iris';
  private mood: IrisMood = 'idle';
  private emotion: IrisEmotion = 'neutral';
  private tasks: IrisTask[] = [];
  private lines: IrisLine[] = [];
  private workflowUrl: string | undefined;
  private callback: { url: string; token: string } | undefined;
  private wasOnline = false;
  private activity: IrisActivity | undefined;
  private stats: IrisStats | undefined;
  private mode: IrisMode = 'work';
  /** O My Workflow sincronizando (o quadro da recepção; client/src/iris/boards.ts). */
  private workflowSyncing = false;
  private chat: Record<IrisMode, IrisChatMessage[]> = { work: [], casual: [] };
  private spawned: IrisSpawned[] = [];
  private timeline: IrisTimelineItem[] = [];
  private profileRev = 0;
  private emotionSeq = 0;
  private avatarVersion: string | undefined;
  private profileKey = '';
  /** As perguntas dela ao usuário (pendentes e as respondidas há pouco). */
  private questions: IrisQuestion[] = [];
  /** As perguntas dos agentes vistas ao vivo (a cena do escritório; asks.ts). */
  private readonly asks = new IrisAskLog();
  private readonly now: () => number;
  /** Os celulares liberados por ela na porta remota (phone-pass.ts). */
  readonly phonePasses: IrisPhonePasses;
  private readonly deliver: IrisDeliver;

  constructor(private readonly deps: IrisBridgeDeps) {
    this.now = deps.now ?? Date.now;
    this.phonePasses = new IrisPhonePasses(this.now);
    this.deliver = deps.deliver ?? defaultDeliver;
  }

  private online(now = this.now()): boolean {
    return this.seen && now - this.lastSeenAt < IRIS_OFFLINE_MS;
  }

  /** PUT /api/iris/state. */
  setState(raw: unknown): { ok: true; protocol: number } {
    const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    if (typeof r.protocol !== 'number' || r.protocol > IRIS_PROTOCOL) {
      throw new IrisError(400, `protocolo da Iris não suportado (este Habblaud fala o ${IRIS_PROTOCOL})`);
    }
    this.seen = true;
    this.lastSeenAt = this.now();
    this.wasOnline = true;
    this.name = str(r.name, 40) ?? this.name;
    this.mood = oneOf(r.mood, MOODS) ?? this.mood;
    this.emotion = oneOf(r.emotion, EMOTIONS) ?? this.emotion;
    if (Array.isArray(r.tasks)) this.tasks = r.tasks.slice(0, IRIS_MAX_TASKS).map(parseTask).filter((t): t is IrisTask => !!t);
    const wf = str(r.workflowUrl, 300);
    this.workflowUrl = wf && /^https?:\/\//i.test(wf) ? wf : undefined;
    if ('callback' in r) this.callback = localCallback(r.callback);
    if ('activity' in r) this.activity = parseActivity(r.activity);
    if ('stats' in r) this.stats = parseStats(r.stats);
    if ('workflowSyncing' in r) this.workflowSyncing = r.workflowSyncing === true;
    this.mode = oneOf(r.mode, IRIS_MODES) ?? this.mode;
    this.emotionSeq = num(r.emotionSeq) ?? this.emotionSeq;
    if ('avatar' in r) this.avatarVersion = str(rec(r.avatar)?.version, 300);
    const chat = rec(r.chat);
    if (chat) for (const m of IRIS_MODES) if (m in chat) this.chat[m] = list(chat[m], MAX_CHAT, parseChat);
    if ('spawned' in r) this.spawned = list(r.spawned, MAX_SPAWNED, parseSpawned);
    if ('timeline' in r) this.timeline = list(r.timeline, MAX_TIMELINE, parseTimeline);
    if ('questions' in r) this.questions = list(r.questions, MAX_QUESTIONS, parseQuestion);
    if ('phonePasses' in r) this.phonePasses.set(r.phonePasses);
    // O perfil só "muda" (e a página relê) quando o conteúdo muda de fato.
    const key = JSON.stringify([this.chat, this.mode, this.spawned, this.timeline]);
    if (key !== this.profileKey) {
      this.profileKey = key;
      this.profileRev++;
    }
    this.deps.onChange();
    return { ok: true, protocol: IRIS_PROTOCOL };
  }

  /** DELETE /api/iris/state: a Iris está fechando. */
  goodbye(): void {
    this.lastSeenAt = 0;
    this.callback = undefined;
    this.mood = 'idle';
    this.asks.clear();
    this.deps.onChange();
  }

  /** POST /api/iris/say: uma fala da Iris (aviso, comentário ou resposta a uma mensagem do escritório). */
  say(raw: unknown): IrisLine {
    const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const text = str(r.text, IRIS_TEXT_MAX);
    if (!text) throw new IrisError(400, 'esperado {text}');
    const replyTo = str(r.replyTo, 80);
    const line: IrisLine = {
      id: str(r.id, 80) ?? randomUUID(),
      from: 'iris',
      text,
      at: this.now(),
      ...(oneOf(r.emotion, EMOTIONS) ? { emotion: oneOf(r.emotion, EMOTIONS) } : {}),
      ...(oneOf(r.level, LEVELS) ? { level: oneOf(r.level, LEVELS) } : {}),
      ...(replyTo ? { replyTo } : {}),
    };
    if (this.lines.some((l) => l.id === line.id)) return line;
    if (replyTo) {
      const asked = this.lines.find((l) => l.id === replyTo && l.from === 'user');
      if (asked) asked.delivery = 'answered';
    }
    this.push(line);
    return line;
  }

  /** POST /api/iris/messages: alguém escreveu para a Iris no escritório. */
  async message(raw: unknown): Promise<IrisLine> {
    const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const text = str(r.text, IRIS_TEXT_MAX);
    if (!text) throw new IrisError(400, 'esperado {text}');
    const mode = oneOf(r.mode, IRIS_MODES) ?? 'work';
    const callback = this.callback;
    if (!this.online() || !callback) throw new IrisError(503, 'a Iris não está conectada ao escritório agora');
    const line: IrisLine = { id: randomUUID(), from: 'user', text, at: this.now(), delivery: 'sent', mode };
    this.push(line);
    try {
      await this.deliver(callback, { kind: 'message', id: line.id, text, mode });
    } catch (err) {
      line.delivery = 'failed';
      line.error = err instanceof Error ? err.message.slice(0, 200) : 'falha na entrega';
      this.deps.onChange();
    }
    return line;
  }

  /** POST /api/iris/open-chat: pede à Iris para abrir a janela de chat dela no computador, na sessão escolhida. */
  async openChat(raw: unknown): Promise<{ ok: true; mode: IrisMode }> {
    const mode = oneOf(rec(raw)?.mode, IRIS_MODES) ?? this.mode;
    const callback = this.callback;
    if (!this.online() || !callback) throw new IrisError(503, 'a Iris não está conectada ao escritório agora');
    try {
      await this.deliver(callback, { kind: 'open-chat', mode });
    } catch (err) {
      throw new IrisError(502, err instanceof Error ? err.message.slice(0, 200) : 'falha na entrega');
    }
    return { ok: true, mode };
  }

  /**
   * POST /api/iris/answer: a resposta do usuário, dada aqui, a uma pergunta da Iris. Vai ao callback dela, que decide
   * (vale a primeira resposta: 409 se já respondida em outro lugar). Respondida, a pergunta já aparece minimizada.
   */
  async answer(raw: unknown): Promise<{ ok: true }> {
    const r = rec(raw);
    const q = this.questions.find((x) => x.id === str(r?.id, 80));
    if (!q) throw new IrisError(404, 'pergunta desconhecida: já foi respondida ou a Iris a retirou');
    if (q.answered) throw new IrisError(409, 'esta pergunta já foi respondida');
    const decline = r?.decline === true;
    const answers = decline ? undefined : checkAnswers(q.questions, r?.answers as never);
    if (!decline && !answers) throw new IrisError(400, 'resposta que não serve para esta pergunta (cada pergunta uma vez, com as opções dela)');
    const callback = this.callback;
    if (!this.online() || !callback) throw new IrisError(503, 'a Iris não está conectada ao escritório agora');
    try {
      await this.deliver(callback, { kind: 'answer', id: q.id, ...(answers ? { answers } : { decline: true }) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/ 409$/.test(msg)) throw new IrisError(409, 'esta pergunta já foi respondida em outro lugar');
      throw new IrisError(502, msg.slice(0, 200) || 'falha na entrega');
    }
    q.answered = {
      at: this.now(),
      outcome: decline ? '🚫 Você preferiu não responder (no escritório).' : '💬 Respondido no escritório.',
      decisions: answers ? answerSummary(q.questions, answers).split(' · ') : [],
    };
    this.deps.onChange();
    return { ok: true };
  }

  /**
   * GET /api/iris/avatar*: busca na Iris (GET <callback>/../avatar*, com o mesmo token) o modelo 3D dela e os clipes.
   * A página nunca fala direto com a Iris; o servidor repassa. `etag` permite 304.
   */
  async avatar(sub: string, etag?: string): Promise<{ status: number; type: string; body: Buffer; etag?: string }> {
    const callback = this.callback;
    if (!this.online() || !callback) throw new IrisError(503, 'a Iris não está conectada ao escritório agora');
    if (sub !== '' && sub !== '/model' && !/^\/clip\/[A-Za-z0-9_-]{1,40}$/.test(sub)) throw new IrisError(404, 'rota desconhecida');
    const url = new URL(`/avatar${sub}`, callback.url).toString();
    const res = await this.fetchAvatar(url, { Authorization: `Bearer ${callback.token}`, ...(etag ? { 'If-None-Match': etag } : {}) });
    return res;
  }

  private async fetchAvatar(url: string, headers: Record<string, string>): Promise<{ status: number; type: string; body: Buffer; etag?: string }> {
    if (this.deps.fetchAvatar) return this.deps.fetchAvatar(url, headers);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    try {
      const res = await fetch(url, { headers, signal: ctrl.signal });
      const tag = res.headers.get('etag') ?? undefined;
      return { status: res.status, type: res.headers.get('content-type') ?? 'application/octet-stream', body: Buffer.from(await res.arrayBuffer()), ...(tag ? { etag: tag } : {}) };
    } catch (err) {
      throw new IrisError(502, err instanceof Error ? err.message.slice(0, 200) : 'falha ao buscar o modelo');
    } finally {
      clearTimeout(timer);
    }
  }

  /** GET /api/iris/profile: as conversas, as sessões abertas e a linha do tempo. */
  profile(): IrisProfile | undefined {
    if (!this.seen) return undefined;
    return {
      chat: { work: this.chat.work.map((m) => ({ ...m })), casual: this.chat.casual.map((m) => ({ ...m })) },
      mode: this.mode,
      spawned: this.spawned.map((x) => ({ ...x })),
      timeline: this.timeline.map((x) => ({ ...x })),
      rev: this.profileRev,
    };
  }

  /**
   * Pergunta de um agente à Iris (iris_ask) ou a resposta dela, vista no transcript (server/iris/asks.ts). Só a que
   * chega ao vivo, com a Iris no ar, entra (a carga inicial e as linhas antigas, não: o critério dos eventos do GitHub);
   * a resposta só vale para uma pergunta que entrou.
   */
  agentAsk(agentId: string, sig: IrisAskSignal, at: number, live: boolean): void {
    const now = this.now();
    if (sig.type === 'irisAsk') {
      if (!live || now - at >= GITHUB_LIVE_MS || !this.online(now)) return;
      if (this.asks.ask(agentId, sig.toolUseId, sig.question, at)) this.deps.onChange();
      return;
    }
    if (this.asks.reply(sig.toolUseId, sig.outcome, sig.reply, at)) this.deps.onChange();
  }

  /** Chamado pelo relógio do escritório: a Iris some do ar sem estado novo; as perguntas velhas saem. */
  tick(): void {
    const on = this.online();
    if (on !== this.wasOnline) {
      this.wasOnline = on;
      if (!on) {
        this.mood = 'idle';
        this.asks.clear();
      }
      this.deps.onChange();
    }
    if (this.asks.prune(this.now())) this.deps.onChange();
  }

  /** O que vai no snapshot; ausente enquanto a Iris nunca ligou. */
  info(): IrisInfo | undefined {
    if (!this.seen) return undefined;
    const online = this.online();
    const asks = this.asks.list();
    return {
      online,
      name: this.name,
      mood: online ? this.mood : 'idle',
      emotion: this.emotion,
      canChat: online && !!this.callback,
      tasks: this.tasks.map((t) => ({ ...t, ...(t.card ? { card: { ...t.card } } : {}) })),
      lines: this.lines.map((l) => ({ ...l })),
      ...(this.workflowUrl ? { workflowUrl: this.workflowUrl } : {}),
      lastSeenAt: this.lastSeenAt,
      ...(online && this.activity ? { activity: { ...this.activity } } : {}),
      ...(online && this.workflowSyncing ? { workflowSyncing: true } : {}),
      ...(this.stats ? { stats: { ...this.stats } } : {}),
      mode: this.mode,
      profileRev: this.profileRev,
      spawnedCount: this.spawned.length,
      emotionSeq: this.emotionSeq,
      ...(this.avatarVersion ? { avatarVersion: this.avatarVersion } : {}),
      ...(online && asks.length ? { asks } : {}),
      ...(this.questions.length ? { questions: this.questions.map((q) => ({ ...q, questions: q.questions.map((x) => ({ ...x, options: x.options.map((o) => ({ ...o })) })), ...(q.answered ? { answered: { ...q.answered, decisions: [...q.answered.decisions] } } : {}) })) } : {}),
    };
  }

  private push(line: IrisLine): void {
    this.lines.push(line);
    if (this.lines.length > IRIS_MAX_LINES) this.lines.splice(0, this.lines.length - IRIS_MAX_LINES);
    this.deps.onChange();
  }
}
