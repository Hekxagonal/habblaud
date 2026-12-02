// Fork (Board): o uso do banco, os candidatos à limpeza e a limpeza manual (que confere cada id de novo).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLocalCard, getItem, patchItemLocal } from './cards';
import { BoardError, type BoardCtx } from './ctx';
import { openBoardDb } from './db';
import { addInboxEntry } from './notes';
import { cleanup, cleanupCandidates, cleanupResponse, LOCAL_DAYS, sourceLabel, storageInfo, storageResponse, vacuum } from './storage';
import { createTestCtx } from './test-ctx';
import { insertItem, insertRepo, TEST_CONFIG } from './test-items';

const NOW = new Date('2026-03-20T12:00:00.000Z');
const ROOT = resolve('/code');
const newCtx = () => createTestCtx({ config: { ...TEST_CONFIG, reposRoot: ROOT, mergeRequestDays: 30 }, now: NOW });
const thrown = (fn: () => unknown): BoardError => {
  try {
    fn();
  } catch (err) {
    if (err instanceof BoardError) return err;
    throw err;
  }
  throw new Error('não lançou');
};

function insertMr(ctx: BoardCtx, id: string, status: string, updatedAt: string): void {
  const [source, origin, number] = id.split(':') as [string, string, string];
  ctx.db.run(
    `INSERT INTO merge_requests (id, source, origin, ref, title, url, project, repo, status, source_state, draft, author, roles, reviewers, source_branch,
       target_branch, links, created_at, updated_at, synced_at)
     VALUES (?, ?, ?, ?, ?, '', 'Loja', 'loja-web', ?, ?, 0, 'Ana Souza', '[]', '[]', 'fix', 'main', '[]', ?, ?, ?)`,
    id,
    source,
    origin,
    `loja-web!${number}`,
    `MR ${number}`,
    status,
    status,
    updatedAt,
    updatedAt,
    updatedAt,
  );
  ctx.db.run("INSERT INTO mr_comments_cache (mr_id, fetched_for, fetched_at, comments) VALUES (?, ?, ?, '[]')", id, updatedAt, updatedAt);
}

/** Um quadro com um candidato de cada tipo e, ao lado, o que não pode ser apagado. */
function seed() {
  const ctx = newCtx();
  insertRepo(ctx, 'loja-web', resolve(ROOT, 'loja-web'));
  // cards: saiu do sync (candidato) x ainda no sync.
  insertItem(ctx, { id: 'ado:1', missingSince: '2026-03-10T00:00:00.000Z', sourceState: 'Closed', sourceStatus: 'done' });
  insertItem(ctx, { id: 'gitlab:gitlab.example.com:2', missingSince: '2026-03-11T00:00:00.000Z', sourceState: 'Development::Em revisão', sourceStatus: 'review' });
  insertItem(ctx, { id: 'ado:3' });
  patchItemLocal(ctx, 'ado:1', { repoFolder: 'loja-web', note: 'nota antiga' });
  addInboxEntry(ctx, 'ado:1', { source: 'agent', author: 'agente Bruno', text: 'x' });
  ctx.db.run("INSERT INTO item_source_cache (item_id, fetched_for, fetched_at, details) VALUES ('ado:1', 'x', 'x', '{}')");
  // mrs: fechado e mergeado fora da janela de 30 dias (candidatos) x aberto antigo e mergeado recente.
  insertMr(ctx, 'azure:acme:10', 'merged', '2026-01-01T00:00:00.000Z');
  insertMr(ctx, 'gitlab:gitlab.example.com:11', 'closed', '2026-02-01T00:00:00+00:00');
  insertMr(ctx, 'azure:acme:12', 'open', '2025-01-01T00:00:00.000Z');
  insertMr(ctx, 'azure:acme:13', 'merged', '2026-03-15T00:00:00.000Z');
  // localCards: criado há mais de LOCAL_DAYS dias (candidatos, um deles arquivado) x recente.
  insertItem(ctx, { id: 'local:aaaaaa', ref: 'L-1', createdAt: '2026-01-10T00:00:00.000Z', sourceState: 'Concluído', sourceStatus: 'done' });
  insertItem(ctx, { id: 'local:bbbbbb', ref: 'L-2', createdAt: '2026-02-01T00:00:00.000Z', sourceState: 'A fazer', sourceStatus: 'todo' });
  patchItemLocal(ctx, 'local:bbbbbb', { hidden: true });
  const recent = createLocalCard(ctx, { title: 'Recente', createdBy: 'app' });
  return { ctx, recent };
}

