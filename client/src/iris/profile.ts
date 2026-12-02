// Fork (Iris): regras puras do perfil da Iris na gaveta da direita (iris/ui/profile.ts): números de hoje e do consumo,
// a conversa da sessão escolhida com as mensagens mandadas daqui ainda pendentes, a linha do tempo, as sessões que
// ela abriu e onde ela está no escritório. Sem DOM nem canvas (testado em profile.test.ts).
import type { IrisActivity, IrisChatMessage, IrisLine, IrisMode, IrisProfile, IrisQuestion, IrisSpawned, IrisStats, IrisTimelineItem } from '../../../shared/iris';
import { intlLocale, tr } from '../../../shared/i18n';
import { formatClock, formatInt, formatTokens, formatUSD, relativeTime } from '../ui/format';
import { KINDS, type GatherKind, type Program } from '../world/social/gathering';
import type { IrisSolo } from './lines';
import { sendErrorText } from './model';
import type { IrisRound, IrisWhere } from './stage';

/** Sem valor (início do dia sem atividade, saldo sem orçamento). */
export const NO_VALUE = '—';

const usd4 = new Intl.NumberFormat(intlLocale(), { style: 'currency', currency: 'USD', minimumFractionDigits: 4, maximumFractionDigits: 4 });

/** Dinheiro: 2 casas ("US$ 1,23"); abaixo de 1 centavo, 4 ("US$ 0,0042"), para o gasto pequeno não virar zero. */
export function formatIrisUsd(n: number): string {
  const v = Number.isFinite(n) ? n : 0;
  if (v !== 0 && Math.abs(v) < 0.01) return usd4.format(v).replace(/ /g, ' ');
  return formatUSD(v);
}

/** As duas sessões de conversa, em palavras. */
export function modeLabel(mode: IrisMode): string {
  return mode === 'casual' ? tr('Casual') : tr('Trabalho');
}

// ---------------------------------------------------------------- estatísticas

export interface IrisStatsView {
  today: { tools: string; tokensIn: string; tokensOut: string; spawned: string; start: string };
  usage: { month: string; today: string; remaining: string; caption: string };
}

/** Os números da seção Estatísticas (null = a Iris ainda não mandou números). */
export function irisStatsView(s: IrisStats | undefined): IrisStatsView | null {
  if (!s) return null;
  const budget = s.dailyBudgetUsd > 0 ? s.dailyBudgetUsd : 0;
  const remaining = budget > 0 ? (s.remainingTodayUsd ?? Math.max(0, budget - s.costTodayUsd)) : null;
  return {
    today: {
      tools: formatInt(s.toolCallsToday),
      tokensIn: formatTokens(s.tokensInToday),
      tokensOut: formatTokens(s.tokensOutToday),
      spawned: formatInt(s.agentsSpawnedToday),
      start: s.firstActivityToday ? formatClock(s.firstActivityToday, false) : NO_VALUE,
    },
    usage: {
      month: formatIrisUsd(s.costMonthUsd),
      today: formatIrisUsd(s.costTodayUsd),
      remaining: remaining === null ? NO_VALUE : formatIrisUsd(remaining),
      caption: budget > 0 ? tr('do orçamento diário de {0}', [formatIrisUsd(budget)]) : tr('sem orçamento diário'),
    },
  };
}

// ---------------------------------------------------------------- conversa

/** De onde veio o pedido, em palavras ('mobile', 'office' ou o nome do agente). */
export function originLabel(origin: string | undefined): string {
  if (!origin) return '';
  if (origin === 'mobile') return tr('celular');
  if (origin === 'office') return tr('escritório');
  return origin;
}

/** Uma bolha da conversa no painel. */
export interface IrisChatItem {
  key: string;
  /** user = à direita; iris = à esquerda. */
  side: 'user' | 'iris';
  text: string;
  at: number;
  notice: boolean;
  /** Etiqueta da origem ('' sem origem). */
  origin: string;
  /** Erro da mensagem (vermelho). */
  error: string;
  /** Mandada daqui e ainda fora da conversa de verdade: a marca de entrega ('' = mensagem da conversa). */
  pending: '' | 'sent' | 'answered' | 'failed';
}

