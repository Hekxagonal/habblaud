// Fork (Board): anotações dos cards: a caixa de entrada que a Iris enche e o estado da análise que ela faz (contrato em
// assistent-iris/docs/fluxo-anotacoes.md). Usado pelas rotas /api/board/items/:id/notes/* e /api/board/notes/queue.
// Só dado local: nada daqui vai para o Azure DevOps nem para o GitLab.
//
// Cada mudança é uma leitura + escrita do JSON da linha de item_local, então roda numa transação (ctx.db.tx abre com
// BEGIN IMMEDIATE): o lock de escrita vem antes da leitura, e o que outra conexão gravar no meio não se perde.
//
// Os erros saem como BoardError com {ok: false} junto (404 card não existe, 409, 400): é a forma que a Iris espera.
import { randomUUID } from 'node:crypto';
import type { AnalysisStatus, CardAnalysis, CardNotes, NoteEntry, NoteSource } from '../../shared/board';
import { NOTE_ENTRY_MAX, NOTE_MAX } from '../../shared/board';
import { BoardError, type BoardCtx } from './ctx';
import { json } from './db';
import { readBody } from './validate';

const OK_FALSE = { ok: false };
const notesError = (status: 400 | 404 | 409, message: string): BoardError => new BoardError(status, message, OK_FALSE);
const notFound = (id: string): BoardError => notesError(404, `card não encontrado: ${id}`);

const nowIso = (ctx: BoardCtx): string => ctx.now().toISOString();

interface NotesDbRow {
  id: string;
  ref: string;
  title: string;
  project: string;
  note: string | null;
  notes_inbox: string | null;
  analysis: string | null;
}

const NOTES_COLUMNS = 'i.id, i.ref, i.title, i.project, l.note, l.notes_inbox, l.analysis';

function toCardNotes(row: NotesDbRow): CardNotes {
  return {
    id: row.id,
    ref: row.ref,
    title: row.title,
    project: row.project,
    note: row.note ?? null,
    inbox: json<NoteEntry[] | null>(row.notes_inbox, null) ?? [],
    analysis: json<CardAnalysis | null>(row.analysis, null),
  };
}

function readNotes(ctx: BoardCtx, itemId: string): CardNotes | null {
  const row = ctx.db.get<NotesDbRow>(`SELECT ${NOTES_COLUMNS} FROM items i LEFT JOIN item_local l ON l.item_id = i.id WHERE i.id = ?`, itemId);
  return row ? toCardNotes(row) : null;
}

/** O que uma mudança grava: só as chaves presentes mudam (null limpa a coluna). */
interface NotesValues {
  note?: string | null;
  notesInbox?: NoteEntry[] | null;
  analysis?: CardAnalysis | null;
}

function writeNotes(ctx: BoardCtx, itemId: string, values: NotesValues): void {
  const columns: [column: string, value: string | null][] = [];
  if ('note' in values) columns.push(['note', values.note ?? null]);
  if ('notesInbox' in values) columns.push(['notes_inbox', values.notesInbox ? JSON.stringify(values.notesInbox) : null]);
  if ('analysis' in values) columns.push(['analysis', values.analysis ? JSON.stringify(values.analysis) : null]);
  if (!columns.length) return;
  const names = columns.map(([column]) => column);
  ctx.db.run(
    `INSERT INTO item_local (item_id, ${names.join(', ')}) VALUES (?${', ?'.repeat(names.length)})
     ON CONFLICT(item_id) DO UPDATE SET ${names.map((c) => `${c} = excluded.${c}`).join(', ')}`,
    itemId,
    ...columns.map(([, value]) => value),
  );
}

