// Fork (Board): pequenas regras de texto da aba de merge requests (puro, testado em mrs-text.test.ts). A descrição e
// os comentários de um MR vêm da fonte e não são confiáveis: quem os desenha é o texto rico do quadro
// (board/richtext.ts + board/sanitize.ts, os mesmos do modal do card), nunca innerHTML. Aqui ficam só a conferência
// dos endereços que a aba põe em links e botões e a leitura do estado de uma thread de revisão.
import { safeUrl } from './sanitize';

/**
 * O endereço, se for http ou https e válido; senão null. É por aqui que passa todo endereço que vira link ou botão na
 * aba (o do MR, os dos cards ligados, os das ações e dos campos de plugin): `javascript:`, `data:`, `mailto:` e
 * caminhos relativos não passam.
 */
export function safeHttpUrl(url: string | null | undefined): string | null {
  const href = safeUrl(url);
  return href && /^https?:/i.test(href) ? href : null;
}

/**
 * A thread do comentário ainda está em aberto. As palavras vêm do servidor (server/board/mrs/comments.ts): "aberto"
 * no GitLab; "ativo" e "pendente" no Azure. "resolvido", "fechado", "não será corrigido" e "por design" não contam.
 */
export function isOpenThread(status: string | null | undefined): boolean {
  return /^(aberto|ativo|pendente|open|active|pending)$/i.test((status ?? '').trim());
}
