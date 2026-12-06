// Fork (Board): as fontes de cards configuradas no board.json, como tarefas que o sync roda (server/board/sync.ts).
import type { BoardSource, SourceResult } from '../../../shared/board';
import type { BoardConfig } from '../config';
import type { BoardCtx } from '../ctx';
import type { StatusMapper } from '../status';
import { fetchAzure } from './azure';
import { fetchGitlab } from './gitlab';
import { fetchJira } from './jira';

export interface SourceJob {
  source: BoardSource;
  origin: string;
  run: () => Promise<SourceResult>;
}

export type SourceOutcome = ({ ok: true; durationMs: number } & SourceResult) | { ok: false; source: BoardSource; origin: string; durationMs: number; error: string };

/** Toda fonte/origem configurada, sem montar as tarefas. */
export function configuredSources(config: BoardConfig): { source: Exclude<BoardSource, 'local'>; origin: string }[] {
  return [
    ...(config.azure ? [{ source: 'azure' as const, origin: config.azure.orgName }] : []),
    ...config.gitlab.map((h) => ({ source: 'gitlab' as const, origin: h.host })),
    ...config.jira.map((j) => ({ source: 'jira' as const, origin: j.name })),
  ];
}

/**
 * Uma tarefa por fonte/origem configurada. `origin` é o mesmo `origin` dos cards que a tarefa devolve: é por ele que
 * o sync sabe quais cards sumiram.
 */
export function sourceJobs(ctx: BoardCtx, config: BoardConfig, mapStatus: StatusMapper, only?: BoardSource): SourceJob[] {
  const jobs: SourceJob[] = [];

  if (config.azure && (!only || only === 'azure')) {
    const azure = config.azure;
    jobs.push({ source: 'azure', origin: azure.orgName, run: () => fetchAzure(ctx, azure, config.doneWindowDays, mapStatus) });
  }
  if (!only || only === 'gitlab') {
    for (const host of config.gitlab) {
      jobs.push({ source: 'gitlab', origin: host.host, run: () => fetchGitlab(ctx, host, config.doneWindowDays, mapStatus) });
    }
  }
  if (!only || only === 'jira') {
    for (const site of config.jira) {
      jobs.push({ source: 'jira', origin: site.name, run: () => fetchJira(ctx, site, config.doneWindowDays, mapStatus) });
    }
  }
  return jobs;
}

/** Nunca lança: a fonte que falha volta como resultado, e assim uma não derruba as outras. */
export async function runSourceJob(job: SourceJob): Promise<SourceOutcome> {
  const started = Date.now();
  try {
    const result = await job.run();
    return { ok: true, durationMs: Date.now() - started, ...result };
  } catch (err) {
    return { ok: false, source: job.source, origin: job.origin, durationMs: Date.now() - started, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function fetchAllSources(ctx: BoardCtx, config: BoardConfig, mapStatus: StatusMapper, only?: BoardSource): Promise<SourceOutcome[]> {
  return Promise.all(sourceJobs(ctx, config, mapStatus, only).map(runSourceJob));
}
