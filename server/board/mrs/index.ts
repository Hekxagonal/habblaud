// Fork (Board): os MRs/PRs do quadro (meus merge requests do GitLab e pull requests do Azure DevOps). O que o resto do
// servidor usa: o sync completo (runner do serviço de sync), a releitura dos abertos (tarefa periódica), a lista e os
// comentários de um MR; e a escrita em PRs do GitHub de repositórios da lista de escrita (write.ts).
export { mergeRequestComments } from './comments';
export { commentOnMr, editMr, listMrWrites, mergeCheck, mergeMr, reviewMr } from './write';
export { listMergeRequests, refreshOpenMergeRequests, syncMergeRequests } from './sync';
export type { ListMergeRequestsOptions, MrSyncOutcome, MrSyncSummary, MrSyncSummaryEntry } from './sync';