/** Mensagem do escritório que pode já ter entrado na conversa da Iris (pelo id ou pelo texto, logo depois de mandada). */
const SAME_MESSAGE_SLACK_MS = 120_000;

function sameText(a: string, b: string): boolean {
  return a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
}

/** A mensagem mandada daqui já está na conversa de verdade (ela mesma, ou a resposta dela)? */
function settled(line: IrisLine, chat: readonly IrisChatMessage[], lines: readonly IrisLine[]): boolean {
  if (chat.some((m) => m.id === line.id)) return true;
  if (chat.some((m) => m.role === 'user' && m.at >= line.at - SAME_MESSAGE_SLACK_MS && sameText(m.text, line.text))) return true;
  const reply = lines.find((l) => l.from === 'iris' && l.replyTo === line.id);
  return !!reply && chat.some((m) => m.role === 'iris' && sameText(m.text, reply.text));
}

/**
 * A conversa da sessão `mode`: as mensagens do perfil (da mais antiga para a mais recente) e, no fim, as mandadas daqui
 * (IrisLine from='user' do snapshot, na mesma sessão) que ainda não entraram nela.
 */
export function chatItems(profile: Pick<IrisProfile, 'chat'> | null | undefined, lines: readonly IrisLine[] | undefined, mode: IrisMode): IrisChatItem[] {
  const chat = [...(profile?.chat[mode] ?? [])].map((m, i) => ({ m, i })).sort((a, b) => a.m.at - b.m.at || a.i - b.i).map((x) => x.m);
  const out: IrisChatItem[] = chat.map((m) => ({
    key: `c:${m.id}`,
    side: m.role === 'user' ? 'user' : 'iris',
    text: m.text,
    at: m.at,
    notice: !!m.notice,
    origin: originLabel(m.origin),
    error: m.error ?? '',
    pending: '',
  }));
  const all = lines ?? [];
  const pending = all.filter((l) => l.from === 'user' && (l.mode ?? 'work') === mode && !settled(l, chat, all)).sort((a, b) => a.at - b.at);
  for (const l of pending) {
    out.push({
      key: `p:${l.id}`,
      side: 'user',
      text: l.text,
      at: l.at,
      notice: false,
      origin: originLabel('office'),
      error: l.delivery === 'failed' ? (l.error ?? tr('falha na entrega')) : '',
      pending: l.delivery ?? 'sent',
    });
  }
  return out;
}

// ---------------------------------------------------------------- linha do tempo e sessões abertas

/** A linha do tempo da mais recente para a mais antiga (no mesmo instante, a que veio depois primeiro). */
export function timelineItems(items: readonly IrisTimelineItem[] | undefined): IrisTimelineItem[] {
  return (items ?? [])
    .map((t, i) => ({ t, i }))
    .sort((a, b) => b.t.at - a.t.at || b.i - a.i)
    .map((x) => x.t);
}

/** As sessões que ela abriu, das mais recentes para as mais antigas. */
export function spawnedItems(list: readonly IrisSpawned[] | undefined): IrisSpawned[] {
  return (list ?? [])
    .map((s, i) => ({ s, i }))
    .sort((a, b) => b.s.at - a.s.at || b.i - a.i)
    .map((x) => x.s);
}

/** Abriu ou o motivo de não ter aberto. */
export function spawnedResult(s: Pick<IrisSpawned, 'ok' | 'error'>): string {
  if (s.ok) return tr('abriu');
  return s.error ? tr('não abriu: {0}', [s.error]) : tr('não abriu');
}

// ---------------------------------------------------------------- agora

/** O "fazendo agora": ícone, texto e "há 2 min · pedido de: você" (null = sem atividade informada). */
export function activityView(a: IrisActivity | undefined, now: number): { icon: string; text: string; meta: string } | null {
  if (!a || !a.text.trim()) return null;
  const parts = [relativeTime(a.since, now)];
  if (a.by) parts.push(tr('pedido de: {0}', [a.by]));
  return { icon: a.icon || '·', text: a.text, meta: parts.join(' · ') };
}

// ---------------------------------------------------------------- vida social

function programLabel(p: Program): string {
  return p === 'futebol' ? tr('futebol') : p === 'novela' ? tr('novela') : tr('desenho');
}

