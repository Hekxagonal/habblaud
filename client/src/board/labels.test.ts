import { describe, expect, it } from 'vitest';
import { ANALYSIS_STALE_MS, AGENT_COLOR, agentLabel, dayKey, displaySourceState, formatMinutes, isDayKey, isStoryType, notesState, pixelFontSafe, repoSourceLabel, roleFilterLabel, roleTag, sourceLabel, statusLabel } from './labels';
import { SOURCE_STATUSES, SOURCE_STATUS_LABEL } from '../../../shared/board';

const NOW = Date.UTC(2026, 11, 2, 15, 0, 0);

describe('rótulos do quadro', () => {
  it('as colunas usam os rótulos do contrato', () => {
    for (const s of SOURCE_STATUSES) expect(statusLabel(s)).toBe(SOURCE_STATUS_LABEL[s]);
  });

  it('as fontes e o selo do agente', () => {
    expect(sourceLabel('azure')).toBe('Azure');
    expect(sourceLabel('gitlab')).toBe('GitLab');
    expect(sourceLabel('local')).toBe('Local');
    expect(agentLabel('working')).toBe('Agente trabalhando');
    expect(agentLabel('waiting')).toBe('Agente aguardando você');
    expect(agentLabel('done')).toBe('Agente finalizou');
    expect(agentLabel('failed')).toBe('Agente falhou');
    expect(Object.keys(AGENT_COLOR).sort()).toEqual(['done', 'failed', 'waiting', 'working']);
  });

  it('o estado escopado do GitLab mostra só o fim', () => {
    expect(displaySourceState('Development::Em revisão')).toBe('Em revisão');
    expect(displaySourceState('Active')).toBe('Active');
    expect(displaySourceState('')).toBe('');
  });

  it('histórias: User Story e Product Backlog Item', () => {
    expect(isStoryType('User Story')).toBe(true);
    expect(isStoryType(' product backlog item ')).toBe(true);
    expect(isStoryType('Task')).toBe(false);
    expect(isStoryType('Bug')).toBe(false);
  });

  it('papéis: o atribuído não vira etiqueta; os do board.json usam o rótulo dele', () => {
    expect(roleTag('assignee')).toBeNull();
    expect(roleTag('author')).toBe('autor');
    expect(roleTag('reviewer')).toBe('revisor');
    expect(roleTag('child')).toBe('em filho');
    expect(roleTag('frontend', { frontend: 'Frontend' })).toBe('frontend');
    expect(roleTag('qa')).toBe('qa');
    expect(roleFilterLabel('assignee')).toBe('Atribuído a mim');
    expect(roleFilterLabel('frontend', { frontend: 'Frontend' })).toBe('Frontend');
    expect(roleFilterLabel('qa')).toBe('qa');
  });

  it('de onde veio a pasta', () => {
    expect(repoSourceLabel('manual')).toBe('escolhida por você');
    expect(repoSourceLabel('remote')).not.toBe('');
    expect(repoSourceLabel(null)).toBe('');
  });
});

describe('notesState', () => {
  it('nada esperando: null', () => {
    expect(notesState(0, null, NOW)).toBeNull();
    expect(notesState(0, { lastAnalyzedAt: '2026-12-01T00:00:00.000Z' }, NOW)).toBeNull();
  });

  it('anotações na caixa de entrada, no singular e no plural', () => {
    expect(notesState(1, null, NOW)?.label).toBe('1 anotação aguardando a Iris');
    expect(notesState(3, null, NOW)?.label).toBe('3 anotações aguardando a Iris');
  });

  it('a análise em andamento anima; velha demais vira "interrompida"', () => {
    const fresh = notesState(2, { status: 'running', since: new Date(NOW - 60_000).toISOString() }, NOW);
    expect(fresh).toMatchObject({ busy: true, color: 'blue' });
    const stale = notesState(2, { status: 'running', since: new Date(NOW - ANALYSIS_STALE_MS).toISOString() }, NOW);
    expect(stale).toMatchObject({ busy: false, color: 'orange' });
  });

  it('pedida, pendente (com motivo) e falhou', () => {
    expect(notesState(0, { status: 'requested' }, NOW)?.busy).toBe(false);
    expect(notesState(1, { status: 'pending', reason: 'Iris fechada' }, NOW)?.label).toContain('Iris fechada');
    expect(notesState(1, { status: 'pending' }, NOW)?.color).toBe('orange');
    expect(notesState(1, { status: 'failed', reason: 'sem rede' }, NOW)).toMatchObject({ color: 'red' });
    expect(notesState(1, { status: 'failed' }, NOW)?.label).toBe('Análise falhou');
  });
});

describe('tempo e dia', () => {
  it('formatMinutes', () => {
    expect(formatMinutes(0)).toBe('0min');
    expect(formatMinutes(45)).toBe('45min');
    expect(formatMinutes(60)).toBe('1h');
    expect(formatMinutes(90)).toBe('1h30');
    expect(formatMinutes(125)).toBe('2h05');
    expect(formatMinutes(-5)).toBe('0min');
  });

  it('dayKey usa a data local e isDayKey confere se o dia existe', () => {
    expect(dayKey(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(isDayKey('2026-12-02')).toBe(true);
    expect(isDayKey('2026-02-30')).toBe(false);
    expect(isDayKey('2026-13-01')).toBe(false);
    expect(isDayKey('02/12/2026')).toBe(false);
    expect(isDayKey(null)).toBe(false);
  });
});

describe('pixelFontSafe', () => {
  it('as placas das colunas, em minúsculas, cabem na fonte de pixels', () => {
    for (const s of SOURCE_STATUSES) expect(pixelFontSafe(statusLabel(s).toLowerCase())).toBe(true);
  });

  it('dígitos e "C" maiúsculo não cabem', () => {
    expect(pixelFontSafe('Concluído')).toBe(false);
    expect(pixelFontSafe('sprint 31')).toBe(false);
    expect(pixelFontSafe('em andamento')).toBe(true);
  });
});
