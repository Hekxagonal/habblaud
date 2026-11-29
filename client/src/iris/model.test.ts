// Fork (Iris): regras puras do navegador (falas novas, placa da sala, selo, conversa).
import { describe, expect, it } from 'vitest';
import type { IrisInfo, IrisLine, IrisTask } from '../../../shared/iris';
import {
  bubbleText,
  chatBlocked,
  deliveryLabel,
  irisRoomLabel,
  IrisLineTracker,
  panelTasks,
  roomLabel,
  SAY_MAX_MS,
  SAY_MIN_MS,
  sayDurationMs,
  sendErrorText,
  taskChipText,
  taskChipTitle,
} from './model';

const line = (id: string, from: IrisLine['from'] = 'iris', extra: Partial<IrisLine> = {}): IrisLine => ({ id, from, text: `fala ${id}`, at: 1_000, ...extra });

function task(id: string, extra: Partial<IrisTask> = {}): IrisTask {
  return { id, title: `tarefa ${id}`, status: 'working', updatedAt: 1_000, ...extra };
}

function iris(extra: Partial<IrisInfo> = {}): IrisInfo {
  return { online: true, name: 'Iris', mood: 'idle', emotion: 'neutral', canChat: true, tasks: [], lines: [], lastSeenAt: 1_000, mode: 'work', profileRev: 0, spawnedCount: 0, emotionSeq: 0, ...extra };
}

describe('IrisLineTracker', () => {
  it('ignora as falas que já existiam no primeiro snapshot', () => {
    const t = new IrisLineTracker();
    expect(t.take([line('a'), line('b')])).toEqual([]);
    expect(t.take([line('a'), line('b'), line('c')]).map((l) => l.id)).toEqual(['c']);
  });

  it('sem Iris no primeiro snapshot, a primeira fala dela depois aparece', () => {
    const t = new IrisLineTracker();
    expect(t.take(undefined)).toEqual([]);
    expect(t.take([line('oi')]).map((l) => l.id)).toEqual(['oi']);
  });

  it('só as falas da Iris viram balão (as mensagens do escritório não)', () => {
    const t = new IrisLineTracker();
    t.take([]);
    expect(t.take([line('u1', 'user'), line('i1')]).map((l) => l.id)).toEqual(['i1']);
  });

  it('não repete a mesma fala e aguenta a lista cortada pelo servidor', () => {
    const t = new IrisLineTracker();
    t.take([line('a')]);
    expect(t.take([line('a'), line('b')]).map((l) => l.id)).toEqual(['b']);
    expect(t.take([line('a'), line('b')])).toEqual([]);
    // a mais antiga saiu (limite do servidor) e chegou outra
    expect(t.take([line('b'), line('c')]).map((l) => l.id)).toEqual(['c']);
  });
});

describe('balão da fala', () => {
  it('dura de 5 a 12 s, proporcional ao texto', () => {
    expect(sayDurationMs('oi')).toBe(SAY_MIN_MS);
    expect(sayDurationMs('x'.repeat(2000))).toBe(SAY_MAX_MS);
    const mid = sayDurationMs('x'.repeat(60));
    expect(mid).toBeGreaterThan(SAY_MIN_MS);
    expect(mid).toBeLessThan(SAY_MAX_MS);
  });

  it('vira uma linha só e corta o texto longo', () => {
    expect(bubbleText('  oi\n\ntudo   bem? ')).toBe('oi tudo bem?');
    const long = bubbleText('palavra '.repeat(40), 30);
    expect(long.length).toBeLessThanOrEqual(30);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('placa da sala', () => {
  it('acrescenta os refs dos cards ao nome', () => {
    expect(roomLabel('habblaud', [])).toBe('habblaud');
    expect(roomLabel('habblaud', [{ ref: 'L-62' }])).toBe('habblaud · L-62');
    expect(roomLabel('habblaud', [{ ref: 'L-62' }, { ref: 'BUG#1' }, { ref: 'L-62' }])).toBe('habblaud · L-62, BUG#1');
  });

  it('usa só as tarefas abertas com card na pasta da sala', () => {
    const card = { id: 'local:1', ref: 'L-62', title: 'Iris no escritório' };
    const info = iris({
      tasks: [
        task('1', { cwd: 'C:\\Users\\eu\\repos\\habblaud\\', card }),
        task('2', { cwd: 'C:/Users/eu/repos/habblaud', status: 'done', card: { id: 'x', ref: 'L-1', title: 'velho' } }),
        task('3', { cwd: 'C:/Users/eu/repos/outro', card: { id: 'y', ref: 'L-9', title: 'outra sala' } }),
      ],
    });
    expect(irisRoomLabel({ name: 'habblaud', path: 'c:/users/eu/repos/habblaud' }, info)).toBe('habblaud · L-62');
    expect(irisRoomLabel({ name: 'habblaud', path: 'c:/users/eu/repos/habblaud' }, undefined)).toBe('habblaud');
  });
});

describe('selo e painel', () => {
  it('selo com o ref do card (ou "Iris" sem card) e a dica com a nota', () => {
    const t = task('1', { card: { id: 'c', ref: 'L-62', title: 'Card' }, note: 'testes passando', status: 'waiting' });
    expect(taskChipText(t)).toBe('L-62');
    expect(taskChipText(task('2'))).toBe('Iris');
    expect(taskChipTitle(t)).toBe('L-62 · Card\ntarefa 1 (esperando)\ntestes passando');
  });

  it('lista só as tarefas abertas, da mais recente para a mais antiga', () => {
    const info = iris({ tasks: [task('a', { updatedAt: 1 }), task('b', { status: 'done', updatedAt: 9 }), task('c', { status: 'waiting', updatedAt: 5 })] });
    expect(panelTasks(info).map((t) => t.id)).toEqual(['c', 'a']);
    expect(panelTasks(undefined)).toEqual([]);
  });

  it('marca de entrega das mensagens do escritório', () => {
    expect(deliveryLabel(line('i'))).toBe('');
    expect(deliveryLabel(line('u', 'user', { delivery: 'sent' }))).toBe('entregue');
    expect(deliveryLabel(line('u', 'user', { delivery: 'answered' }))).toBe('respondida');
    expect(deliveryLabel(line('u', 'user', { delivery: 'failed', error: 'fetch failed' }))).toBe('não entregue: fetch failed');
  });

  it('caixa de texto desligada com o motivo', () => {
    const o = { mock: false, replaying: false };
    expect(chatBlocked(iris(), o)).toBeNull();
    expect(chatBlocked(undefined, o)).toMatch(/fora do ar/);
    expect(chatBlocked(iris({ online: false }), o)).toMatch(/fora do ar/);
    expect(chatBlocked(iris({ canChat: false }), o)).toMatch(/não recebe mensagens/);
    expect(chatBlocked(iris(), { mock: true, replaying: false })).toMatch(/demonstração/);
  });

  it('erros do envio', () => {
    expect(sendErrorText(503, { error: 'x' })).toMatch(/não está conectada/);
    expect(sendErrorText(400, { error: 'esperado {text}' })).toBe('esperado {text}');
    expect(sendErrorText(500, null)).toBe('erro 500');
  });
});
