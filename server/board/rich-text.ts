// Fork (Board): os campos de texto longo do Azure DevOps vêm em HTML (editor clássico) ou em Markdown (editor novo), e
// o `multilineFieldsFormat` costuma vir vazio. Os de Markdown ainda podem trazer HTML solto (`<br>` em célula de tabela,
// `<a>`), então só as tags de bloco, que o editor de HTML sempre gera, querem dizer "HTML".
const BLOCK_TAG = /<(p|div|ul|ol|li|table|tbody|tr|td|th|h[1-6]|blockquote|pre)\b[^>]*>/i;

export const looksLikeHtml = (content: string): boolean => BLOCK_TAG.test(content);
