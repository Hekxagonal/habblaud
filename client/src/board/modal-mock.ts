// Fork (Board): o que o modal do card lê no servidor de mentira (?mock=1): as seções da descrição (em Markdown e em
// HTML, com o tipo de coisa que as fontes mandam, inclusive o que o limpador tem que tirar), a caixa de anotações e os
// comentários e vínculos "lidos da fonte". Tudo fictício (organização "acme", Ana Souza, Bruno Lima,
// gitlab.example.com). O `MockApi` (board/mock.ts) só repassa para cá.
import type { BoardCard, DetailSection, ItemDetails, ItemSourceResponse, NoteEntry, SourceComment, SourceLink } from '../../../shared/board';

const HOUR = 3_600_000;
const GITLAB_HOST = 'gitlab.example.com';

/** A nota já consolidada pela Iris, no formato dela ("Pendências:" e "Notas:"). */
export const MOCK_IRIS_NOTE = 'Pendências:\n- Conferir o arredondamento com cupom de 100%\n- Rodar os testes de pagamento no celular\nNotas:\n- O erro só aparece com cupom e frete grátis juntos.\n- Decidido: arredondar só no total, nunca por item.';

function sections(card: BoardCard): DetailSection[] {
  if (card.source === 'local') return [];
  if (card.source === 'gitlab') {
    return [
      {
        title: 'Descrição',
        format: 'markdown',
        content: [
          `## Contexto`,
          `A listagem de **${card.title.toLowerCase()}** está lenta com muitos registros. Detalhes em https://${GITLAB_HOST}/acme/loja/api/-/wikis/desempenho.`,
          '',
          '### O que fazer',
          '- [x] Medir o tempo de hoje',
          '- [ ] Paginar no banco',
          '  - usar o índice por data',
          '- [ ] Atualizar a [documentação da rota](../wikis/rotas)',
          '',
          '| Página | Antes | Depois |',
          '| --- | --- | --- |',
          '| 1 | 2,4 s | 0,3 s |',
          '| 20 | 9,8 s | 0,3 s |',
          '',
          '```sql',
          'SELECT id, total FROM pedidos ORDER BY criado_em DESC LIMIT 50 OFFSET 0;',
          '```',
          '',
          '> Combinado com o Bruno: sem mudar o formato da resposta.',
          '',
          `![gráfico do tempo de resposta](https://${GITLAB_HOST}/acme/loja/api/uploads/tempo.png)`,
        ].join('\n'),
      },
    ];
  }
  const html = [
    `<div>Ao fechar um pedido com <b>frete grátis</b> e cupom, o total aparece com <i>um centavo</i> a mais.</div>`,
    `<div><br></div>`,
    `<ul><li>Acontece na loja e no aplicativo</li><li>Só com cupom de porcentagem<ul><li>10% e 15% já confirmados</li></ul></li></ul>`,
    `<div style="position:fixed;inset:0;background:red" onclick="alert('não pode rodar')">Veja o <a href="https://dev.azure.com/acme/Loja/_wiki/wikis/Loja.wiki/12" onclick="alert(1)">guia de arredondamento</a> e a <a href="javascript:alert('não pode rodar')">planilha</a>.</div>`,
    `<img src="https://dev.azure.com/acme/_apis/wit/attachments/0000-demo?fileName=total.png" alt="tela do total" onerror="alert('não pode rodar')">`,
    `<script>document.title = 'não pode rodar'</script>`,
    `<table><thead><tr><th>Caso</th><th>Esperado</th><th>Veio</th></tr></thead><tbody><tr><td>Cupom 10%</td><td>R$ 89,91</td><td>R$ 89,92</td></tr><tr><td>Cupom 15%</td><td>R$ 84,92</td><td>R$ 84,93</td></tr></tbody></table>`,
  ].join('');
  const out: DetailSection[] = [{ title: 'Descrição', format: 'html', content: html }];
  if (card.type === 'Bug') out.push({ title: 'Passos para reproduzir', format: 'markdown', content: '1. Abrir a loja\n2. Pôr um produto de R$ 99,90 no carrinho\n3. Aplicar o cupom `DEZ`\n4. Conferir o total' });
  else out.push({ title: 'Critérios de aceite', format: 'html', content: '<ol><li>O total bate com a soma dos itens</li><li>O cupom aparece no resumo</li><li>Funciona no celular <strike>e no relógio</strike></li></ol>' });
  return out;
}

