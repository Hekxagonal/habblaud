// Fork (Iris): o botão "Analisar card com a Iris" dos detalhes do card (board/modal.ts). Manda à sessão de trabalho
// dela o mesmo pedido que se faria no chat; ela investiga o repositório do card e responde no chat.
import { tr } from '../../../shared/i18n';
import type { BoardCard } from '../../../shared/board';
import { sendErrorText } from './model';

/**
 * O pedido, sempre em português (a língua dela). Só a referência e o id: o título vem da fonte, escrito por outras
 * pessoas, e não deve chegar à Iris como se fosse texto do usuário.
 */
export function analyzeCardText(card: Pick<BoardCard, 'id' | 'ref'>): string {
  return `Investigue o card ${card.ref} (id ${card.id}) no repositório dele e faça uma análise: o que o card pede, o que já existe no código, o que está pendente e o que você recomenda.`;
}

/** Manda o pedido à Iris; lança com o motivo quando ele não chega. */
export async function askCardAnalysis(card: Pick<BoardCard, 'id' | 'ref'>): Promise<void> {
  let res: Response;
  try {
    res = await fetch('/api/iris/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: analyzeCardText(card), mode: 'work' }) });
  } catch {
    throw new Error(tr('Sem conexão com o Habblaud.'));
  }
  const body: unknown = await res.json().catch(() => null);
  if (res.status === 202) return;
  if (res.status === 502) throw new Error(tr('A mensagem não chegou à Iris: {0}', [(body as { error?: string } | null)?.error ?? tr('falha na entrega')]));
  throw new Error(sendErrorText(res.status, body));
}
