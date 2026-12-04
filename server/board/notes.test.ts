// Fork (Board): o fluxo das anotações com a Iris (assistent-iris/docs/fluxo-anotacoes.md): caixa de entrada, estado da
// análise, resultado, pedido pelo botão e a fila.
import { describe, expect, it } from 'vitest';
import type { CardNotes } from '../../shared/board';
import { patchItemLocal } from './cards';
import { BoardError } from './ctx';
import {
  addInboxEntry,
  getCardNotes,
  getNotesQueue,
  notesQueueResponse,
  postAnalysisResult,
  postInboxEntry,
  putAnalysisStatus,
  requestAnalysis,
  RUNNING_STALE_MS,
  saveAnalysisResult,
  setAnalysisStatus,
} from './notes';
import { createTestCtx } from './test-ctx';
import { insertItem } from './test-items';

const NOW = new Date('2026-03-20T12:00:00.000Z');
const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
const newCtx = () => {
  const ctx = createTestCtx({ now: NOW });
  insertItem(ctx, { id: 'ado:1', ref: 'BUG#1', title: 'Erro no login', project: 'Loja' });
  return ctx;
};
const thrown = (fn: () => unknown): BoardError => {
  try {
    fn();
  } catch (err) {
    if (err instanceof BoardError) return err;
    throw err;
  }
  throw new Error('não lançou');
};
const entry = (text: string, id?: string) => ({ ...(id ? { id } : {}), source: 'agent' as const, author: 'agente Bruno (Loja)', text });

