// Fork (Board): cards de mentira para os testes do quadro (dados fictícios: organização "acme", gitlab.example.com).
import type { ItemRow } from './cards';
import type { BoardCtx } from './ctx';

/** O board.json dos testes: uma organização do Azure e um host do GitLab, com dois campos de identidade próprios. */
export const TEST_CONFIG = {
  azure: {
    org: 'https://dev.azure.com/acme',
    me: { name: 'Ana Souza', user: 'ana', email: 'ana@example.com' },
    identityFields: [
      { field: 'System.AssignedTo', role: 'assignee' },
      { field: 'Custom.Frontend', role: 'frontend', label: 'Front-end' },
      { field: 'Custom.Backend', role: 'backend' },
    ],
    hiddenChildStates: ['QA Test', 'Closed'],
  },
  gitlab: [
    {
      host: 'gitlab.example.com',
      me: { name: 'Ana Souza', userId: 42, username: 'ana', email: 'ana@example.com' },
      statusLabelPrefix: 'Development::',
    },
  ],
};

/**
 * Grava um card em `items`. A fonte sai do prefixo do id ("ado:", "gitlab:", "local:"); o resto tem um padrão que o
 * teste troca pelo que importa para ele.
 */
export function insertItem(ctx: BoardCtx, over: Partial<ItemRow> & { id: string }): ItemRow {
  const source = over.source ?? (over.id.startsWith('ado:') ? 'azure' : over.id.startsWith('gitlab:') ? 'gitlab' : 'local');
  const number = over.id.split(':').pop()!;
  const at = '2026-03-01T12:00:00.000Z';
  const item: ItemRow = {
    source,
    origin: source === 'azure' ? 'acme' : source === 'gitlab' ? 'gitlab.example.com' : 'local',
    ref: source === 'azure' ? `TASK#${number}` : source === 'gitlab' ? `app#${number}` : `L-${number}`,
    title: `Card ${number}`,
    url: source === 'azure' ? `https://dev.azure.com/acme/Loja/_workitems/edit/${number}` : '',
    project: source === 'gitlab' ? 'grupo/app' : 'Loja',
    projectShort: source === 'gitlab' ? 'app' : 'Loja',
    roles: ['assignee'],
    context: false,
    parentId: null,
    type: source === 'local' ? 'Tarefa local' : 'Task',
    sourceState: 'Active',
    sourceStatus: 'doing',
    sourceStatusMapped: true,
    priority: null,
    tags: [],
    iteration: null,
    checklistDone: null,
    checklistTotal: null,
    createdAt: at,
    updatedAt: at,
    raw: null,
    firstSeenAt: at,
    syncedAt: at,
    missingSince: null,
    linkedRepoIds: null,
    linksCheckedFor: null,
    ...over,
  };
  ctx.db.run(
    `INSERT INTO items (id, source, origin, ref, title, url, project, project_short, roles, type, source_state, source_status,
       source_status_mapped, priority, tags, iteration, checklist_done, checklist_total, created_at, updated_at, raw, first_seen_at,
       synced_at, missing_since, linked_repo_ids, links_checked_for, context, parent_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    item.id,
    item.source,
    item.origin,
    item.ref,
    item.title,
    item.url,
    item.project,
    item.projectShort,
    JSON.stringify(item.roles),
    item.type,
    item.sourceState,
    item.sourceStatus,
    item.sourceStatusMapped ? 1 : 0,
    item.priority,
    JSON.stringify(item.tags),
    item.iteration,
    item.checklistDone,
    item.checklistTotal,
    item.createdAt,
    item.updatedAt,
    item.raw == null ? null : JSON.stringify(item.raw),
    item.firstSeenAt,
    item.syncedAt,
    item.missingSince,
    item.linkedRepoIds ? JSON.stringify(item.linkedRepoIds) : null,
    item.linksCheckedFor,
    item.context ? 1 : 0,
    item.parentId,
  );
  return item;
}

/** Um repositório varrido (tabela `repos`). */
export function insertRepo(ctx: BoardCtx, folder: string, absPath: string, remoteKey: string | null = null): void {
  ctx.db.run('INSERT INTO repos (folder, abs_path, remote_url, remote_key, scanned_at) VALUES (?, ?, NULL, ?, ?)', folder, absPath, remoteKey, '2026-03-01T12:00:00.000Z');
}