function inbox(card: BoardCard, now: number): NoteEntry[] {
  const at = (h: number) => new Date(now - h * HOUR).toISOString();
  const all: NoteEntry[] = [
    { id: 'nota-1', at: at(1), source: 'agent', author: 'agente Bruno (Loja)', taskId: 'tarefa-demo', text: 'Corrigi o arredondamento em `total.ts`. Falta testar no Safari e conferir o cupom de 100%.' },
    { id: 'nota-2', at: at(2), source: 'user', author: 'Ana Souza', text: 'Lembrar de avisar o suporte quando subir.' },
    { id: 'nota-3', at: at(3), source: 'iris', author: 'Iris', text: 'Anotação de demonstração esperando a análise.\nSegunda linha, para mostrar que o texto mantém as quebras.' },
  ];
  return all.slice(0, Math.max(0, card.inboxCount));
}

/** GET /items/:id de mentira. */
export function mockItemDetails(card: BoardCard, now: number): ItemDetails {
  const at = (h: number) => new Date(now - h * HOUR).toISOString();
  return {
    card,
    sections: sections(card),
    createdAt: at(400),
    firstSeenAt: at(390),
    syncedAt: at(0.5),
    // Um card que a fonte parou de devolver, para o aviso aparecer.
    missingSince: card.ref === 'BUG#4077' ? at(30) : null,
    inbox: inbox(card, now),
  };
}

/** GET /items/:id/source de mentira. `reads` conta as leituras ("reler da fonte" traz um comentário a mais). */
export function mockItemSource(card: BoardCard, now: number, refresh: boolean, reads: number): ItemSourceResponse {
  if (card.source === 'local') return { available: false, reason: 'Card local: não há nada para ler na fonte.' };
  const at = (h: number) => new Date(now - h * HOUR).toISOString();
  const comments: SourceComment[] =
    card.source === 'azure'
      ? [
          { author: 'Bruno Lima', at: at(26), format: 'html', content: '<div>Consegui reproduzir em <b>homologação</b>.</div><div>O log está <a href="https://dev.azure.com/acme/Loja/_build/results?buildId=77">neste build</a>.</div><div onmouseover="alert(1)">Print: <img src="https://dev.azure.com/acme/_apis/wit/attachments/0000-demo-2?fileName=log.png" onerror="alert(1)"></div>' },
          { author: 'Ana Souza', at: at(5), format: 'markdown', content: 'Vou olhar hoje à tarde.\n\n- cupom de 10%\n- cupom de 15%' },
        ]
      : [
          { author: 'Bruno Lima', at: at(30), format: 'markdown', content: 'Faltou cobrir o caso **sem categoria**. Veja `src/catalogo.ts`.', context: 'src/catalogo.ts:42', status: 'resolved' },
          { author: 'Ana Souza', at: at(4), format: 'markdown', content: 'Feito em https://gitlab.example.com/acme/loja/api/-/merge_requests/88.' },
        ];
  if (refresh && reads > 1) comments.push({ author: 'Bruno Lima', at: at(0.02), format: 'markdown', content: 'Comentário novo, lido agora da fonte.' });
  const links: SourceLink[] = [
    { group: 'code', label: 'Merge request', ref: 'api!88', title: 'Cache do catálogo por categoria', state: 'opened', url: `https://${GITLAB_HOST}/acme/loja/api/-/merge_requests/88`, itemId: null },
    { group: 'item', label: 'Relacionado', ref: 'BUG#4160', title: 'Busca não acha produto com acento', state: 'Active', url: 'https://dev.azure.com/acme/Loja/_workitems/edit/4160', itemId: 'ado:4160' },
    { group: 'web', label: 'Link', ref: null, title: 'Guia de arredondamento', state: null, url: 'https://example.com/guia-de-arredondamento', itemId: null },
    { group: 'file', label: 'Anexo', ref: null, title: 'pedido-com-erro.pdf', state: null, url: 'https://dev.azure.com/acme/_apis/wit/attachments/0000-demo-pdf', itemId: null },
    // Um vínculo com o próprio pai: a tela não repete (o pai já aparece nos dados do card).
    ...(card.parent ? [{ group: 'item' as const, label: 'Pai', ref: card.parent.ref, title: card.parent.title, state: 'Active', url: null, itemId: card.parent.id }] : []),
  ];
  // O GitLab falhou no sync de demonstração: a cópia guardada aparece com o aviso.
  const stale = card.source === 'gitlab' && !refresh;
  return { available: true, comments, links, fetchedAt: at(refresh ? 0 : 2), cached: !refresh, ...(stale ? { error: `glab: a sessão em ${GITLAB_HOST} venceu (401).` } : {}) };
}
