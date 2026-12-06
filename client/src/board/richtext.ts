// Fork (Board): o texto rico do modal do card (descrição, critérios, comentários): HTML ou Markdown da fonte virando
// uma árvore limpa (`SafeNode`, board/sanitize.ts) e, dela, elementos. O Markdown usa o tokenizador que o Habblaud já
// tem para o terminal (ui/markdown.ts: `tokenizeBlocks` e `tokenizeInline`, puros), com uma montagem própria: aqui os
// links são clicáveis (depois de conferidos), as tabelas são tabelas e as imagens viram links ("imagem"), porque as
// da fonte pedem login e a página não as carrega.
//
// `markdownToSafe` é puro (testado em richtext.test.ts). Trechos de HTML no meio do Markdown (o GitLab deixa) passam
// pelo mesmo limpador de HTML.
import { decodeEntities } from '../../../shared/entities';
import { tokenizeBlocks, tokenizeInline, type MdInline, type MdListItem } from '../ui/markdown';
import { link, renderSafe, safeUrl, sanitizeHtml, type SafeNode, type SanitizeOptions } from './sanitize';

export interface RichOptions extends SanitizeOptions {
  /** Quem limpa os trechos de HTML dentro do Markdown (padrão: `sanitizeHtml`; os testes passam um de mentira). */
  html?(html: string, opts: SanitizeOptions): SafeNode[];
}

const el = (tag: string, children: SafeNode[], attrs?: Record<string, string>): SafeNode => (attrs ? { tag, attrs, children } : { tag, children });
const text = (value: string): SafeNode => ({ text: value });

