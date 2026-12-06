// Fork (Board): rótulos que o servidor usa nas respostas (a coluna de um card para a Iris, a lista de limpeza). Texto
// em PT: é o que a Iris e a CLI dos agentes já recebem hoje.
import type { BoardSource, SourceStatus } from '../../shared/board';

/** A coluna como a Iris recebe em `column` (GET /api/board/cards/find e /local-cards). Não mude: é contrato. */
export const STATUS_LABEL: Record<SourceStatus, string> = {
  todo: 'A fazer',
  doing: 'Em andamento',
  review: 'Revisão',
  validation: 'Validação',
  done: 'Concluído',
};

export const STATUS_ORDER = Object.keys(STATUS_LABEL) as SourceStatus[];

export const SOURCE_LABEL: Record<BoardSource, string> = { azure: 'Azure', gitlab: 'GitLab', jira: 'Jira', local: 'Local' };

// Tipos de work item do Azure tratados como história: vão ao quadro com os filhos.
const STORY_TYPES = new Set(['user story', 'product backlog item']);
export const isStoryType = (type: string): boolean => STORY_TYPES.has(type.trim().toLowerCase());

/** "Development::Em revisão" -> "Em revisão"; os estados do Azure passam direto. */
export const displaySourceState = (state: string): string => state.split('::').pop() ?? state;

/** Intervalo de sync em segundos -> "30s", "5 min", "5h", "1h30". */
export function formatInterval(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3_600) return `${Math.round(seconds / 60)} min`;
  const h = Math.floor(seconds / 3_600);
  const m = Math.round((seconds % 3_600) / 60);
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`;
}
