// Fork (Board): as rotas de verdade (httpApi), com a resposta no formato que o servidor manda.
import { describe, expect, it } from 'vitest';
import { failedSources, httpApi } from './api';

describe('httpApi.sync', () => {
  it('lê a resposta do servidor e acha as fontes que falharam', async () => {
    const answer = {
      ok: false,
      joined: false,
      startedAt: '2026-01-01T10:00:00.000Z',
      finishedAt: '2026-01-01T10:00:05.000Z',
      sources: {
        azure: { ok: false, error: 'az: sem conexão', changed: null, durationMs: 10 },
        gitlab: { ok: true, changed: 2, durationMs: 20 },
      },
      extras: {},
      nextAutoSyncAt: null,
    };
    const api = httpApi((async () => new Response(JSON.stringify(answer), { status: 200 })) as typeof fetch);
    const result = await api.sync();
    expect(failedSources(result)).toEqual([{ id: 'azure', error: 'az: sem conexão' }]);
  });
});
