// Fork (Board): a parte das Configurações no servidor de mentira (?mock=1): guarda na memória o que a aba salva (mapa
// de status, regras de pasta, intervalos, sync automático) e inventa os candidatos da limpeza do armazenamento. Tudo
// fictício (organização "acme", gitlab.example.com). O `MockApi` (board/mock.ts) só repassa para cá.
import type {
  BoardCard,
  BoardPluginInfo,
  BoardSettingsResponse,
  BoardSettingsUpdate,
  BoardStorageResponse,
  CleanupItem,
  CleanupKind,
  RepoRule,
  SourceStatus,
  StatusRow,
} from '../../../shared/board';
import { BOARD_COLORS, CLEANUP_KINDS, isSourceStatus } from '../../../shared/board';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const GITLAB_HOST = 'gitlab.example.com';

const key = (source: string, state: string): string => `${source}:${state}`;

/** Plugins a mais na lista de demonstração: um desligado e um que não carregou. */
export const MOCK_EXTRA_PLUGINS: readonly BoardPluginInfo[] = [
  { id: 'relatorios', name: 'Relatórios (desligado)', version: '0.3.0', enabled: false, client: true, rev: 'demo-off' },
  { id: 'etiquetas', name: 'Etiquetas de envio', version: '0.1.0', enabled: true, client: false, rev: 'demo-err', error: 'server.mjs: a função "register" não foi exportada' },
];

function candidates(now: number): Record<CleanupKind, CleanupItem[]> {
  const at = (days: number) => new Date(now - days * DAY).toISOString();
  const azure = { sourceKey: 'azure:acme', sourceLabel: 'Azure · acme' };
  const gitlab = { sourceKey: `gitlab:${GITLAB_HOST}`, sourceLabel: `GitLab · ${GITLAB_HOST}` };
  return {
    cards: [
      { id: 'ado:3990', ref: 'TASK#3990', title: 'Relatório de vendas por região', ...azure, repo: 'loja/web', status: 'Removed', date: at(12) },
      { id: 'ado:3977', ref: 'BUG#3977', title: 'Filtro de data ignora o fuso', ...azure, repo: null, status: 'Closed', date: at(40) },
      { id: `gitlab:${GITLAB_HOST}:150`, ref: 'api#150', title: 'Trocar a biblioteca de datas', ...gitlab, repo: 'loja/api', status: 'closed', date: at(65) },
    ],
    mrs: [
      { id: `gitlab:${GITLAB_HOST}:70`, ref: 'api!70', title: 'Ajuste no cálculo do frete', ...gitlab, repo: 'api', status: 'merged', date: at(48) },
      { id: `gitlab:${GITLAB_HOST}:66`, ref: 'api!66', title: 'Rascunho: fila de e-mails', ...gitlab, repo: 'api', status: 'closed', date: at(90) },
      { id: 'azure:acme:101', ref: 'PR#101', title: 'Corrige o total com cupom', ...azure, repo: 'web', status: 'completed', date: at(55) },
    ],
    localCards: [{ id: 'local:3', ref: 'L-3', title: 'Testar o novo terminal', sourceKey: null, sourceLabel: 'Local', repo: null, status: 'Concluído', date: at(200) }],
  };
}

export class MockSettings {
  /** O mapa de status depois do primeiro "salvar" (antes disso vale o que os cards mostram). */
  private statusMap: Map<string, { source: 'azure' | 'gitlab' | 'jira'; sourceState: string; sourceStatus: SourceStatus }> | null = null;
  private repoRules: RepoRule[] | null = null;
  /** A lista de repositórios com escrita (começa vazia, como no servidor). */
  mrWriteRepos: string[] = [];
  private intervals: Record<string, number> = {};
  private removed = new Set<string>();
  private dbBytes = 1_480_000;
  /** Quantas vezes as pastas foram varridas (a data da varredura acompanha). */
  private scannedAt: string | null = null;

  /** O mapa em uso: os estados dos cards que têm coluna e dois mapeamentos que nenhum card usa. */
  private map(base: BoardSettingsResponse): NonNullable<MockSettings['statusMap']> {
    if (!this.statusMap) {
      this.statusMap = new Map();
      for (const r of base.statusRows) if (r.sourceStatus) this.statusMap.set(key(r.source, r.sourceState), { source: r.source, sourceState: r.sourceState, sourceStatus: r.sourceStatus });
      this.statusMap.set(key('azure', 'Resolved'), { source: 'azure', sourceState: 'Resolved', sourceStatus: 'validation' });
      this.statusMap.set(key('gitlab', 'Development::Bloqueado'), { source: 'gitlab', sourceState: 'Development::Bloqueado', sourceStatus: 'todo' });
    }
    return this.statusMap;
  }

  /** As configurações como a aba as vê: o que veio de `base` com o que foi salvo por cima. */
  view(base: BoardSettingsResponse): BoardSettingsResponse {
    const map = this.map(base);
    const seen = new Set<string>();
    const rows: StatusRow[] = base.statusRows.map((r) => {
      seen.add(key(r.source, r.sourceState));
      return { ...r, sourceStatus: map.get(key(r.source, r.sourceState))?.sourceStatus ?? null };
    });
    for (const [k, m] of map) if (!seen.has(k)) rows.push({ ...m, cardCount: 0 });
    rows.sort((a, b) => a.source.localeCompare(b.source) || a.sourceState.localeCompare(b.sourceState));
    return {
      ...base,
      statusRows: rows,
      repoRules: this.repoRules ?? base.repoRules,
      intervals: base.intervals.map((i) => ({ ...i, seconds: this.intervals[i.key] ?? i.seconds })),
      repos: base.repos.map((r) => ({ ...r, scannedAt: this.scannedAt ?? r.scannedAt })),
      plugins: [...base.plugins, ...MOCK_EXTRA_PLUGINS],
      storage: { ...base.storage, dbBytes: this.dbBytes },
      mrWrite: { available: base.mrWrite.available, repos: this.mrWriteRepos },
    };
  }

