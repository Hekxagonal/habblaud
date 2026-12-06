// Fork (Board): os campos de texto longo do Azure DevOps vêm em HTML (editor clássico) ou em Markdown (editor novo), e
// o `multilineFieldsFormat` costuma vir vazio. Os de Markdown ainda podem trazer HTML solto (`<br>` em célula de tabela,
// `<a>`), então só as tags de bloco, que o editor de HTML sempre gera, querem dizer "HTML".
import { decodeEntities } from '../../shared/entities';

const BLOCK_TAG = /<(p|div|ul|ol|li|table|tbody|tr|td|th|h[1-6]|blockquote|pre)\b[^>]*>/i;

export const looksLikeHtml = (content: string): boolean => BLOCK_TAG.test(content);

/**
 * O Azure DevOps devolve o Markdown com o texto todo escapado ("&quot;", "&gt;"), até onde o Markdown não lê entidades:
 * dentro de código e no ">" que abre uma citação. Aqui só esses dois voltam ao que a pessoa escreveu; as do texto
 * corrido ficam para quem desenha o Markdown (um "&lt;input&gt;" escrito no texto não pode virar tag).
 */
export const azureMarkdown = (content: string): string =>
  content
    .replace(/(`{3,})[\s\S]*?\1|(`+)[^\n]*?\2/g, (code) => decodeEntities(code))
    .replace(/^[ \t]*(?:&gt;[ \t]*)+/gm, (marks) => marks.replace(/&gt;/g, '>'));
