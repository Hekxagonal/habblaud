// Fork (Board): uma conferida do sync automático, que o agendador faz a cada poucos segundos (scheduler.ts). Quais
// fontes venceram quem diz é o serviço de sync (`due()`).
//
// Nunca começa um sync ao lado de outro: enquanto o serviço está ocupado (um sync manual, a Iris, uma rodada
// automática anterior) ela espera. Quando esse sync termina, as rodadas dele já estão gravadas: as fontes que ele
// cobriu não estão mais vencidas (a próxima = o fim + o intervalo) e só as outras ainda rodam.
import type { BoardSync, SyncRunResult } from './sync-service';

export function autosyncCheck(sync: Pick<BoardSync, 'busy' | 'due' | 'request'>): Promise<SyncRunResult> | null {
  if (sync.busy()) return null;
  const sources = sync.due();
  return sources.length ? sync.request(sources) : null;
}