/** "📺 Vendo futebol na TV" (o rótulo de uma roda, como na vida social dos agentes). */
export function roundLabel(kind: GatherKind, program: Program | null): string {
  const info = KINDS[kind];
  const label = kind === 'tv' && program ? tr('Vendo {0} na TV', [programLabel(program)]) : info.label;
  return `${info.emoji} ${label}`;
}

function withNames(names: readonly string[]): string {
  return names.length ? ` ${tr('com {0}', [names.join(', ')])}` : '';
}

/** Uma roda recente: "☕ Papo na copa com Rafaela, Bia". */
export function roundText(r: Pick<IrisRound, 'kind' | 'program' | 'with'>): string {
  return `${roundLabel(r.kind, r.program)}${withNames(r.with)}`;
}

const SOLO_TEXT: Record<IrisSolo, () => string> = {
  coffee: () => tr('☕ Na copa, tomando um café'),
  water: () => tr('💧 Na copa, bebendo água'),
  snack: () => tr('🍪 Na copa, beliscando um lanche'),
  lounge: () => tr('🛋️ No lounge, descansando no sofá'),
  mirror: () => tr('🪞 No banheiro, ajeitando o headset no espelho'),
  window: () => tr('🌆 Olhando pela janela'),
  shelf: () => tr('📚 Folheando um livro da estante'),
  arcade: () => tr('👾 Jogando uma partidinha no fliperama'),
};

/** Onde ela está agora, em palavras. */
export function whereText(w: IrisWhere): string {
  switch (w.kind) {
    case 'speaking':
      return tr('💬 Falando');
    case 'thinking':
      return tr('💭 Pensando');
    case 'agent':
      return w.going ? tr('🙋 Esperando {0}, que vem perguntar algo', [w.name]) : tr('💬 Conversando com {0}', [w.name]);
    case 'round':
      return `${roundLabel(w.round, w.program)}${withNames(w.with)}${w.going ? tr(' (a caminho)') : ''}`;
    case 'solo':
      return SOLO_TEXT[w.what]();
    case 'board':
      return w.room ? tr('📌 No quadro de cards de {0}', [w.room]) : tr('📌 No quadro de cards da recepção');
    case 'desk':
      return tr('💁 No balcão da recepção');
    default:
      return tr('🚶 Voltando ao balcão');
  }
}

// ---------------------------------------------------------------- carregamento e ações

/** Buscar GET /api/iris/profile agora? (aberto, nada em curso e a revisão do snapshot é outra que a carregada). */
export function profileFetchNeeded(s: { open: boolean; inflight: boolean; loadedRev: number | null; rev: number | undefined }): boolean {
  return s.open && !s.inflight && s.rev !== undefined && s.rev !== s.loadedRev;
}

/** O aviso de POST /api/iris/open-chat. */
export function openChatNotice(status: number, body: unknown, mode: IrisMode): { level: 'success' | 'warn'; text: string } {
  if (status >= 200 && status < 300) return { level: 'success', text: tr('A Iris abriu o chat ({0}) no computador.', [modeLabel(mode)]) };
  const err = (body as { error?: unknown } | null)?.error;
  if (status === 502) return { level: 'warn', text: tr('Não deu para abrir o chat da Iris: {0}', [typeof err === 'string' && err ? err : tr('falha na entrega')]) };
  return { level: 'warn', text: sendErrorText(status, body) };
}

/** Uma pergunta respondida da Iris fica na conversa (minimizada) por este tempo. */
export const QUESTION_ANSWERED_SHOWN_MS = 30 * 60_000;

/**
 * As perguntas da Iris ao usuário que a conversa mostra (as pendentes primeiro, da mais antiga para a mais nova; depois
 * as respondidas): pendentes em qualquer sessão (para não passar batido), respondidas só na sessão em que foram feitas e
 * por QUESTION_ANSWERED_SHOWN_MS.
 */
export function questionItems(questions: readonly IrisQuestion[] | undefined, mode: string, now: number): IrisQuestion[] {
  const list = questions ?? [];
  const pending = list.filter((q) => !q.answered).sort((a, b) => a.createdAt - b.createdAt);
  const answered = list.filter((q) => q.answered && q.mode === mode && now - q.answered.at < QUESTION_ANSWERED_SHOWN_MS).sort((a, b) => a.answered!.at - b.answered!.at);
  return [...answered, ...pending];
}