/** Parece ter uma tag HTML ("<br>", "</details>", "<img src=...>"); "a < b" e "<3" não contam. */
const HTML_TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9]*(?:\s[^<>]*)?\/?>/;
/** Endereços soltos no texto e os autolinks "<https://...>". */
const URL_RE = /<(https?:\/\/[^\s<>]+)>|https?:\/\/[^\s<>()[\]"'`]+/g;
/** Pontuação que fecha a frase e não faz parte do endereço. */
const TRAILING_RE = /[.,;:!?…]+$/;

/** Texto corrido: as entidades ("&quot;") viram o caractere, as quebras de linha viram <br> e os endereços viram links. */
function plainRun(source: string): SafeNode[] {
  const value = decodeEntities(source);
  const out: SafeNode[] = [];
  const pushText = (chunk: string) => {
    const lines = chunk.split('\n');
    lines.forEach((line, i) => {
      if (i > 0) out.push(el('br', []));
      if (line) out.push(text(line));
    });
  };
  let last = 0;
  for (const m of value.matchAll(URL_RE)) {
    const at = m.index ?? 0;
    let raw = m[1] ?? m[0];
    let end = at + m[0].length;
    if (!m[1]) {
      const trail = TRAILING_RE.exec(raw)?.[0] ?? '';
      raw = raw.slice(0, raw.length - trail.length);
      end -= trail.length;
    }
    const href = safeUrl(raw);
    if (!href) continue;
    pushText(value.slice(last, at));
    out.push(link(href, [text(raw)]));
    last = end;
  }
  pushText(value.slice(last));
  return out;
}

/** Um trecho de texto: com tag HTML, passa pelo limpador de HTML; senão é texto corrido. */
function textRun(value: string, opts: RichOptions): SafeNode[] {
  if (!HTML_TAG_RE.test(value)) return plainRun(value);
  // Sem DOMParser o limpador devolve o texto cru: segue como texto, nunca como tag.
  return (opts.html ?? sanitizeHtml)(value, { base: opts.base, imageLabel: opts.imageLabel });
}

/** O rótulo de um link: com negrito, itálico e código, mas sem link dentro de link. */
function labelNodes(tokens: readonly MdInline[]): SafeNode[] {
  return tokens.map((t): SafeNode => {
    if (t.type === 'text') return text(decodeEntities(t.text));
    if (t.type === 'code') return el('code', [text(t.text)]);
    if (t.type === 'link') return text(decodeEntities(t.text || t.href));
    return el(t.type, labelNodes(t.children));
  });
}

function inlineNodes(tokens: readonly MdInline[], opts: RichOptions): SafeNode[] {
  const out: SafeNode[] = [];
  let pendingText = '';
  const flush = () => {
    if (pendingText) out.push(...textRun(pendingText, opts));
    pendingText = '';
  };
  for (const t of tokens) {
    switch (t.type) {
      case 'text':
        pendingText += t.text;
        break;
      case 'code':
        flush();
        out.push(el('code', [text(t.text)]));
        break;
      case 'strong':
      case 'em':
        flush();
        out.push(el(t.type, inlineNodes(t.children, opts)));
        break;
      case 'link': {
        // "![alt](endereço)": uma imagem. Nunca é carregada: vira um link.
        const isImage = pendingText.endsWith('!');
        if (isImage) pendingText = pendingText.slice(0, -1);
        flush();
        const href = safeUrl(decodeEntities(t.href), opts.base);
        const imageLabel = opts.imageLabel ?? 'imagem';
        const label = isImage ? (t.text.trim() ? `${imageLabel}: ${t.text.trim()}` : imageLabel) : t.text || t.href;
        if (isImage && !(href && /^https?:/.test(href))) out.push(text(`[${decodeEntities(label)}]`));
        else if (href) out.push(link(href, isImage ? [text(decodeEntities(label))] : labelNodes(tokenizeInline(label))));
        else out.push(text(decodeEntities(label)));
        break;
      }
    }
  }
  flush();
  return out;
}

// O tokenizador não lê link com rótulo vazio: a imagem sem texto ("![](endereço)") ganha um espaço, tirado depois.
const inline = (src: string, opts: RichOptions): SafeNode[] => inlineNodes(tokenizeInline(src.replace(/!\[\]\(/g, '![ ](')), opts);

/** "[ ] fazer" e "[x] feito": a caixinha das listas de tarefas. */
function taskMark(value: string): { mark: string; rest: string } | null {
  const m = /^\[([ xX])\]\s+/.exec(value);
  return m ? { mark: m[1] === ' ' ? '☐ ' : '☑ ', rest: value.slice(m[0].length) } : null;
}

/** Os itens (com o nível de cada um) como listas aninhadas. */
function listNodes(items: readonly MdListItem[], from: number, depth: number, opts: RichOptions): { node: SafeNode; next: number } {
  const ordered = items[from].ordered;
  const lis: SafeNode[] = [];
  let i = from;
  while (i < items.length && items[i].depth >= depth) {
    const item = items[i];
    if (item.depth > depth) {
      // Um nível a mais sem item pai (ou depois do último): entra no último item.
      const nested = listNodes(items, i, item.depth, opts);
      const last = lis[lis.length - 1];
      if (last && 'tag' in last) last.children.push(nested.node);
      else lis.push(el('li', [nested.node]));
      i = nested.next;
      continue;
    }
    const task = taskMark(item.text);
    lis.push(el('li', [...(task ? [text(task.mark)] : []), ...inline(task ? task.rest : item.text, opts)]));
    i++;
  }
  const start = ordered ? /^(\d+)/.exec(items[from].marker)?.[1] : undefined;
  return { node: el(ordered ? 'ol' : 'ul', lis, start && start !== '1' && Number(start) <= 9999 ? { start: String(Number(start)) } : undefined), next: i };
}

const TABLE_SEP_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** As células de uma linha de tabela ("| a | b |"); "\|" é uma barra dentro da célula. */
export function tableCells(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < row.length; i++) {
    if (row[i] === '\\' && row[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (row[i] === '|') {
      cells.push(cell.trim());
      cell = '';
    } else cell += row[i];
  }
  cells.push(cell.trim());
  return cells;
}

function tableNode(raw: string, opts: RichOptions): SafeNode {
  const lines = raw.split('\n').filter((l) => l.trim());
  const hasHead = lines.length > 1 && TABLE_SEP_RE.test(lines[1]) && lines[1].includes('-');
  const row = (line: string, cell: 'th' | 'td'): SafeNode => el('tr', tableCells(line).map((c) => el(cell, inline(c, opts))));
  const body = (hasHead ? lines.slice(2) : lines).map((l) => row(l, 'td'));
  return el('table', [...(hasHead ? [el('thead', [row(lines[0], 'th')])] : []), ...(body.length ? [el('tbody', body)] : [])]);
}

const MAX_QUOTE_DEPTH = 6;

/** Markdown da fonte como árvore limpa. Puro (fora o limpador de HTML dos trechos com tags). */
export function markdownToSafe(src: string, opts: RichOptions = {}, quoteDepth = 0): SafeNode[] {
  const out: SafeNode[] = [];
  for (const block of tokenizeBlocks(src.replace(/\r\n?/g, '\n'))) {
    switch (block.type) {
      case 'paragraph':
        out.push(el('p', inline(block.text, opts)));
        break;
      case 'heading':
        // Os títulos do texto ficam abaixo dos títulos das seções do modal (h3): h1 -> h4, h2 -> h5, o resto h6.
        out.push(el(`h${Math.min(6, block.level + 3)}`, inline(block.text, opts)));
        break;
      case 'code':
        out.push(el('pre', [el('code', [text(block.text)])]));
        break;
      case 'list':
        if (block.items.length) out.push(listNodes(block.items, 0, block.items[0].depth, opts).node);
        break;
      case 'quote':
        out.push(el('blockquote', quoteDepth < MAX_QUOTE_DEPTH ? markdownToSafe(block.text, opts, quoteDepth + 1) : [text(block.text)]));
        break;
      case 'table':
        out.push(tableNode(block.text, opts));
        break;
      case 'rule':
        out.push(el('hr', []));
        break;
    }
  }
  return out;
}

/** O texto (HTML ou Markdown) como árvore limpa. */
export function richToSafe(format: 'html' | 'markdown', content: string, opts: RichOptions = {}): SafeNode[] {
  return format === 'html' ? (opts.html ?? sanitizeHtml)(content, opts) : markdownToSafe(content, opts);
}

/** O texto rico já montado, dentro de um <div class="bd-rich"> (o estilo está em modal.css). */
export function renderRich(format: 'html' | 'markdown', content: string, opts: RichOptions = {}): HTMLElement {
  const box = document.createElement('div');
  box.className = 'bd-rich';
  box.append(renderSafe(richToSafe(format, content, opts)));
  return box;
}