  /** Guarda o que veio (com as mesmas recusas do servidor que a tela pode provocar). */
  save(update: BoardSettingsUpdate, base: BoardSettingsResponse): void {
    if (update.localStatusOptions) {
      const labels = new Set<string>();
      for (const o of update.localStatusOptions) {
        const label = o.label.trim();
        if (!label || label.length > 40) throw new Error('localStatusOptions: o nome tem que ter de 1 a 40 caracteres');
        if (labels.has(label.toLowerCase())) throw new Error(`localStatusOptions: nome repetido: ${label}`);
        if (!(BOARD_COLORS as readonly string[]).includes(o.color)) throw new Error(`localStatusOptions: cor desconhecida: ${o.color}`);
        labels.add(label.toLowerCase());
      }
    }
    if (update.mrWriteRepos) {
      for (const r of update.mrWriteRepos) if (!base.mrWrite.available.includes(r)) throw new Error('mrWriteRepos: só os repositórios de github[] do board.json podem ter escrita');
      this.mrWriteRepos = [...update.mrWriteRepos];
    }
    if (update.intervals) {
      for (const [k, seconds] of Object.entries(update.intervals)) {
        const def = base.intervals.find((i) => i.key === k);
        if (!def) throw new Error(`intervals: chave desconhecida: ${k}`);
        if (!Number.isInteger(seconds) || seconds < def.min || seconds > def.max) throw new Error(`intervals.${k}: tem que ser um inteiro de ${def.min} a ${def.max} segundos`);
      }
      Object.assign(this.intervals, update.intervals);
    }
    if (update.statusMap) {
      const next: NonNullable<MockSettings['statusMap']> = new Map();
      for (const e of update.statusMap) {
        if (e.sourceStatus === null) continue;
        if (!isSourceStatus(e.sourceStatus)) throw new Error('statusMap: coluna desconhecida');
        next.set(key(e.source, e.sourceState), { source: e.source, sourceState: e.sourceState, sourceStatus: e.sourceStatus });
      }
      this.statusMap = next;
    }
    if (update.repoRules) {
      for (const r of update.repoRules) {
        if (!r.match.trim()) throw new Error('repoRules: informe o trecho a procurar');
        if (!r.folder) throw new Error('repoRules: escolha a pasta');
      }
      this.repoRules = update.repoRules.map((r) => ({ ...r }));
    }
  }

  /** O card com a coluna que o mapa de agora dá ao estado dele (o servidor refaz isso ao salvar o mapa). */
  applyStatus(card: BoardCard): BoardCard {
    if (card.source === 'local' || !this.statusMap) return card;
    const hit = this.statusMap.get(key(card.source, card.sourceState));
    const sourceStatus = hit?.sourceStatus ?? 'todo';
    if (card.sourceStatus === sourceStatus && card.sourceStatusMapped === !!hit) return card;
    return { ...card, sourceStatus, sourceStatusMapped: !!hit };
  }

  scan(now: number): void {
    this.scannedAt = new Date(now).toISOString();
  }

  storage(base: BoardSettingsResponse, now: number): BoardStorageResponse {
    const all = candidates(now);
    const left = Object.fromEntries(CLEANUP_KINDS.map((k) => [k, all[k].filter((c) => !this.removed.has(`${k}:${c.id}`))])) as Record<CleanupKind, CleanupItem[]>;
    return {
      ...base.storage,
      dbBytes: this.dbBytes,
      sources: [
        { key: 'azure:acme', label: 'Azure · acme' },
        { key: `gitlab:${GITLAB_HOST}`, label: `GitLab · ${GITLAB_HOST}` },
      ],
      limits: { mrDays: 30, localDays: 90 },
      candidates: left,
    };
  }

  /** Apaga os escolhidos; o que não é (mais) candidato é pulado, como no servidor. */
  cleanup(body: unknown, now: number): { deleted: number; skipped: number } {
    const { kind, ids } = (body ?? {}) as { kind?: CleanupKind; ids?: unknown };
    if (!kind || !CLEANUP_KINDS.includes(kind)) throw new Error('kind: tem que ser cards, mrs ou localCards');
    if (!Array.isArray(ids) || !ids.length) throw new Error('ids: informe ao menos um');
    const valid = new Set(candidates(now)[kind].map((c) => c.id));
    let deleted = 0;
    for (const id of ids) {
      const k = `${kind}:${String(id)}`;
      if (!valid.has(String(id)) || this.removed.has(k)) continue;
      this.removed.add(k);
      deleted++;
    }
    return { deleted, skipped: ids.length - deleted };
  }

  vacuum(): { before: number; after: number } {
    const before = this.dbBytes;
    this.dbBytes = Math.max(1_210_000, Math.round(before * 0.82));
    return { before, after: this.dbBytes };
  }
}
