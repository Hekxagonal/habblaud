// Fork (Board): rótulos e pequenas regras do quadro (puro: sem DOM, testado em labels.test.ts). Os textos passam por
// tr() aqui, com a chave escrita por extenso, para o `npm run i18n:check` enxergar cada um.
import { tr } from '../../../shared/i18n';
import type { BoardColor, BoardSource, CardAnalysis, ClaudeStatus, MrSource, RepoFolderSource, Role, SourceStatus } from '../../../shared/board';

/** Nome da fonte ("Azure", "GitLab", "Jira", "Local"; nos MRs/PRs, também "GitHub"). */
export function sourceLabel(source: BoardSource | MrSource): string {
  switch (source) {
    case 'github':
      return 'GitHub';
    case 'azure':
      return 'Azure';
    case 'gitlab':
      return 'GitLab';
    case 'jira':
      return 'Jira';
    default:
      return tr('Local');
  }
}

/** Rótulo da coluna (o mesmo de SOURCE_STATUS_LABEL, traduzido). */
export function statusLabel(status: SourceStatus): string {
  switch (status) {
    case 'todo':
      return tr('A fazer');
    case 'doing':
      return tr('Em andamento');
    case 'review':
      return tr('Em revisão');
    case 'validation':
      return tr('Em validação');
    default:
      return tr('Concluído');
  }
}

/** O selo do agente no card. */
export function agentLabel(status: ClaudeStatus): string {
  switch (status) {
    case 'working':
      return tr('Agente trabalhando');
    case 'waiting':
      return tr('Agente aguardando você');
    case 'done':
      return tr('Agente finalizou');
    default:
      return tr('Agente falhou');
  }
}

/** Cores do selo do agente: as mesmas dos status do escritório (verde trabalha, âmbar espera, azul terminou). */
export const AGENT_COLOR: Record<ClaudeStatus, BoardColor> = { working: 'green', waiting: 'gold', done: 'blue', failed: 'red' };

export const PRIORITY_COLOR: Record<number, BoardColor> = { 1: 'red', 2: 'orange', 3: 'blue', 4: 'gray' };

/** "Development::Em revisão" -> "Em revisão"; os estados do Azure passam como estão. */
export function displaySourceState(state: string): string {
  return state.split('::').pop() ?? state;
}

export { isStoryType } from '../../../shared/board';

/**
 * O papel como aparece no card. "assignee" não aparece (é o caso comum); os papéis de `azure.identityFields` usam o
 * rótulo do board.json (`roleLabels`) ou o próprio nome.
 */
export function roleTag(role: Role, roleLabels: Readonly<Record<string, string>> = {}): string | null {
  switch (role) {
    case 'assignee':
      return null;
    case 'author':
      return tr('autor');
    case 'reviewer':
      return tr('revisor');
    case 'child':
      return tr('em filho');
    default:
      return (roleLabels[role] ?? role).toLowerCase();
  }
}

/** O papel como opção de filtro. */
export function roleFilterLabel(role: Role, roleLabels: Readonly<Record<string, string>> = {}): string {
  switch (role) {
    case 'assignee':
      return tr('Atribuído a mim');
    case 'author':
      return tr('Criado por mim');
    case 'reviewer':
      return tr('Revisor');
    case 'child':
      return tr('Estou em um filho da história');
    default:
      return roleLabels[role] ?? role;
  }
}

/** De onde veio a pasta do card. */
export function repoSourceLabel(source: RepoFolderSource | null): string {
  switch (source) {
    case 'manual':
      return tr('escolhida por você');
    case 'remote':
      return tr('pelo remote do git');
    case 'link':
      return tr('por link de commit ou PR no card');
    case 'rule':
      return tr('por regra');
    case 'agent':
      return tr('pasta usada pelo agente');
    case 'children':
      return tr('pelos filhos da história');
    case 'label':
      return tr('pela etiqueta Função:Projeto');
    default:
      return '';
  }
}

/** "running" velho demais: a análise foi interrompida (o mesmo prazo do servidor). */
export const ANALYSIS_STALE_MS = 30 * 60_000;

export interface NotesState {
  label: string;
  color: BoardColor;
  /** A Iris está analisando agora (o indicador anima). */
  busy: boolean;
}

/** O que mostrar sobre as anotações do card; null = nada esperando a Iris. */
export function notesState(inboxCount: number, analysis: CardAnalysis | null | undefined, now: number): NotesState | null {
  const reason = analysis?.reason ? analysis.reason : '';
  const stale = analysis?.status === 'running' && now - Date.parse(analysis.since ?? '') >= ANALYSIS_STALE_MS;
  if (stale) return { label: tr('Análise interrompida: peça de novo'), color: 'orange', busy: false };
  switch (analysis?.status) {
    case 'running':
      return { label: tr('Iris analisando…'), color: 'blue', busy: true };
    case 'requested':
      return { label: tr('Análise pedida à Iris'), color: 'blue', busy: false };
    case 'pending':
      return { label: reason ? tr('Aguardando análise: {0}', [reason]) : tr('Aguardando análise'), color: 'orange', busy: false };
    case 'failed':
      return { label: reason ? tr('Análise falhou: {0}', [reason]) : tr('Análise falhou'), color: 'red', busy: false };
  }
  if (inboxCount <= 0) return null;
  return { label: inboxCount === 1 ? tr('1 anotação aguardando a Iris') : tr('{0} anotações aguardando a Iris', [inboxCount]), color: 'gray', busy: false };
}

/** Minutos como os plugins mostram: "45min", "1h", "1h30". */
export function formatMinutes(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m}min`;
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`;
}

/** Data local como chave de dia: "2026-12-02". */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Uma chave de dia válida ("2026-12-02", com mês e dia que existem). */
export function isDayKey(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

/**
 * O rótulo cabe na fonte de pixels? Na Pixelify o "C" maiúsculo parece "O" e os dígitos se confundem (ui/styles.css),
 * então as placas das colunas vão em minúsculas e as que têm dígito ficam na fonte do sistema.
 */
export function pixelFontSafe(text: string): boolean {
  return !/[0-9C]/.test(text);
}
