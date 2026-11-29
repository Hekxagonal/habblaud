// A Iris no escritório (ver shared/iris.ts e docs/iris.md): o último estado que ela mandou, as falas e a entrega das
// mensagens escritas no painel dela. Tudo em memória: reiniciar o Habblaud só espera o próximo estado da Iris.
import { randomUUID } from 'node:crypto';
import {
  IRIS_MAX_LINES,
  IRIS_MAX_TASKS,
  IRIS_OFFLINE_MS,
  IRIS_PROTOCOL,
  IRIS_TEXT_MAX,
  type IrisCard,
  type IrisEmotion,
  type IrisInfo,
  type IrisLevel,
  type IrisLine,
  type IrisMood,
  type IrisTask,
  type IrisTaskStatus,
} from '../../shared/iris';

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
export type IrisDeliver = (callback: { url: string; token: string }, message: { id: string; text: string }) => Promise<void>;

export interface IrisBridgeDeps {
  onChange: () => void;
  deliver?: IrisDeliver;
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
  private readonly now: () => number;
  private readonly deliver: IrisDeliver;

  constructor(private readonly deps: IrisBridgeDeps) {
    this.now = deps.now ?? Date.now;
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
    this.deps.onChange();
    return { ok: true, protocol: IRIS_PROTOCOL };
  }

  /** DELETE /api/iris/state: a Iris está fechando. */
  goodbye(): void {
    this.lastSeenAt = 0;
    this.callback = undefined;
    this.mood = 'idle';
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
    const callback = this.callback;
    if (!this.online() || !callback) throw new IrisError(503, 'a Iris não está conectada ao escritório agora');
    const line: IrisLine = { id: randomUUID(), from: 'user', text, at: this.now(), delivery: 'sent' };
    this.push(line);
    try {
      await this.deliver(callback, { id: line.id, text });
    } catch (err) {
      line.delivery = 'failed';
      line.error = err instanceof Error ? err.message.slice(0, 200) : 'falha na entrega';
      this.deps.onChange();
    }
    return line;
  }

  /** Chamado pelo relógio do escritório: a Iris some do ar sem estado novo. */
  tick(): void {
    const on = this.online();
    if (on !== this.wasOnline) {
      this.wasOnline = on;
      if (!on) this.mood = 'idle';
      this.deps.onChange();
    }
  }

  /** O que vai no snapshot; ausente enquanto a Iris nunca ligou. */
  info(): IrisInfo | undefined {
    if (!this.seen) return undefined;
    const online = this.online();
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
    };
  }

  private push(line: IrisLine): void {
    this.lines.push(line);
    if (this.lines.length > IRIS_MAX_LINES) this.lines.splice(0, this.lines.length - IRIS_MAX_LINES);
    this.deps.onChange();
  }
}
