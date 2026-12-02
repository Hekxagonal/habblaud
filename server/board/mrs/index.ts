// Fork (Board): os MRs/PRs do quadro (meus merge requests do GitLab e pull requests do Azure DevOps). O que o resto do
// servidor usa: o sync completo (runner do serviço de sync), a releitura dos abertos (tarefa periódica), a lista e os
// comentários de um MR.
export { mergeRequestComments } from './comments';
export { listMergeRequests, refreshOpenMergeRequests, syncMergeRequests } from './sync';
export type { ListMergeRequestsOptions, MrSyncOutcome, MrSyncSummary, MrSyncSummaryEntry } from './sync';
