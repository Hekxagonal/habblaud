// Fork (Board): as configurações que moram no banco do quadro e mudam pela tela (o que é de quem usa fica no
// board.json, server/board/config.ts): o sync automático e os intervalos dele (`app_settings`), o mapa de status, as
// opções de status local e as regras de pasta.
import {
  BOARD_COLORS,
  isSourceStatus,
  type BoardPluginInfo,
  type BoardSettingsResponse,
  type BoardSettingsUpdate,
  type BoardSource,
  type LocalStatusOption,
  type RepoInfo,
  type RepoRule,
  type SourceStatus,
  type StatusRow,
  type SyncIntervalInfo,
  type SyncIntervals,
} from '../../shared/board';
import { BoardError, isObj, type BoardCtx } from './ctx';
import { json } from './db';
import { getMrWriteRepos, mrWriteAvailable, setMrWriteRepos } from './mrs/write-list';
import { configuredSources } from './sources';
import { createStatusMapper, defaultStatusEntries, normalizeState, type MappedSource, type StatusEntry, type StatusMapper } from './status';

// --- app_settings ----------------------------------------------------------------------------------------------------

/** Um valor de `app_settings` (JSON); `fallback` se não existe ou não é JSON. */
export function getAppSetting<T>(ctx: BoardCtx, key: string, fallback: T): T {
  const row = ctx.db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', key);
  return row ? json<T>(row.value, fallback) : fallback;
}