describe('storageInfo', () => {
  it('conta as linhas de cada tabela, as maiores primeiro', () => {
    const { ctx } = seed();
    const info = storageInfo(ctx);
    // Banco em memória: sem arquivo.
    expect(info.dbBytes).toBe(0);
    expect(info.freeBytes).toBeGreaterThanOrEqual(0);
    const rows = new Map(info.tables.map((t) => [t.name, t.rows]));
    expect(rows.get('items')).toBe(6);
    expect(rows.get('merge_requests')).toBe(4);
    expect(rows.get('item_local')).toBe(2);
    expect(rows.get('sync_runs')).toBe(0);
    // As tabelas dos plugins também aparecem; as internas do SQLite, não.
    expect(rows.has('plugin_state')).toBe(true);
    expect([...rows.keys()].some((name) => name.startsWith('sqlite_'))).toBe(false);
    expect(info.tables[0]).toEqual({ name: 'items', rows: 6 });
    expect(info.tables.map((t) => t.rows)).toEqual([...info.tables.map((t) => t.rows)].sort((a, b) => b - a));
  });

  it('mede o arquivo do banco (com o WAL)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'board-storage-'));
    const db = openBoardDb(join(dir, 'board.db'));
    try {
      const ctx: BoardCtx = { ...createTestCtx(), db };
      insertItem(ctx, { id: 'ado:1', raw: { fields: { 'System.Description': 'x'.repeat(200_000) } } });
      expect(storageInfo(ctx).dbBytes).toBeGreaterThan(200_000);
      ctx.db.run('DELETE FROM items');
      const result = vacuum(ctx);
      expect(result.before).toBeGreaterThan(200_000);
      expect(result.after).toBeLessThan(result.before);
      expect(storageInfo(ctx).freeBytes).toBe(0);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('candidatos à limpeza', () => {
  it('lista o que saiu do sync, os MRs fechados fora da janela e os cards locais antigos', () => {
    const { ctx } = seed();
    const found = cleanupCandidates(ctx);
    expect(found.limits).toEqual({ mrDays: 30, localDays: LOCAL_DAYS });
    expect(found.sources).toEqual([
      { key: 'azure:acme', label: 'Azure' },
      { key: 'gitlab:gitlab.example.com', label: 'GitLab EXAMPLE' },
    ]);
    expect(found.candidates.cards).toEqual([
      { id: 'ado:1', ref: 'TASK#1', title: 'Card 1', sourceKey: 'azure:acme', sourceLabel: 'Azure', repo: 'loja-web', status: 'Closed (Concluído)', date: '2026-03-10T00:00:00.000Z' },
      {
        id: 'gitlab:gitlab.example.com:2',
        ref: 'app#2',
        title: 'Card 2',
        sourceKey: 'gitlab:gitlab.example.com',
        sourceLabel: 'GitLab EXAMPLE',
        repo: null,
        status: 'Development::Em revisão (Revisão)',
        date: '2026-03-11T00:00:00.000Z',
      },
    ]);
    expect(found.candidates.mrs).toEqual([
      { id: 'azure:acme:10', ref: 'loja-web!10', title: 'MR 10', sourceKey: 'azure:acme', sourceLabel: 'Azure', repo: 'loja-web', status: 'Mergeado', date: '2026-01-01T00:00:00.000Z' },
      { id: 'gitlab:gitlab.example.com:11', ref: 'loja-web!11', title: 'MR 11', sourceKey: 'gitlab:gitlab.example.com', sourceLabel: 'GitLab EXAMPLE', repo: 'loja-web', status: 'Fechado', date: '2026-02-01T00:00:00+00:00' },
    ]);
    expect(found.candidates.localCards.map((c) => [c.id, c.status, c.sourceKey, c.sourceLabel, c.date])).toEqual([
      ['local:aaaaaa', 'Concluído', null, 'Local', '2026-01-10T00:00:00.000Z'],
      ['local:bbbbbb', 'A fazer · arquivado', null, 'Local', '2026-02-01T00:00:00.000Z'],
    ]);

    // GET /storage junta o uso do banco e os candidatos.
    const all = storageResponse(ctx);
    expect(all.candidates).toEqual(found.candidates);
    expect(all.tables.length).toBeGreaterThan(5);
    expect(all).toHaveProperty('dbBytes');
  });

  it('dá nome às fontes', () => {
    expect(sourceLabel('azure', 'acme')).toBe('Azure');
    expect(sourceLabel('gitlab', 'gitlab.example.com')).toBe('GitLab EXAMPLE');
    expect(sourceLabel('gitlab', 'example.com')).toBe('GitLab EXAMPLE');
    expect(sourceLabel('outra', 'x')).toBe('outra');
  });
});

describe('limpeza manual', () => {
  it('apaga só os ids que ainda são candidatos do tipo pedido', () => {
    const { ctx, recent } = seed();
    // ado:3 ainda está no sync; local:aaaaaa é de outro tipo; ado:404 não existe.
    expect(cleanup(ctx, 'cards', ['ado:1', 'ado:1', 'ado:3', 'local:aaaaaa', 'ado:404'])).toBe(1);
    expect(getItem(ctx, 'ado:1')).toBeNull();
    expect(getItem(ctx, 'ado:3')).not.toBeNull();
    expect(getItem(ctx, 'local:aaaaaa')).not.toBeNull();
    // Os dados locais e a cópia dos detalhes do card apagado vão junto.
    expect(ctx.db.get('SELECT 1 AS x FROM item_local WHERE item_id = ?', 'ado:1')).toBeUndefined();
    expect(ctx.db.get('SELECT 1 AS x FROM item_source_cache WHERE item_id = ?', 'ado:1')).toBeUndefined();

    // Um card que voltou no sync depois de listado deixa de ser candidato: é pulado.
    ctx.db.run("UPDATE items SET missing_since = NULL WHERE id = 'gitlab:gitlab.example.com:2'");
    expect(cleanup(ctx, 'cards', ['gitlab:gitlab.example.com:2'])).toBe(0);
    expect(getItem(ctx, 'gitlab:gitlab.example.com:2')).not.toBeNull();

    // MRs: o aberto e o recente ficam; os comentários guardados dos apagados vão junto.
    expect(cleanup(ctx, 'mrs', ['azure:acme:10', 'gitlab:gitlab.example.com:11', 'azure:acme:12', 'azure:acme:13'])).toBe(2);
    expect(ctx.db.all<{ id: string }>('SELECT id FROM merge_requests ORDER BY id').map((r) => r.id)).toEqual(['azure:acme:12', 'azure:acme:13']);
    expect(ctx.db.all<{ mr_id: string }>('SELECT mr_id FROM mr_comments_cache ORDER BY mr_id').map((r) => r.mr_id)).toEqual(['azure:acme:12', 'azure:acme:13']);

    // Cards locais: o recente fica.
    expect(cleanup(ctx, 'localCards', ['local:aaaaaa', 'local:bbbbbb', recent.id])).toBe(2);
    expect(getItem(ctx, recent.id)).not.toBeNull();
    expect(cleanupCandidates(ctx).candidates).toEqual({ cards: [], mrs: [], localCards: [] });
    expect(cleanup(ctx, 'cards', [])).toBe(0);
  });

  it('POST /storage/cleanup confere o corpo e diz quantos apagou e quantos pulou', () => {
    const { ctx } = seed();
    expect(cleanupResponse(ctx, { kind: 'cards', ids: ['ado:1', 'ado:3', 'ado:404'] })).toEqual({ deleted: 1, skipped: 2 });
    expect(cleanupResponse(ctx, { kind: 'mrs', ids: ['azure:acme:12'] })).toEqual({ deleted: 0, skipped: 1 });
    for (const body of [null, {}, { kind: 'tudo', ids: ['ado:1'] }, { kind: 'cards' }, { kind: 'cards', ids: [] }, { kind: 'cards', ids: [''] }, { kind: 'cards', ids: [1] }, { kind: 'cards', ids: 'ado:3' }, { kind: 'cards', ids: Array(5001).fill('x') }]) {
      const err = thrown(() => cleanupResponse(ctx, body));
      expect(err.status, JSON.stringify(body)?.slice(0, 60)).toBe(400);
    }
    expect(getItem(ctx, 'ado:3')).not.toBeNull();
  });

  it('compacta o banco em memória sem erro', () => {
    const { ctx } = seed();
    expect(vacuum(ctx)).toEqual({ before: 0, after: 0 });
    // O banco continua de pé depois do VACUUM.
    expect(storageInfo(ctx).tables.find((t) => t.name === 'items')?.rows).toBe(6);
  });
});
