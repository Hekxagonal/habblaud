// Fork (Board): as configurações do banco: o sync automático e os intervalos, o mapa de status, as opções de status
// local, as regras de pasta e o que GET/PUT /api/board/settings devolvem e aceitam.
import { describe, expect, it } from 'vitest';
import { BOARD_COLORS, type BoardSettingsUpdate } from '../../shared/board';
import { BoardError } from './ctx';
import {
  CARDS_INTERVAL,
  CORE_INTERVALS,
  DEFAULT_LOCAL_STATUS_OPTIONS,
  getBoardSettings,
  getLocalStatusOptions,
  getRepoRules,
  getStatusRows,
  getSyncInterval,
  getSyncIntervals,
  isAutoSyncEnabled,
  mergeIntervalDefs,
  OPEN_MRS_INTERVAL,
  saveLocalStatusOptions,
  seedDefaults,
  setAutoSync,
  setSyncIntervals,
  updateBoardSettings,
  type IntervalDef,
} from './settings';
import { defaultStatusEntries } from './status';
import { createTestCtx, type TestCtx } from './test-ctx';

const HOST = 'gitlab.example.com';
const ME = { name: 'Ana Souza', userId: 7, username: 'ana.souza', email: 'ana.souza@acme.example' };
const CONFIG = {
  azure: { org: 'https://dev.azure.com/acme', me: { name: 'Ana Souza', user: 'ana.souza', email: 'ana.souza@acme.example' } },
  gitlab: [{ host: HOST, me: ME, statusLabelPrefix: 'Workflow::' }],
};
const EXTRA = { plugins: [], storage: { dbBytes: 0, freeBytes: 0, tables: [] } };
const HOURS: IntervalDef = { key: 'p:horas:horas', label: 'Horas', default: 18_000, min: 900, max: 604_800 };

function addItem(ctx: TestCtx, id: string, source: string, state: string, status = 'todo', mapped = 0): void {
  ctx.db.run(
    `INSERT INTO items (id, source, origin, ref, title, url, project, project_short, roles, type, source_state, source_status, source_status_mapped, tags, created_at, updated_at, first_seen_at, synced_at)
     VALUES (?, ?, 'o', ?, 't', 'u', 'p', 'p', '[]', 'Task', ?, ?, ?, '[]', 'c', 'u', 'f', 's')`,
    id,
    source,
    id,
    state,
    status,
    mapped,
  );
}