describe('anotações do card', () => {
  it('GET devolve o card com a nota, a caixa e a análise; 404 com ok: false se o card não existe', () => {
    const ctx = newCtx();
    const empty: CardNotes = { id: 'ado:1', ref: 'BUG#1', title: 'Erro no login', project: 'Loja', note: null, inbox: [], analysis: null };
    expect(getCardNotes(ctx, 'ado:1')).toEqual(empty);
    patchItemLocal(ctx, 'ado:1', { note: 'Notas:\n- começou' });
    expect(getCardNotes(ctx, 'ado:1')).toEqual({ ...empty, note: 'Notas:\n- começou' });

    const err = thrown(() => getCardNotes(ctx, 'ado:404'));
    expect(err).toMatchObject({ status: 404, message: 'card não encontrado: ado:404', extra: { ok: false } });
    for (const call of [() => addInboxEntry(ctx, 'ado:404', entry('x')), () => setAnalysisStatus(ctx, 'ado:404', 'pending'), () => saveAnalysisResult(ctx, 'ado:404', 'n', []), () => requestAnalysis(ctx, 'ado:404')]) {
      expect(thrown(call)).toMatchObject({ status: 404, extra: { ok: false } });
    }
  });

  it('a caixa de entrada cresce no fim, gera id e data, e não repete um id', () => {
    const ctx = newCtx();
    const first = addInboxEntry(ctx, 'ado:1', entry('primeira'));
    expect(first.inbox).toHaveLength(1);
    expect(first.inbox[0]).toMatchObject({ source: 'agent', author: 'agente Bruno (Loja)', text: 'primeira', at: NOW.toISOString() });
    expect(first.inbox[0]!.id).toMatch(/^[0-9a-f-]{36}$/);

    ctx.advance(1000);
    const second = addInboxEntry(ctx, 'ado:1', { ...entry('segunda', 'n2'), at: '2026-03-19T08:00:00-03:00', taskId: 't1' });
    expect(second.inbox.map((e) => e.text)).toEqual(['primeira', 'segunda']);
    expect(second.inbox[1]).toEqual({ id: 'n2', at: '2026-03-19T08:00:00-03:00', source: 'agent', author: 'agente Bruno (Loja)', text: 'segunda', taskId: 't1' });

    // A Iris repetindo o envio: o mesmo id não entra de novo, e a resposta é o card como está.
    const again = addInboxEntry(ctx, 'ado:1', entry('segunda, de novo', 'n2'));
    expect(again.inbox.map((e) => e.text)).toEqual(['primeira', 'segunda']);
    expect(getCardNotes(ctx, 'ado:1')).toEqual(again);
    // A caixa não mexe na nota nem na análise.
    expect(again).toMatchObject({ note: null, analysis: null });
  });

  it('POST /inbox confere o corpo', () => {
    const ctx = newCtx();
    const ok = postInboxEntry(ctx, 'ado:1', { id: ' n1 ', at: '2026-03-20T10:00:00Z', source: 'user', author: ' você ', taskId: null, text: '  olhar o log  ', sobra: 1 });
    expect(ok.inbox).toEqual([{ id: 'n1', at: '2026-03-20T10:00:00Z', source: 'user', author: 'você', text: 'olhar o log' }]);
    expect(postInboxEntry(ctx, 'ado:1', { source: 'iris', author: 'Iris', taskId: 't9', text: 'x'.repeat(4000) }).inbox[1]).toMatchObject({ source: 'iris', taskId: 't9', at: NOW.toISOString() });

    const base = { source: 'agent', author: 'agente Bruno', text: 'feito' };
    const bad = [null, [], {}, { ...base, source: 'robô' }, { ...base, author: '' }, { ...base, author: 'x'.repeat(201) }, { ...base, text: '   ' }, { ...base, text: 'x'.repeat(4001) }, { ...base, id: '' }, { ...base, id: 'x'.repeat(101) }, { ...base, at: 'ontem' }, { ...base, at: '2026-03-20' }, { ...base, taskId: '' }, { ...base, taskId: 7 }];
    for (const body of bad) expect(thrown(() => postInboxEntry(ctx, 'ado:1', body)), JSON.stringify(body)).toMatchObject({ status: 400, extra: { ok: false } });
    expect(getCardNotes(ctx, 'ado:1').inbox).toHaveLength(2);
    expect(thrown(() => postInboxEntry(ctx, 'ado:404', base))).toMatchObject({ status: 404, extra: { ok: false } });
  });

  it('o estado da análise guarda desde quando; `since` só muda quando o status muda', () => {
    const ctx = newCtx();
    expect(setAnalysisStatus(ctx, 'ado:1', 'pending', 'sem saldo').analysis).toEqual({ status: 'pending', since: at(0), reason: 'sem saldo' });
    ctx.advance(60_000);
    // A checagem diária regrava "pending": a data fica; o motivo é o novo (ou some).
    expect(setAnalysisStatus(ctx, 'ado:1', 'pending').analysis).toEqual({ status: 'pending', since: at(0) });
    expect(setAnalysisStatus(ctx, 'ado:1', 'running').analysis).toEqual({ status: 'running', since: at(60_000) });
    ctx.advance(60_000);
    expect(setAnalysisStatus(ctx, 'ado:1', 'failed', 'erro 500').analysis).toEqual({ status: 'failed', since: at(120_000), reason: 'erro 500' });

    // Depois de uma análise que deu certo, lastAnalyzedAt acompanha as mudanças seguintes.
    saveAnalysisResult(ctx, 'ado:1', 'Notas:\n- ok', []);
    ctx.advance(1000);
    expect(setAnalysisStatus(ctx, 'ado:1', 'running').analysis).toEqual({ status: 'running', since: at(121_000), lastAnalyzedAt: at(120_000) });
  });

  it('PUT /analysis confere o status e corta o motivo comprido', () => {
    const ctx = newCtx();
    expect(putAnalysisStatus(ctx, 'ado:1', { status: 'failed', reason: `  ${'x'.repeat(1500)}  ` }).analysis?.reason).toHaveLength(1000);
    expect(putAnalysisStatus(ctx, 'ado:1', { status: 'pending', reason: null }).analysis).toEqual({ status: 'pending', since: at(0) });
    expect(putAnalysisStatus(ctx, 'ado:1', { status: 'pending', reason: '   ' }).analysis).not.toHaveProperty('reason');
    // "requested" só vem do botão.
    for (const body of [null, {}, { status: 'requested' }, { status: 'done' }, { status: 'running', reason: 5 }]) {
      expect(thrown(() => putAnalysisStatus(ctx, 'ado:1', body)), JSON.stringify(body)).toMatchObject({ status: 400, extra: { ok: false } });
    }
  });

  it('o resultado grava a nota e tira da caixa só o que a análise leu', () => {
    const ctx = newCtx();
    addInboxEntry(ctx, 'ado:1', entry('um', 'n1'));
    addInboxEntry(ctx, 'ado:1', entry('dois', 'n2'));
    setAnalysisStatus(ctx, 'ado:1', 'running');
    // Chegou durante a análise: fica para a próxima.
    addInboxEntry(ctx, 'ado:1', entry('três', 'n3'));
    ctx.advance(30_000);

    const saved = postAnalysisResult(ctx, 'ado:1', { note: '  Pendências:\n- testar\nNotas:\n- um e dois feitos  ', consumed: ['n1', 'n2', 'nao-existe'] });
    expect(saved).toEqual({
      id: 'ado:1',
      ref: 'BUG#1',
      title: 'Erro no login',
      project: 'Loja',
      note: 'Pendências:\n- testar\nNotas:\n- um e dois feitos',
      inbox: [{ id: 'n3', at: NOW.toISOString(), source: 'agent', author: 'agente Bruno (Loja)', text: 'três' }],
      // Sem status: em dia.
      analysis: { lastAnalyzedAt: at(30_000) },
    });
    expect(getCardNotes(ctx, 'ado:1')).toEqual(saved);

    // Consumindo o resto, a caixa esvazia (a coluna volta a NULL); nota vazia limpa a nota.
    const cleared = saveAnalysisResult(ctx, 'ado:1', '   ', ['n3']);
    expect(cleared).toMatchObject({ note: null, inbox: [] });
    expect(ctx.db.get<{ notes_inbox: string | null; note: string | null }>('SELECT notes_inbox, note FROM item_local WHERE item_id = ?', 'ado:1')).toEqual({ notes_inbox: null, note: null });
  });

  it('POST /result confere o corpo', () => {
    const ctx = newCtx();
    expect(postAnalysisResult(ctx, 'ado:1', { note: 'x'.repeat(2000), consumed: [] }).note).toHaveLength(2000);
    const bad = [null, {}, { note: 'n' }, { consumed: [] }, { note: 'x'.repeat(2001), consumed: [] }, { note: 5, consumed: [] }, { note: 'n', consumed: 'n1' }, { note: 'n', consumed: [''] }, { note: 'n', consumed: [1] }, { note: 'n', consumed: ['x'.repeat(101)] }, { note: 'n', consumed: Array(1001).fill('a') }];
    for (const body of bad) expect(thrown(() => postAnalysisResult(ctx, 'ado:1', body)), JSON.stringify(body)?.slice(0, 80)).toMatchObject({ status: 400, extra: { ok: false } });
  });

  it('o botão "Analisar Notas com a Iris": 400 sem nada para analisar, 409 com a Iris analisando', () => {
    const ctx = newCtx();
    expect(thrown(() => requestAnalysis(ctx, 'ado:1'))).toMatchObject({
      status: 400,
      message: 'Nada para analisar: o card não tem anotação nem anotações aguardando a Iris.',
      extra: { ok: false },
    });
    // Uma nota só de espaços não conta.
    patchItemLocal(ctx, 'ado:1', { note: '   ' });
    expect(thrown(() => requestAnalysis(ctx, 'ado:1')).status).toBe(400);

    // Com a nota (ou com a caixa) dá para pedir.
    patchItemLocal(ctx, 'ado:1', { note: 'Notas:\n- algo' });
    expect(requestAnalysis(ctx, 'ado:1').analysis).toEqual({ status: 'requested', since: at(0) });
    ctx.advance(5000);
    // Pedir de novo não zera a data.
    expect(requestAnalysis(ctx, 'ado:1').analysis).toEqual({ status: 'requested', since: at(0) });

    setAnalysisStatus(ctx, 'ado:1', 'running');
    expect(thrown(() => requestAnalysis(ctx, 'ado:1'))).toMatchObject({ status: 409, message: 'A Iris já está analisando este card.', extra: { ok: false } });
    ctx.advance(RUNNING_STALE_MS - 1);
    expect(thrown(() => requestAnalysis(ctx, 'ado:1')).status).toBe(409);
    // Uma análise "running" de mais de 30 min foi interrompida: o botão volta a valer.
    ctx.advance(1);
    expect(requestAnalysis(ctx, 'ado:1').analysis).toEqual({ status: 'requested', since: at(5000 + RUNNING_STALE_MS) });

    // Só com a caixa, sem nota; e o lastAnalyzedAt é mantido.
    insertItem(ctx, { id: 'ado:2' });
    addInboxEntry(ctx, 'ado:2', entry('novo', 'n1'));
    saveAnalysisResult(ctx, 'ado:2', '', []);
    const asked = requestAnalysis(ctx, 'ado:2').analysis!;
    expect(asked.status).toBe('requested');
    expect(asked.lastAnalyzedAt).toBe(asked.since);
  });

  it('a fila: pedidos, depois os que falharam, depois os pendentes; os mais antigos antes', () => {
    const ctx = newCtx();
    for (const n of [2, 3, 4, 5, 6, 7, 8, 9]) insertItem(ctx, { id: `ado:${n}` });
    const note = (id: string) => patchItemLocal(ctx, id, { note: 'Notas:\n- algo' });

    setAnalysisStatus(ctx, 'ado:1', 'pending', 'sem saldo'); // pendente, o mais antigo
    ctx.advance(1000);
    setAnalysisStatus(ctx, 'ado:2', 'failed', 'erro'); // falhou
    ctx.advance(1000);
    note('ado:3');
    requestAnalysis(ctx, 'ado:3'); // pedido (mais antigo)
    ctx.advance(1000);
    setAnalysisStatus(ctx, 'ado:4', 'pending'); // pendente, mais novo
    ctx.advance(1000);
    note('ado:5');
    requestAnalysis(ctx, 'ado:5'); // pedido (mais novo)
    ctx.advance(1000);
    setAnalysisStatus(ctx, 'ado:6', 'running'); // a Iris está analisando: fora da fila
    addInboxEntry(ctx, 'ado:7', entry('na caixa, sem status', 'n1')); // caixa com anotação e nenhum status
    addInboxEntry(ctx, 'ado:8', entry('já analisado', 'n1'));
    saveAnalysisResult(ctx, 'ado:8', 'Notas:\n- ok', ['n1']); // em dia: fora da fila
    note('ado:9'); // só tem nota: fora da fila

    expect(getNotesQueue(ctx).map((c) => c.id)).toEqual(['ado:3', 'ado:5', 'ado:2', 'ado:7', 'ado:1', 'ado:4']);
    const queue = notesQueueResponse(ctx);
    expect(queue.cards[0]).toEqual({ id: 'ado:3', ref: 'TASK#3', title: 'Card 3', project: 'Loja', note: 'Notas:\n- algo', inbox: [], analysis: { status: 'requested', since: at(2000) } });

    // O "running" vencido (a Iris fechou no meio) volta para a fila, no fim.
    ctx.advance(RUNNING_STALE_MS);
    expect(getNotesQueue(ctx).map((c) => c.id)).toEqual(['ado:3', 'ado:5', 'ado:2', 'ado:7', 'ado:1', 'ado:4', 'ado:6']);

    // Uma anotação nova num card já analisado o põe de volta na fila.
    addInboxEntry(ctx, 'ado:8', entry('mais uma', 'n2'));
    expect(getNotesQueue(ctx).map((c) => c.id)).toContain('ado:8');
    expect(notesQueueResponse(createTestCtx())).toEqual({ cards: [] });
  });
});