// Lê o card, aplica `change` e grava, tudo numa transação. `change` devolve o que mudar (ou lança BoardError); a
// resposta é o card como no GET.
function update(ctx: BoardCtx, itemId: string, change: (card: CardNotes) => NotesValues): CardNotes {
  return ctx.db.tx(() => {
    const card = readNotes(ctx, itemId);
    if (!card) throw notFound(itemId);
    const values = change(card);
    writeNotes(ctx, itemId, values);
    return {
      ...card,
      ...('note' in values && { note: values.note ?? null }),
      ...('notesInbox' in values && { inbox: values.notesInbox ?? [] }),
      ...('analysis' in values && { analysis: values.analysis ?? null }),
    };
  });
}

/** GET /items/:id/notes — a anotação do card, a caixa de entrada e o estado da análise. 404 se o card não existe. */
export function getCardNotes(ctx: BoardCtx, itemId: string): CardNotes {
  const card = readNotes(ctx, itemId);
  if (!card) throw notFound(itemId);
  return card;
}

export type NewNoteEntry = Omit<NoteEntry, 'id' | 'at'> & Partial<Pick<NoteEntry, 'id' | 'at'>>;

/**
 * Acrescenta ao fim da caixa. Uma entrada com um id que já está lá (a Iris repetindo o envio) não entra de novo.
 */
export function addInboxEntry(ctx: BoardCtx, itemId: string, entry: NewNoteEntry): CardNotes {
  return update(ctx, itemId, (card) => {
    const full: NoteEntry = { ...entry, id: entry.id ?? randomUUID(), at: entry.at ?? nowIso(ctx) };
    if (card.inbox.some((e) => e.id === full.id)) return {};
    return { notesInbox: [...card.inbox, full] };
  });
}

/** Muda o estado da análise. `since` só muda quando o status muda (a checagem diária regrava "pending" sem zerar a data). */
export function setAnalysisStatus(ctx: BoardCtx, itemId: string, status: Exclude<AnalysisStatus, 'requested'>, reason?: string | null): CardNotes {
  return update(ctx, itemId, ({ analysis: prev }) => ({
    analysis: {
      status,
      since: prev?.status === status && prev.since ? prev.since : nowIso(ctx),
      ...(reason ? { reason } : {}),
      ...(prev?.lastAnalyzedAt ? { lastAnalyzedAt: prev.lastAnalyzedAt } : {}),
    },
  }));
}

/**
 * Grava a anotação consolidada e tira da caixa só as entradas que a análise leu; as que chegaram durante a análise
 * ficam para a próxima.
 */
export function saveAnalysisResult(ctx: BoardCtx, itemId: string, note: string, consumed: string[]): CardNotes {
  const done = new Set(consumed);
  return update(ctx, itemId, (card) => {
    const inbox = card.inbox.filter((e) => !done.has(e.id));
    return { note: note.trim() || null, notesInbox: inbox.length ? inbox : null, analysis: { lastAnalyzedAt: nowIso(ctx) } };
  });
}

// Uma análise "running" mais velha que isto foi interrompida (a Iris fechou no meio): volta a valer como pendente,
// para o botão e a fila não ficarem presos.
export const RUNNING_STALE_MS = 30 * 60_000;
const runningNow = (ctx: BoardCtx, a: CardAnalysis | null | undefined): boolean =>
  a?.status === 'running' && ctx.now().getTime() - Date.parse(a.since ?? '') < RUNNING_STALE_MS;

/**
 * POST /items/:id/notes/request — o botão "Analisar Notas com a Iris": marca a análise como "requested". 409 se ela já está
 * analisando; 400 se não há nada para analisar.
 */
export function requestAnalysis(ctx: BoardCtx, itemId: string): CardNotes {
  return update(ctx, itemId, (card) => {
    const prev = card.analysis;
    if (runningNow(ctx, prev)) throw notesError(409, 'A Iris já está analisando este card.');
    if (!card.inbox.length && !card.note?.trim()) {
      throw notesError(400, 'Nada para analisar: o card não tem anotação nem anotações aguardando a Iris.');
    }
    return {
      analysis: {
        status: 'requested',
        since: prev?.status === 'requested' && prev.since ? prev.since : nowIso(ctx),
        ...(prev?.lastAnalyzedAt ? { lastAnalyzedAt: prev.lastAnalyzedAt } : {}),
      },
    };
  });
}

