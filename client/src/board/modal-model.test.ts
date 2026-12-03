// Fork (Board): as regras pequenas do modal do card (sem DOM: roda em Node).
import { describe, expect, it } from 'vitest';
import type { ChildSummary, SourceLink } from '../../../shared/board';
import { ANALYSIS_STALE_MS } from './labels';
import { analyzeBlock, groupChildren, linkBase, noteDirty, noteValue, otherLinks, splitNote } from './modal-model';

describe('splitNote', () => {
  it('lê as duas listas da Iris', () => {
    expect(splitNote('Pendências:\n- Conferir o cupom\n- Rodar os testes\nNotas:\n- Arredondar só no total.')).toEqual({
      pending: ['Conferir o cupom', 'Rodar os testes'],
      notes: ['Arredondar só no total.'],
      free: '',
    });
  });

  it('aceita títulos em negrito, com #, sem acento e em outra caixa', () => {
    expect(splitNote('## Pendencias\n* um\n\n**NOTAS:**\n1. dois\n2) três')).toEqual({ pending: ['um'], notes: ['dois', 'três'], free: '' });
  });

  it('linha de continuação entra no item de cima', () => {
    expect(splitNote('Pendências:\n- primeiro item\n  que continua aqui\n- segundo').pending).toEqual(['primeiro item\nque continua aqui', 'segundo']);
  });

  it('sem os títulos, tudo é texto solto', () => {
    expect(splitNote('Lembrar de avisar o suporte.\n- não é pendência')).toEqual({ pending: [], notes: [], free: 'Lembrar de avisar o suporte.\n- não é pendência' });
  });

  it('o texto antes das listas fica como texto solto', () => {
    expect(splitNote('Nota à mão\n\nPendências:\n- algo')).toEqual({ pending: ['algo'], notes: [], free: 'Nota à mão' });
  });

  it('nota vazia, e o modelo sem nada ("- ...")', () => {
    expect(splitNote(null)).toEqual({ pending: [], notes: [], free: '' });
    expect(splitNote('   \n ')).toEqual({ pending: [], notes: [], free: '' });
    expect(splitNote('Pendências:\n- ...\nNotas:\n- …')).toEqual({ pending: [], notes: [], free: '' });
  });

  it('quebras de linha do Windows', () => {
    expect(splitNote('Pendências:\r\n- um\r\nNotas:\r\n- dois')).toEqual({ pending: ['um'], notes: ['dois'], free: '' });
  });
});

const child = (id: string, sourceState: string, sourceStatus: ChildSummary['sourceStatus']): ChildSummary => ({ id, ref: id, title: id, sourceState, sourceStatus }) as ChildSummary;

describe('groupChildren', () => {
  const kids = [child('a', 'Active', 'doing'), child('b', 'Closed', 'done'), child('c', 'Removed', 'done'), child('d', 'New', 'todo')];

  it('separa os de estado escondido, sem diferenciar maiúsculas', () => {
    const g = groupChildren(kids, ['closed', 'REMOVED']);
    expect(g.shown.map((c) => c.id)).toEqual(['a', 'd']);
    expect(g.hidden.map((c) => c.id)).toEqual(['b', 'c']);
  });

  it('conta os concluídos, inclusive os escondidos', () => {
    expect(groupChildren(kids, ['closed']).done).toBe(2);
    expect(groupChildren(kids, []).done).toBe(2);
  });

  it('sem estados escondidos, todos aparecem', () => {
    const g = groupChildren(kids, []);
    expect(g.shown).toHaveLength(4);
    expect(g.hidden).toHaveLength(0);
  });
});

const link = (group: SourceLink['group'], title: string, itemId: string | null = null): SourceLink => ({ group, label: 'x', ref: null, title, state: null, url: null, itemId });

describe('otherLinks', () => {
  const card = { id: 'ado:1', parent: { id: 'ado:9', ref: 'US#9', title: 'Pai' }, children: [child('ado:2', 'New', 'todo')] } as unknown as Parameters<typeof otherLinks>[1];

  it('tira o pai, os filhos e o próprio card', () => {
    const out = otherLinks([link('item', 'pai', 'ado:9'), link('item', 'filho', 'ado:2'), link('item', 'eu', 'ado:1'), link('item', 'outro', 'ado:7')], card);
    expect(out.map((l) => l.title)).toEqual(['outro']);
  });

  it('agrupa por tipo (cards, código, arquivos, links) mantendo a ordem de chegada', () => {
    const out = otherLinks([link('web', 'w1'), link('file', 'f1'), link('code', 'c1'), link('item', 'i1'), link('web', 'w2'), link('code', 'c2')], card);
    expect(out.map((l) => l.title)).toEqual(['i1', 'c1', 'c2', 'f1', 'w1', 'w2']);
  });

  it('card sem pai e sem filhos', () => {
    expect(otherLinks([link('item', 'a', 'ado:9')], { id: 'ado:1', parent: null, children: [] })).toHaveLength(1);
  });
});

describe('linkBase', () => {
  it('só http(s) serve de base', () => {
    expect(linkBase({ url: 'https://gitlab.example.com/acme/loja/-/issues/1' })).toBe('https://gitlab.example.com/acme/loja/-/issues/1');
    expect(linkBase({ url: 'javascript:alert(1)' })).toBeUndefined();
    expect(linkBase({ url: '' })).toBeUndefined();
  });
});

describe('analyzeBlock', () => {
  const now = Date.parse('2030-01-10T12:00:00Z');
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const withInbox = { inboxCount: 2, note: null };

  it('pode pedir quando há anotação esperando ou nota', () => {
    expect(analyzeBlock(withInbox, null, now)).toBeNull();
    expect(analyzeBlock({ inboxCount: 0, note: 'algo' }, undefined, now)).toBeNull();
    expect(analyzeBlock(withInbox, { lastAnalyzedAt: ago(1000) }, now)).toBeNull();
  });

  it('sem anotação e sem nota: nada para analisar', () => {
    expect(analyzeBlock({ inboxCount: 0, note: null }, null, now)).toBe('nothing');
    expect(analyzeBlock({ inboxCount: 0, note: '   ' }, null, now)).toBe('nothing');
  });

  it('análise em andamento ou já pedida', () => {
    expect(analyzeBlock(withInbox, { status: 'running', since: ago(60_000) }, now)).toBe('running');
    expect(analyzeBlock(withInbox, { status: 'requested' }, now)).toBe('requested');
  });

  it('análise parada no meio (velha ou sem data) deixa pedir de novo', () => {
    expect(analyzeBlock(withInbox, { status: 'running', since: ago(ANALYSIS_STALE_MS + 1) }, now)).toBeNull();
    expect(analyzeBlock(withInbox, { status: 'running' }, now)).toBeNull();
    expect(analyzeBlock({ inboxCount: 0, note: null }, { status: 'running' }, now)).toBe('nothing');
  });
});

describe('noteValue e noteDirty', () => {
  it('apara as pontas; vazia vira null', () => {
    expect(noteValue('  olá \n')).toBe('olá');
    expect(noteValue(' \n ')).toBeNull();
  });

  it('só é diferente quando o texto muda de verdade', () => {
    expect(noteDirty('olá', 'olá')).toBe(false);
    expect(noteDirty(' olá ', 'olá')).toBe(false);
    expect(noteDirty('', null)).toBe(false);
    expect(noteDirty('  ', undefined)).toBe(false);
    expect(noteDirty('olá!', 'olá')).toBe(true);
    expect(noteDirty('', 'olá')).toBe(true);
  });
});