describe('valores de fábrica', () => {
  it('seedDefaults preenche o mapa de status e as opções de status local, só quando estão vazios', () => {
    const ctx = createTestCtx();
    seedDefaults(ctx);
    expect(ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM status_map')!.n).toBe(defaultStatusEntries().length);
    expect(getLocalStatusOptions(ctx)).toEqual([
      { label: 'Foco', color: 'purple' },
      { label: 'Bloqueado', color: 'red' },
      { label: 'Aguardando terceiros', color: 'gold' },
    ]);
    // As cores são as do quadro.
    for (const o of DEFAULT_LOCAL_STATUS_OPTIONS) expect(BOARD_COLORS as readonly string[]).toContain(o.color);

    // Apagar uma opção ou um mapeamento na tela vale: não volta na próxima subida.
    saveLocalStatusOptions(ctx, [{ label: 'Foco', color: 'purple' }]);
    ctx.db.run("DELETE FROM status_map WHERE source = 'azure' AND source_state = 'new'");
    seedDefaults(ctx);
    expect(getLocalStatusOptions(ctx)).toEqual([{ label: 'Foco', color: 'purple' }]);
    expect(ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM status_map')!.n).toBe(defaultStatusEntries().length - 1);
  });

  it('o mapa de fábrica não tem prefixo de label de time nenhum', () => {
    for (const e of defaultStatusEntries()) expect(e.sourceState, e.sourceState).not.toContain('::');
    expect(defaultStatusEntries().filter((e) => e.source === 'gitlab').map((e) => e.sourceState)).toEqual(expect.arrayContaining(['opened', 'closed', 'to do', 'em andamento', 'em revisão']));
  });

  it('uma cor guardada que não é do quadro sai como "gray"', () => {
    const ctx = createTestCtx();
    ctx.db.run("INSERT INTO local_status_options (label, color, position) VALUES ('Antiga', 'volcano', 0), ('Foco', 'purple', 1)");
    expect(getLocalStatusOptions(ctx)).toEqual([
      { label: 'Antiga', color: 'gray' },
      { label: 'Foco', color: 'purple' },
    ]);
  });
});

describe('sync automático e intervalos', () => {
  it('ligado por padrão', () => {
    const ctx = createTestCtx();
    expect(isAutoSyncEnabled(ctx)).toBe(true);
    setAutoSync(ctx, false);
    expect(isAutoSyncEnabled(ctx)).toBe(false);
    setAutoSync(ctx, true);
    expect(isAutoSyncEnabled(ctx)).toBe(true);
  });

  it('os padrões: cards a cada 5 h, MRs abertos a cada 5 min', () => {
    const ctx = createTestCtx();
    expect(getSyncIntervals(ctx)).toEqual({ cards: 18_000, openMrs: 300 });
    expect(CARDS_INTERVAL).toEqual({ default: 18_000, min: 900, max: 604_800 });
    expect(OPEN_MRS_INTERVAL).toEqual({ default: 300, min: 60, max: 86_400 });
    expect(getSyncIntervals(ctx, mergeIntervalDefs([HOURS]))).toEqual({ cards: 18_000, openMrs: 300, 'p:horas:horas': 18_000 });
  });

  it('o que foi salvo fica dentro dos limites de cada chave; o resto não muda', () => {
    const ctx = createTestCtx();
    const defs = mergeIntervalDefs([HOURS]);
    setSyncIntervals(ctx, { cards: 3_600, 'p:horas:horas': 10 }, defs);
    expect(getSyncIntervals(ctx, defs)).toEqual({ cards: 3_600, openMrs: 300, 'p:horas:horas': 900 });
    setSyncIntervals(ctx, { openMrs: 999_999, desconhecida: 5 }, defs);
    expect(getSyncIntervals(ctx, defs)).toEqual({ cards: 3_600, openMrs: 86_400, 'p:horas:horas': 900 });
    expect(JSON.parse(ctx.db.get<{ value: string }>("SELECT value FROM app_settings WHERE key = 'syncIntervals'")!.value)).toEqual({ cards: 3_600, openMrs: 86_400, 'p:horas:horas': 900 });

    // O intervalo de um plugin que não está carregado agora continua guardado.
    setSyncIntervals(ctx, { cards: 7_200 });
    expect(getSyncInterval(ctx, HOURS)).toBe(900);
    // Um valor estragado no banco cai no padrão.
    ctx.db.run("UPDATE app_settings SET value = '{\"cards\": \"muito\", \"openMrs\": 10}' WHERE key = 'syncIntervals'");
    expect(getSyncIntervals(ctx)).toEqual({ cards: 18_000, openMrs: 60 });
    ctx.db.run("UPDATE app_settings SET value = 'não é json' WHERE key = 'syncIntervals'");
    expect(getSyncIntervals(ctx)).toEqual({ cards: 18_000, openMrs: 300 });
  });

  it('mergeIntervalDefs: os do núcleo primeiro, sem repetir chave', () => {
    const merged = mergeIntervalDefs([{ key: 'cards', label: 'Azure DevOps', ...CARDS_INTERVAL }, HOURS], [HOURS]);
    expect(merged).toEqual([...CORE_INTERVALS, HOURS]);
  });
});

describe('getBoardSettings', () => {
  it('junta o que é do banco com as fontes do board.json', () => {
    const ctx = createTestCtx({ config: CONFIG });
    seedDefaults(ctx);
    const plugins = [{ id: 'horas', name: 'Horas', version: '1.0.0', enabled: true, client: true, rev: 'a1' }];
    const storage = { dbBytes: 4_096, freeBytes: 0, tables: [{ name: 'items', rows: 0 }] };
    const settings = getBoardSettings(ctx, { plugins, storage, intervals: [HOURS] });

    expect(settings.autoSync).toBe(true);
    expect(settings.intervals).toEqual([
      { key: 'cards', label: 'Cards e MRs', seconds: 18_000, min: 900, max: 604_800 },
      { key: 'openMrs', label: 'MRs abertos', seconds: 300, min: 60, max: 86_400 },
      { key: 'p:horas:horas', label: 'Horas', seconds: 18_000, min: 900, max: 604_800 },
    ]);
    expect(settings.localStatusOptions).toHaveLength(3);
    // Sem reposRoot: sem pastas.
    expect(settings.reposRoot).toBe('');
    expect(settings.repos).toEqual([]);
    expect(settings.repoRules).toEqual([]);
    // As fontes, sem identidade nem credencial.
    expect(settings.sources).toEqual([
      { source: 'azure', origin: 'acme', label: 'Azure DevOps' },
      { source: 'gitlab', origin: HOST, label: 'GitLab' },
    ]);
    expect(JSON.stringify(settings.sources)).not.toContain('ana.souza');
    expect(settings.plugins).toBe(plugins);
    expect(settings.storage).toBe(storage);
    expect(getBoardSettings(createTestCtx(), EXTRA).sources).toEqual([]);
  });

  it('configError: só aparece quando o board.json está inválido', () => {
    const ctx = createTestCtx({ config: CONFIG });
    expect('configError' in getBoardSettings(ctx, EXTRA)).toBe(false);
    ctx.configError = () => undefined;
    expect('configError' in getBoardSettings(ctx, EXTRA)).toBe(false);
    ctx.configError = () => 'board.json: doneWindowDays tem que ser um inteiro de 1 a 3650';
    const settings = getBoardSettings(ctx, EXTRA);
    expect(settings.configError).toBe('board.json: doneWindowDays tem que ser um inteiro de 1 a 3650');
    // Segue valendo a configuração anterior.
    expect(settings.sources).toHaveLength(2);
  });

  it('statusRows: os estados vistos nos cards (com a contagem) e os mapeamentos que nenhum card usa', () => {
    const ctx = createTestCtx({ config: CONFIG });
    seedDefaults(ctx);
    addItem(ctx, 'ado:1', 'azure', 'Active', 'doing', 1);
    addItem(ctx, 'ado:2', 'azure', 'active', 'doing', 1);
    addItem(ctx, 'ado:3', 'azure', 'Em homologação');
    addItem(ctx, 'gitlab:x:1', 'gitlab', 'Workflow::Em andamento', 'doing', 1);
    addItem(ctx, 'local:1', 'local', 'todo');

    const rows = getStatusRows(ctx);
    const row = (source: string, state: string) => rows.find((r) => r.source === source && r.sourceState.toLowerCase() === state.toLowerCase());
    // Maiúsculas diferentes do mesmo estado contam juntas.
    expect(row('azure', 'active')).toMatchObject({ sourceStatus: 'doing', cardCount: 2 });
    expect(row('azure', 'Em homologação')).toEqual({ source: 'azure', sourceState: 'Em homologação', sourceStatus: null, cardCount: 1 });
    // A label com o prefixo do host aparece inteira, já na coluna do valor sem o prefixo.
    expect(row('gitlab', 'Workflow::Em andamento')).toEqual({ source: 'gitlab', sourceState: 'Workflow::Em andamento', sourceStatus: 'doing', cardCount: 1 });
    expect(row('gitlab', 'closed')).toEqual({ source: 'gitlab', sourceState: 'closed', sourceStatus: 'done', cardCount: 0 });
    // Os cards locais não têm estado na fonte.
    expect(rows.some((r) => (r.source as string) === 'local')).toBe(false);
    // Por fonte, e dentro dela os mais usados primeiro.
    expect(rows[0]).toMatchObject({ source: 'azure', cardCount: 2 });
    expect(rows.map((r) => r.source)).toEqual([...rows.map((r) => r.source)].sort());
  });
});

describe('updateBoardSettings', () => {
  const fresh = () => {
    const ctx = createTestCtx({ config: CONFIG });
    seedDefaults(ctx);
    return ctx;
  };

  it('só o que veio muda', () => {
    const ctx = fresh();
    const before = getBoardSettings(ctx, EXTRA);
    expect(updateBoardSettings(ctx, {})).toEqual({ reapplied: 0 });
    expect(getBoardSettings(ctx, EXTRA)).toEqual(before);

    updateBoardSettings(ctx, { autoSync: false });
    const after = getBoardSettings(ctx, EXTRA);
    expect(after.autoSync).toBe(false);
    expect({ ...after, autoSync: true }).toEqual(before);
  });

  it('intervalos: só as chaves registradas, dentro dos limites', () => {
    const ctx = fresh();
    updateBoardSettings(ctx, { intervals: { cards: 3_600, 'p:horas:horas': 1_800 } }, [HOURS]);
    expect(getSyncIntervals(ctx, mergeIntervalDefs([HOURS]))).toEqual({ cards: 3_600, openMrs: 300, 'p:horas:horas': 1_800 });

    const bad = (update: unknown, where: RegExp, defs: IntervalDef[] = [HOURS]) => {
      let err: unknown;
      try {
        updateBoardSettings(ctx, update as BoardSettingsUpdate, defs);
      } catch (e) {
        err = e;
      }
      expect(err, JSON.stringify(update)).toBeInstanceOf(BoardError);
      expect((err as BoardError).status).toBe(400);
      expect((err as BoardError).message).toMatch(where);
    };
    bad({ intervals: { cards: 60 } }, /intervals\.cards: tem que ser um inteiro de 900 a 604800/);
    bad({ intervals: { cards: 3_600.5 } }, /intervals\.cards/);
    bad({ intervals: { openMrs: '300' } }, /intervals\.openMrs/);
    bad({ intervals: { pipelines: 30 } }, /intervals\.pipelines: intervalo desconhecido/);
    // Sem o plugin registrado, a chave dele não é aceita.
    bad({ intervals: { 'p:horas:horas': 1_800 } }, /intervalo desconhecido/, []);
    bad({ intervals: [300] }, /intervals: tem que ser um objeto/);
    // Um campo errado não deixa nada pela metade.
    bad({ autoSync: false, intervals: { cards: 1 } }, /intervals\.cards/);
    expect(isAutoSyncEnabled(ctx)).toBe(true);
    expect(getSyncIntervals(ctx).cards).toBe(3_600);
  });

  it('o mapa de status é trocado inteiro e reaplicado nos cards; null tira o mapeamento', () => {
    const ctx = fresh();
    addItem(ctx, 'ado:1', 'azure', 'Active', 'doing', 1);
    addItem(ctx, 'ado:2', 'azure', 'Em homologação');
    addItem(ctx, 'gitlab:x:1', 'gitlab', 'opened', 'todo', 1);

    const { reapplied } = updateBoardSettings(ctx, {
      statusMap: [
        { source: 'azure', sourceState: ' Em Homologação ', sourceStatus: 'validation' },
        { source: 'azure', sourceState: 'Active', sourceStatus: null },
        { source: 'gitlab', sourceState: 'opened', sourceStatus: 'todo' },
      ],
    });
    // ado:1 perdeu o mapeamento (volta a "todo", não mapeado) e ado:2 ganhou um.
    expect(reapplied).toBe(2);
    expect(ctx.db.all('SELECT source, source_state, source_status FROM status_map ORDER BY source')).toEqual([
      { source: 'azure', source_state: 'em homologação', source_status: 'validation' },
      { source: 'gitlab', source_state: 'opened', source_status: 'todo' },
    ]);
    const items = Object.fromEntries(ctx.db.all<{ id: string; source_status: string; source_status_mapped: number }>('SELECT id, source_status, source_status_mapped FROM items').map((r) => [r.id, `${r.source_status}:${r.source_status_mapped}`]));
    expect(items).toEqual({ 'ado:1': 'todo:0', 'ado:2': 'validation:1', 'gitlab:x:1': 'todo:1' });
  });

  it('opções de status local e regras de pasta são trocadas inteiras, na ordem que vieram', () => {
    const ctx = fresh();
    updateBoardSettings(ctx, {
      localStatusOptions: [
        { label: ' Em pausa ', color: 'cyan' },
        { label: 'Foco', color: 'purple' },
      ],
      repoRules: [
        { source: 'azure', match: ' carrinho ', folder: 'acme/loja-web' },
        { source: 'any', match: '/\\bapi\\b/', folder: 'acme/loja-api' },
      ],
    });
    expect(getLocalStatusOptions(ctx)).toEqual([
      { label: 'Em pausa', color: 'cyan' },
      { label: 'Foco', color: 'purple' },
    ]);
    expect(getRepoRules(ctx)).toEqual([
      { source: 'azure', match: 'carrinho', folder: 'acme/loja-web' },
      { source: 'any', match: '/\\bapi\\b/', folder: 'acme/loja-api' },
    ]);
    updateBoardSettings(ctx, { localStatusOptions: [], repoRules: [] });
    expect(getLocalStatusOptions(ctx)).toEqual([]);
    expect(getRepoRules(ctx)).toEqual([]);
  });

  it('recusa com 400 o que veio errado', () => {
    const ctx = fresh();
    const before = getBoardSettings(ctx, EXTRA);
    const bad = (update: unknown, where: RegExp) => {
      expect(() => updateBoardSettings(ctx, update as BoardSettingsUpdate), JSON.stringify(update)).toThrow(BoardError);
      expect(() => updateBoardSettings(ctx, update as BoardSettingsUpdate)).toThrow(where);
    };
    bad(null, /objeto/);
    bad([], /objeto/);
    bad({ autoSync: 'sim' }, /autoSync/);
    bad({ statusMap: {} }, /statusMap: tem que ser uma lista/);
    bad({ statusMap: [{ source: 'local', sourceState: 'x', sourceStatus: 'todo' }] }, /statusMap\[0\]\.source/);
    bad({ statusMap: [{ source: 'azure', sourceState: '  ', sourceStatus: 'todo' }] }, /statusMap\[0\]\.sourceState/);
    bad({ statusMap: [{ source: 'azure', sourceState: 'Active', sourceStatus: 'fazendo' }] }, /statusMap\[0\]\.sourceStatus/);
    bad({ statusMap: [{ source: 'azure', sourceState: 'Active' }] }, /statusMap\[0\]\.sourceStatus/);
    bad({ localStatusOptions: [{ label: '', color: 'red' }] }, /localStatusOptions\[0\]\.label/);
    bad({ localStatusOptions: [{ label: 'x'.repeat(41), color: 'red' }] }, /localStatusOptions\[0\]\.label/);
    bad({ localStatusOptions: [{ label: 'Foco', color: 'volcano' }] }, /localStatusOptions\[0\]\.color/);
    bad({ localStatusOptions: [{ label: 'Foco', color: 'red' }, { label: 'foco', color: 'blue' }] }, /rótulos repetidos/);
    bad({ repoRules: [{ source: 'trello', match: 'x', folder: 'y' }] }, /repoRules\[0\]\.source/);
    bad({ repoRules: [{ source: 'any', match: '', folder: 'y' }] }, /repoRules\[0\]\.match/);
    bad({ repoRules: [{ source: 'any', match: 'x'.repeat(201), folder: 'y' }] }, /repoRules\[0\]\.match/);
    bad({ repoRules: [{ source: 'any', match: '/(/', folder: 'y' }] }, /regex inválida/);
    bad({ repoRules: [{ source: 'any', match: 'x', folder: ' ' }] }, /repoRules\[0\]\.folder/);
    expect(getBoardSettings(ctx, EXTRA)).toEqual(before);
  });
});