export function setAppSetting(ctx: BoardCtx, key: string, value: unknown): void {
  ctx.db.run('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}

/** O sync automático (cards, MRs, fontes e tarefas dos plugins). Ligado por padrão; os botões funcionam de todo jeito. */
export function isAutoSyncEnabled(ctx: BoardCtx): boolean {
  return getAppSetting<unknown>(ctx, 'autoSync', true) !== false;
}

export function setAutoSync(ctx: BoardCtx, enabled: boolean): void {
  setAppSetting(ctx, 'autoSync', enabled);
}

// --- Intervalos ------------------------------------------------------------------------------------------------------
// Em segundos, na chave `syncIntervals` do app_settings: {"cards": 18000, "openMrs": 300, "p:<plugin>:<fonte>": ...}.
// As chaves "cards" e "openMrs" existem sempre; as outras são as que as fontes de sync e as tarefas do agendador
// registram (server/board/sync-service.ts e scheduler.ts).

export interface IntervalLimits {
  default: number;
  min: number;
  max: number;
}

export interface IntervalDef extends IntervalLimits {
  key: string;
  /** Rótulo em PT (quem mostra passa por tr()). */
  label: string;
}

/** Cards (Azure DevOps e GitLab) e a lista completa de MRs: a cada 5 h. */
export const CARDS_INTERVAL: IntervalLimits = { default: 5 * 3_600, min: 15 * 60, max: 7 * 86_400 };
/** Só os MRs/PRs abertos, um por um: a cada 5 min. */
export const OPEN_MRS_INTERVAL: IntervalLimits = { default: 5 * 60, min: 60, max: 86_400 };

export const CORE_INTERVALS: IntervalDef[] = [
  { key: 'cards', label: 'Cards e MRs', ...CARDS_INTERVAL },
  { key: 'openMrs', label: 'MRs abertos', ...OPEN_MRS_INTERVAL },
];

/** Os do núcleo e depois os registrados, sem repetir chave (vale a primeira). */
export function mergeIntervalDefs(...lists: IntervalDef[][]): IntervalDef[] {
  const byKey = new Map<string, IntervalDef>();
  for (const def of [...CORE_INTERVALS, ...lists.flat()]) if (!byKey.has(def.key)) byKey.set(def.key, def);
  return [...byKey.values()];
}

const clampInterval = (def: IntervalLimits, value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(def.max, Math.max(def.min, Math.round(value))) : def.default;

const savedIntervals = (ctx: BoardCtx): Record<string, unknown> => {
  const saved = getAppSetting<unknown>(ctx, 'syncIntervals', {});
  return isObj(saved) ? saved : {};
};

/** O intervalo de uma chave, em segundos: o salvo (dentro dos limites) ou o padrão. */
export function getSyncInterval(ctx: BoardCtx, def: IntervalLimits & { key: string }): number {
  return clampInterval(def, savedIntervals(ctx)[def.key]);
}

export function getSyncIntervals(ctx: BoardCtx, defs: IntervalDef[] = CORE_INTERVALS): SyncIntervals {
  const saved = savedIntervals(ctx);
  return Object.fromEntries(defs.map((def) => [def.key, clampInterval(def, saved[def.key])]));
}

/**
 * Salva os intervalos que vieram (dentro dos limites de cada um); os outros ficam como estavam. Chave que não está em
 * `defs` é ignorada.
 */
export function setSyncIntervals(ctx: BoardCtx, intervals: SyncIntervals, defs: IntervalDef[] = CORE_INTERVALS): void {
  const next = { ...savedIntervals(ctx) };
  for (const def of defs) {
    if (intervals[def.key] !== undefined) next[def.key] = clampInterval(def, intervals[def.key]);
  }
  setAppSetting(ctx, 'syncIntervals', next);
}

// --- Mapa de status --------------------------------------------------------------------------------------------------

interface StatusMapRow {
  source: MappedSource;
  source_state: string;
  source_status: SourceStatus;
}

const statusMapRows = (ctx: BoardCtx): StatusMapRow[] => ctx.db.all<StatusMapRow>('SELECT source, source_state, source_status FROM status_map');

export function loadStatusMapper(ctx: BoardCtx): StatusMapper {
  const entries = statusMapRows(ctx).map((r) => ({ source: r.source, sourceState: r.source_state, sourceStatus: r.source_status }));
  return createStatusMapper(entries, ctx.config().gitlab.flatMap((h) => h.statusLabelPrefix ?? []));
}

/**
 * Recalcula a coluna dos cards guardados depois que o mapa mudou, para o quadro refletir sem esperar o próximo sync.
 * Devolve quantos cards mudaram.
 */
export function reapplyStatusMap(ctx: BoardCtx): number {
  const mapStatus = loadStatusMapper(ctx);
  const rows = ctx.db.all<{ id: string; source: MappedSource; source_state: string; source_status: string; source_status_mapped: number }>(
    "SELECT id, source, source_state, source_status, source_status_mapped FROM items WHERE source <> 'local'",
  );
  let changed = 0;
  ctx.db.tx(() => {
    for (const row of rows) {
      const { status, mapped } = mapStatus(row.source, row.source_state);
      if (status === row.source_status && mapped === (Number(row.source_status_mapped) === 1)) continue;
      ctx.db.run('UPDATE items SET source_status = ?, source_status_mapped = ? WHERE id = ?', status, mapped ? 1 : 0, row.id);
      changed++;
    }
  });
  return changed;
}

/** Troca o mapa inteiro e reaplica nos cards guardados. Devolve quantos cards mudaram de coluna. */
export function saveStatusMap(ctx: BoardCtx, entries: StatusEntry[]): number {
  return ctx.db.tx(() => {
    ctx.db.run('DELETE FROM status_map');
    // Se o mesmo estado vier duas vezes (maiúsculas diferentes), vale o último.
    const unique = new Map(entries.map((e) => [`${e.source}:${normalizeState(e.sourceState)}`, e]));
    for (const e of unique.values()) {
      ctx.db.run('INSERT INTO status_map (source, source_state, source_status) VALUES (?, ?, ?)', e.source, normalizeState(e.sourceState), e.sourceStatus);
    }
    return reapplyStatusMap(ctx);
  });
}

/** As linhas da tela de mapeamento: os estados vistos nos cards guardados e os mapeamentos que nenhum card usa. */
export function getStatusRows(ctx: BoardCtx): StatusRow[] {
  const mapStatus = loadStatusMapper(ctx);
  const rows = new Map<string, StatusRow>();

  // Os estados vistos nos cards, como a fonte escreve (com as maiúsculas dela).
  const seen = ctx.db.all<{ source: MappedSource; source_state: string; n: number }>(
    "SELECT source, source_state, COUNT(*) AS n FROM items WHERE source <> 'local' GROUP BY source, source_state ORDER BY n DESC",
  );
  for (const { source, source_state, n } of seen) {
    const key = `${source}:${normalizeState(source_state)}`;
    const row = rows.get(key);
    if (row) {
      row.cardCount += Number(n);
      continue;
    }
    const { status, mapped } = mapStatus(source, source_state);
    rows.set(key, { source, sourceState: source_state, sourceStatus: mapped ? status : null, cardCount: Number(n) });
  }

  // Os mapeamentos salvos que nenhum card usa agora.
  for (const entry of statusMapRows(ctx)) {
    const key = `${entry.source}:${entry.source_state}`;
    if (!rows.has(key)) rows.set(key, { source: entry.source, sourceState: entry.source_state, sourceStatus: entry.source_status, cardCount: 0 });
  }

  return [...rows.values()].sort((a, b) => a.source.localeCompare(b.source) || b.cardCount - a.cardCount || a.sourceState.localeCompare(b.sourceState));
}

// --- Status local ----------------------------------------------------------------------------------------------------

export const DEFAULT_LOCAL_STATUS_OPTIONS: LocalStatusOption[] = [
  { label: 'Foco', color: 'purple' },
  { label: 'Bloqueado', color: 'red' },
  { label: 'Aguardando terceiros', color: 'gold' },
];

const isBoardColor = (v: unknown): boolean => typeof v === 'string' && (BOARD_COLORS as readonly string[]).includes(v);

/** As opções de status local, na ordem da tela. Uma cor guardada que não é do quadro sai como "gray". */
export function getLocalStatusOptions(ctx: BoardCtx): LocalStatusOption[] {
  return ctx.db
    .all<{ label: string; color: string }>('SELECT label, color FROM local_status_options ORDER BY position')
    .map((o) => ({ label: o.label, color: isBoardColor(o.color) ? o.color : 'gray' }));
}

export function saveLocalStatusOptions(ctx: BoardCtx, options: LocalStatusOption[]): void {
  ctx.db.tx(() => {
    ctx.db.run('DELETE FROM local_status_options');
    options.forEach((o, position) => {
      ctx.db.run('INSERT INTO local_status_options (label, color, position) VALUES (?, ?, ?)', o.label.trim(), o.color, position);
    });
  });
}

/**
 * Preenche as tabelas de configuração no primeiro uso. Só quando estão vazias: assim apagar um mapeamento ou uma opção
 * na tela vale.
 */
export function seedDefaults(ctx: BoardCtx): void {
  ctx.db.tx(() => {
    // Por fonte: a que ainda não tem nenhuma linha ganha os valores de fábrica (uma fonte nova, como o Jira, entra
    // num banco que já tem o mapa das outras).
    const seeded = new Set(ctx.db.all<{ source: string }>('SELECT DISTINCT source FROM status_map').map((r) => r.source));
    for (const e of defaultStatusEntries()) {
      if (seeded.has(e.source)) continue;
      ctx.db.run('INSERT INTO status_map (source, source_state, source_status) VALUES (?, ?, ?)', e.source, e.sourceState, e.sourceStatus);
    }
    const options = Number(ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM local_status_options')?.n ?? 0);
    if (options === 0) {
      DEFAULT_LOCAL_STATUS_OPTIONS.forEach((o, position) => {
        ctx.db.run('INSERT INTO local_status_options (label, color, position) VALUES (?, ?, ?)', o.label, o.color, position);
      });
    }
  });
}

// --- Pastas ----------------------------------------------------------------------------------------------------------

export function getRepoRules(ctx: BoardCtx): RepoRule[] {
  return ctx.db.all<RepoRule>('SELECT source, match, folder FROM repo_rules ORDER BY position');
}

export function saveRepoRules(ctx: BoardCtx, rules: RepoRule[]): void {
  ctx.db.tx(() => {
    ctx.db.run('DELETE FROM repo_rules');
    rules.forEach((r, position) => {
      ctx.db.run('INSERT INTO repo_rules (source, match, folder, position) VALUES (?, ?, ?, ?)', r.source, r.match.trim(), r.folder, position);
    });
  });
}

export function getRepos(ctx: BoardCtx): (RepoInfo & { scannedAt: string })[] {
  if (!ctx.config().reposRoot) return [];
  return ctx.db
    .all<{ folder: string; abs_path: string; remote_url: string | null; scanned_at: string }>('SELECT folder, abs_path, remote_url, scanned_at FROM repos ORDER BY folder')
    .map((r) => ({ folder: r.folder, absPath: r.abs_path, remoteUrl: r.remote_url, scannedAt: r.scanned_at }));
}

// --- GET / PUT /api/board/settings -----------------------------------------------------------------------------------

const SOURCE_LABEL: Record<MappedSource, string> = { azure: 'Azure DevOps', gitlab: 'GitLab', jira: 'Jira' };

export interface BoardSettingsExtra {
  /** O que não é daqui: quem chama preenche. */
  plugins: BoardPluginInfo[];
  storage: BoardSettingsResponse['storage'];
  /** Os intervalos registrados (BoardScheduler.intervals()). Sem isto, só os do núcleo. */
  intervals?: IntervalDef[];
}

export function getBoardSettings(ctx: BoardCtx, extra: BoardSettingsExtra): BoardSettingsResponse {
  const config = ctx.config();
  const defs = mergeIntervalDefs(extra.intervals ?? []);
  const seconds = getSyncIntervals(ctx, defs);
  const intervals: SyncIntervalInfo[] = defs.map((d) => ({ key: d.key, label: d.label, seconds: seconds[d.key] ?? d.default, min: d.min, max: d.max }));
  const configError = ctx.configError?.();
  return {
    // O board.json inválido: a tela mostra o erro (o quadro segue com a configuração anterior).
    ...(configError ? { configError } : {}),
    autoSync: isAutoSyncEnabled(ctx),
    intervals,
    statusRows: getStatusRows(ctx),
    localStatusOptions: getLocalStatusOptions(ctx),
    reposRoot: config.reposRoot ?? '',
    repos: getRepos(ctx),
    repoRules: getRepoRules(ctx),
    sources: configuredSources(config).map((s) => ({ source: s.source, origin: s.origin, label: SOURCE_LABEL[s.source] })),
    plugins: extra.plugins,
    storage: extra.storage,
    mrWrite: { available: mrWriteAvailable(ctx), repos: getMrWriteRepos(ctx) },
  };
}

const MAX_LIST = 500;

function isValidRule(match: string): boolean {
  const re = match.match(/^\/(.+)\/([a-z]*)$/);
  if (!re) return true;
  try {
    new RegExp(re[1]!, re[2]!);
    return true;
  } catch {
    return false;
  }
}

/** Confere o corpo do PUT (veio de fora). Lança BoardError 400 dizendo o campo errado. */
export function parseSettingsUpdate(body: unknown, defs: IntervalDef[] = CORE_INTERVALS, mrWriteOptions?: string[]): BoardSettingsUpdate {
  const bad = (why: string): never => {
    throw new BoardError(400, why);
  };
  if (!isObj(body)) return bad('o corpo tem que ser um objeto');
  const out: BoardSettingsUpdate = {};
  const list = (value: unknown, name: string): unknown[] => {
    if (!Array.isArray(value) || value.length > MAX_LIST) return bad(`${name}: tem que ser uma lista (até ${MAX_LIST} itens)`);
    return value;
  };

  if (body.autoSync !== undefined) {
    if (typeof body.autoSync !== 'boolean') bad('autoSync: tem que ser true ou false');
    out.autoSync = body.autoSync as boolean;
  }

  if (body.intervals !== undefined) {
    if (!isObj(body.intervals)) return bad('intervals: tem que ser um objeto {chave: segundos}');
    out.intervals = {};
    for (const [key, value] of Object.entries(body.intervals)) {
      const def = defs.find((d) => d.key === key);
      if (!def) return bad(`intervals.${key}: intervalo desconhecido (os que existem: ${defs.map((d) => d.key).join(', ')})`);
      if (typeof value !== 'number' || !Number.isInteger(value) || value < def.min || value > def.max) {
        return bad(`intervals.${key}: tem que ser um inteiro de ${def.min} a ${def.max} (segundos)`);
      }
      out.intervals[key] = value;
    }
  }

  if (body.statusMap !== undefined) {
    out.statusMap = list(body.statusMap, 'statusMap').map((e, i) => {
      if (!isObj(e)) return bad(`statusMap[${i}]: inválido`);
      if (e.source !== 'azure' && e.source !== 'gitlab' && e.source !== 'jira') return bad(`statusMap[${i}].source: tem que ser azure, gitlab ou jira`);
      const sourceState = typeof e.sourceState === 'string' ? e.sourceState.trim() : '';
      if (!sourceState) return bad(`statusMap[${i}].sourceState: tem que ser um texto`);
      if (e.sourceStatus !== null && !isSourceStatus(e.sourceStatus)) return bad(`statusMap[${i}].sourceStatus: coluna desconhecida`);
      return { source: e.source, sourceState, sourceStatus: e.sourceStatus as SourceStatus | null };
    });
  }

  if (body.localStatusOptions !== undefined) {
    out.localStatusOptions = list(body.localStatusOptions, 'localStatusOptions').map((o, i) => {
      if (!isObj(o)) return bad(`localStatusOptions[${i}]: inválido`);
      const label = typeof o.label === 'string' ? o.label.trim() : '';
      if (!label || label.length > 40) return bad(`localStatusOptions[${i}].label: tem que ser um texto de 1 a 40 caracteres`);
      if (!isBoardColor(o.color)) return bad(`localStatusOptions[${i}].color: tem que ser uma de ${BOARD_COLORS.join(', ')}`);
      return { label, color: o.color as string };
    });
    if (new Set(out.localStatusOptions.map((o) => o.label.toLowerCase())).size !== out.localStatusOptions.length) bad('localStatusOptions: rótulos repetidos');
  }

  if (body.repoRules !== undefined) {
    out.repoRules = list(body.repoRules, 'repoRules').map((r, i) => {
      if (!isObj(r)) return bad(`repoRules[${i}]: inválido`);
      if (r.source !== 'any' && r.source !== 'azure' && r.source !== 'gitlab' && r.source !== 'jira' && r.source !== 'local') return bad(`repoRules[${i}].source: tem que ser any, azure, gitlab, jira ou local`);
      const match = typeof r.match === 'string' ? r.match.trim() : '';
      if (!match || match.length > 200) return bad(`repoRules[${i}].match: tem que ser um texto de 1 a 200 caracteres`);
      if (!isValidRule(match)) return bad(`repoRules[${i}].match: regex inválida`);
      const folder = typeof r.folder === 'string' ? r.folder.trim() : '';
      if (!folder) return bad(`repoRules[${i}].folder: tem que ser um texto`);
      return { source: r.source as BoardSource | 'any', match, folder };
    });
  }

  if (body.mrWriteRepos !== undefined) {
    // Só entra o que está em `github[]` do board.json, escrito como está lá.
    const options = mrWriteOptions ?? [];
    out.mrWriteRepos = list(body.mrWriteRepos, 'mrWriteRepos').map((r, i) => {
      const found = typeof r === 'string' ? options.find((o) => o.toLowerCase() === r.trim().toLowerCase()) : undefined;
      if (!found) return bad(`mrWriteRepos[${i}]: só os repositórios de github[] do board.json podem ter escrita${options.length ? ` (${options.join(', ')})` : ''}`);
      return found;
    });
  }
  return out;
}

/**
 * Aplica o que veio (o resto fica como está), tudo ou nada. `intervals`: os intervalos registrados
 * (BoardScheduler.intervals()); sem isto, só os do núcleo são aceitos. Devolve quantos cards mudaram de coluna com o
 * mapa novo. Lança BoardError 400 se algo veio errado.
 */
export function updateBoardSettings(ctx: BoardCtx, update: BoardSettingsUpdate, intervals: IntervalDef[] = []): { reapplied: number } {
  const defs = mergeIntervalDefs(intervals);
  const u = parseSettingsUpdate(update, defs, mrWriteAvailable(ctx));
  return ctx.db.tx(() => {
    if (u.autoSync !== undefined) setAutoSync(ctx, u.autoSync);
    if (u.intervals) setSyncIntervals(ctx, u.intervals, defs);
    let reapplied = 0;
    if (u.statusMap) {
      // null = sem mapeamento: a linha sai do mapa (o estado cai em "todo").
      reapplied = saveStatusMap(
        ctx,
        u.statusMap.flatMap((e) => (e.sourceStatus ? [{ source: e.source, sourceState: e.sourceState, sourceStatus: e.sourceStatus }] : [])),
      );
    }
    if (u.localStatusOptions) saveLocalStatusOptions(ctx, u.localStatusOptions);
    if (u.repoRules) saveRepoRules(ctx, u.repoRules);
    if (u.mrWriteRepos) setMrWriteRepos(ctx, u.mrWriteRepos);
    return { reapplied };
  });
}
