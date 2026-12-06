// Fork (Board): do estado na fonte ("Active", "Development::Em revisão", "closed") para a coluna do quadro. Só a
// camada da fonte: o status local (selo do agente e o escolhido à mão) nunca passa por aqui.
//
// O mapa mora na tabela `status_map` e é editado nas configurações; o que está aqui são os valores de fábrica.
import type { BoardSource, SourceStatus } from '../../shared/board';

export type MappedSource = Exclude<BoardSource, 'local'>;

export interface StatusEntry {
  source: MappedSource;
  sourceState: string;
  sourceStatus: SourceStatus;
}

// Valores de fábrica do `status_map` (em minúsculas).
export const DEFAULT_STATUS_MAP: Record<MappedSource, Record<string, SourceStatus>> = {
  azure: {
    'new': 'todo',
    'to do': 'todo',
    'proposed': 'todo',
    // Devolvido para refazer.
    'returned': 'todo',
    'active': 'doing',
    'in progress': 'doing',
    'committed': 'doing',
    'resolved': 'review',
    'pending validation': 'review',
    'code review': 'review',
    'qa approved': 'validation',
    'validated': 'validation',
    'closed': 'done',
    'done': 'done',
    'canceled': 'done',
    'cancelled': 'done',
  },
  gitlab: {
    // O valor da scoped label de status, sem o prefixo do host (`statusLabelPrefix` no board.json):
    // "Development::Em andamento" cai em "em andamento".
    'to do': 'todo',
    'doing': 'doing',
    'in progress': 'doing',
    'em andamento': 'doing',
    'review': 'review',
    'in review': 'review',
    'em revisão': 'review',
    // Issue aberta sem label de status.
    'opened': 'todo',
    'closed': 'done',
  },
  jira: {
    // O nome do status no Jira (em português e no padrão em inglês). Sem mapeamento, vale a categoria do status
    // (sources/jira.ts): a fazer, em andamento ou concluído.
    'tarefas pendentes': 'todo',
    'a fazer': 'todo',
    'to do': 'todo',
    'backlog': 'todo',
    'em andamento': 'doing',
    'em análise': 'doing',
    'in progress': 'doing',
    'aguardando revisão': 'review',
    'em revisão': 'review',
    'in review': 'review',
    'concluído': 'done',
    'done': 'done',
  },
};

export const FALLBACK_STATUS: SourceStatus = 'todo';

export const normalizeState = (state: string): string => state.trim().toLowerCase();

export type StatusMapper = (source: MappedSource, sourceState: string) => { status: SourceStatus; mapped: boolean };

/**
 * `gitlabLabelPrefixes`: os `statusLabelPrefix` dos hosts do GitLab. O estado guardado é a label inteira
 * ("Development::Em revisão"); vale primeiro o mapeamento dela e, sem ele, o do valor sem o prefixo ("em revisão").
 */
export function createStatusMapper(entries: StatusEntry[], gitlabLabelPrefixes: string[] = []): StatusMapper {
  const byKey = new Map(entries.map((e) => [`${e.source}:${normalizeState(e.sourceState)}`, e.sourceStatus]));
  const prefixes = gitlabLabelPrefixes.map(normalizeState).filter(Boolean);
  return (source, sourceState) => {
    const state = normalizeState(sourceState);
    let status = byKey.get(`${source}:${state}`);
    if (!status && source === 'gitlab') {
      for (const prefix of prefixes) {
        if (!state.startsWith(prefix)) continue;
        status = byKey.get(`gitlab:${state.slice(prefix.length).trim()}`);
        if (status) break;
      }
    }
    return status ? { status, mapped: true } : { status: FALLBACK_STATUS, mapped: false };
  };
}

export const defaultStatusEntries = (): StatusEntry[] =>
  (Object.keys(DEFAULT_STATUS_MAP) as MappedSource[]).flatMap((source) =>
    Object.entries(DEFAULT_STATUS_MAP[source]).map(([sourceState, sourceStatus]) => ({ source, sourceState, sourceStatus })),
  );
