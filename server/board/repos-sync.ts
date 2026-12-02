// Fork (Board): os dados das pastas locais, atualizados depois de cada sync de cards: varre `reposRoot` de novo e, se
// o Azure sincronizou, relê a lista de repositórios do Azure e os links de git dos work items.
import type { BoardCtx } from './ctx';
import { scanRepos } from './repos';
import { refreshAzureLinks, refreshAzureRepos } from './sources/azure-links';

export interface RepoRefreshSummary {
  /** null sem `reposRoot` (não há varredura) ou se a varredura falhou. */
  scanned: number | null;
  azureRepos: number | null;
  azureLinksChecked: number | null;
  errors: string[];
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export async function refreshRepoData(ctx: BoardCtx, azureSynced: boolean): Promise<RepoRefreshSummary> {
  const summary: RepoRefreshSummary = { scanned: null, azureRepos: null, azureLinksChecked: null, errors: [] };
  const hasRoot = !!ctx.config().reposRoot;

  try {
    // Sem `reposRoot`, só esvazia a tabela.
    const scan = await scanRepos(ctx);
    if (hasRoot) summary.scanned = scan.count;
  } catch (err) {
    summary.errors.push(`scan de pastas: ${message(err)}`);
  }

  const azure = ctx.config().azure;
  if (azure && azureSynced) {
    const projects = ctx.db.all<{ project: string }>("SELECT DISTINCT project FROM items WHERE source = 'azure' AND missing_since IS NULL").map((r) => r.project);
    // A lista de repositórios também dá nome aos links de código nos detalhes do card: é lida mesmo sem `reposRoot`.
    try {
      summary.azureRepos = await refreshAzureRepos(ctx, azure, projects);
    } catch (err) {
      summary.errors.push(`repos do Azure: ${message(err)}`);
    }
    // Os links de git de cada card só servem para achar a pasta dele (uma chamada ao az por card que mudou).
    if (hasRoot) {
      try {
        const links = await refreshAzureLinks(ctx, azure);
        summary.azureLinksChecked = links.checked;
        if (links.failed) summary.errors.push(`links do Azure: ${links.failed} cards falharam (tenta de novo no próximo sync)`);
      } catch (err) {
        summary.errors.push(`links do Azure: ${message(err)}`);
      }
    }
  }
  return summary;
}