const QUEUE_ORDER: Partial<Record<AnalysisStatus, number>> = { requested: 0, failed: 1, pending: 2, running: 3 };

/**
 * Os cards que a Iris tem que analisar: pedidos pelo botão primeiro, depois os que falharam e os pendentes; também os
 * que têm anotações na caixa sem status nenhum (a Iris fechou entre receber e analisar) e os "running" vencidos
 * (interrompidos). Os mais antigos antes.
 */
export function getNotesQueue(ctx: BoardCtx): CardNotes[] {
  const rank = (c: CardNotes) => QUEUE_ORDER[c.analysis?.status ?? 'pending'] ?? 2;
  return ctx.db
    .all<NotesDbRow>(
      `SELECT ${NOTES_COLUMNS} FROM item_local l INNER JOIN items i ON i.id = l.item_id
       WHERE json_extract(l.analysis, '$.status') IN ('requested', 'pending', 'failed', 'running')
          OR json_array_length(coalesce(l.notes_inbox, '[]')) > 0`,
    )
    .map(toCardNotes)
    .filter((c) => !runningNow(ctx, c.analysis))
    .sort((a, b) => rank(a) - rank(b) || (a.analysis?.since ?? '').localeCompare(b.analysis?.since ?? ''));
}

// --- Rotas -----------------------------------------------------------------------------------------------------------
// O corpo chega já lido como JSON; um corpo inválido é 400 {ok: false, error}.

const NOTE_SOURCES: readonly NoteSource[] = ['agent', 'user', 'iris'];

/** POST /items/:id/notes/inbox — uma NoteEntry (sem id/at, o servidor gera); devolve o card como no GET. */
export function postInboxEntry(ctx: BoardCtx, itemId: string, body: unknown): CardNotes {
  const b = readBody(body, OK_FALSE);
  const id = b.optText('id', { max: 100 }) ?? undefined;
  const at = b.optIsoDate('at');
  const source = b.oneOf('source', NOTE_SOURCES);
  const author = b.text('author', { max: 200 });
  const taskId = b.optText('taskId', { max: 100, nullish: true }) ?? undefined;
  const text = b.text('text', { max: NOTE_ENTRY_MAX });
  return addInboxEntry(ctx, itemId, { ...(id ? { id } : {}), ...(at ? { at } : {}), source, author, text, ...(taskId ? { taskId } : {}) });
}

/**
 * PUT /items/:id/notes/analysis — {status: pending | running | failed, reason?}. "requested" só vem do botão. O motivo
 * pode ser uma mensagem de erro longa: é cortado em vez de recusado, para a Iris não perder a mudança de estado.
 */
export function putAnalysisStatus(ctx: BoardCtx, itemId: string, body: unknown): CardNotes {
  const b = readBody(body, OK_FALSE);
  const status = b.oneOf('status', ['pending', 'running', 'failed'] as const);
  const reason = b.optText('reason', { min: 0, nullish: true })?.slice(0, 1000) || undefined;
  return setAnalysisStatus(ctx, itemId, status, reason);
}

/**
 * POST /items/:id/notes/result — {note, consumed}: grava a anotação nova, tira da caixa só as entradas `consumed` e
 * põe analysis = {lastAnalyzedAt: agora}.
 */
export function postAnalysisResult(ctx: BoardCtx, itemId: string, body: unknown): CardNotes {
  const b = readBody(body, OK_FALSE);
  const note = b.text('note', { min: 0, max: NOTE_MAX });
  const consumed = b.textList('consumed', { maxItems: 1000, min: 1, max: 100 });
  return saveAnalysisResult(ctx, itemId, note, consumed);
}

/** GET /notes/queue — {cards}: cada card como no GET /items/:id/notes. */
export function notesQueueResponse(ctx: BoardCtx): { cards: CardNotes[] } {
  return { cards: getNotesQueue(ctx) };
}
