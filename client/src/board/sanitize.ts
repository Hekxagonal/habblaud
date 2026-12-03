// Fork (Board): limpa o HTML que vem das fontes (descrição e comentários do Azure DevOps e do GitLab) antes de ele
// aparecer no modal do card. Nada do que a fonte manda passa por innerHTML: o texto é lido pelo DOMParser (um
// documento à parte, que não roda script nem busca imagem), e daí sai uma árvore NOVA só com as tags e os atributos
// da lista abaixo. O que não está na lista some (script, style, iframe, formulários, svg...) ou perde a casca e
// deixa só o texto (tags desconhecidas). Nunca "tiramos o que é ruim" de uma árvore viva: montamos de novo o que é
// bom.
//
// A parte que decide (`sanitizeTree`, `safeUrl`) é pura e não usa o DOM: recebe qualquer coisa com o formato de um
// nó (nodeType, nodeName, childNodes, getAttribute) e devolve `SafeNode`s. É ela que os testes cobrem
// (sanitize.test.ts). `renderSafe` monta os elementos com createElement/setAttribute e confere a lista outra vez.

/** Um nó já limpo: texto, ou um elemento da lista com os atributos permitidos. */
export type SafeNode = { text: string } | { tag: string; attrs?: Record<string, string>; children: SafeNode[] };

/** O que o limpador lê de um nó (um Node do navegador serve; os testes passam objetos simples). */
export interface SourceNode {
  readonly nodeType: number;
  readonly nodeName: string;
  readonly nodeValue?: string | null;
  readonly namespaceURI?: string | null;
  readonly childNodes: ArrayLike<SourceNode>;
  getAttribute?(name: string): string | null;
}

export interface SanitizeOptions {
  /** Endereço para completar links relativos (ex.: a página do projeto no GitLab). Sem ele, link relativo vira texto. */
  base?: string;
  /** O texto do link que fica no lugar de uma imagem (já traduzido). */
  imageLabel?: string;
}

const ELEMENT = 1;
const TEXT = 3;
const HTML_NS = 'http://www.w3.org/1999/xhtml';

/** As tags que podem aparecer. `a` só com href seguro; `img` nunca (vira link). */
export const ALLOWED_TAGS: ReadonlySet<string> = new Set([
  'p',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'code',
  'pre',
  'blockquote',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'a',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'hr',
  'span',
  'div',
]);

/** Tags que viram outra da lista. */
const RENAMED: Readonly<Record<string, string>> = { strike: 's', del: 's', ins: 'u', tt: 'code', kbd: 'code', samp: 'code' };

/** Somem com tudo o que têm dentro. */
const DROPPED: ReadonlySet<string> = new Set([
  'script',
  'style',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'noscript',
  'noembed',
  'noframes',
  'template',
  'svg',
  'math',
  'head',
  'title',
  'meta',
  'link',
  'base',
  'input',
  'button',
  'select',
  'option',
  'optgroup',
  'textarea',
  'audio',
  'video',
  'source',
  'track',
  'canvas',
  'map',
  'area',
  'dialog',
  'xmp',
  'plaintext',
  'listing',
  'colgroup',
  'col',
]);

const VOID_TAGS: ReadonlySet<string> = new Set(['br', 'hr']);

/** Atributos permitidos por tag (fora o href do link, que tem regra própria). Todos são números pequenos. */
const NUMERIC_ATTRS: Readonly<Record<string, readonly string[]>> = { td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'], ol: ['start'] };

/** Os atributos que `renderSafe` aceita escrever, por tag. */
const RENDER_ATTRS: Readonly<Record<string, readonly string[]>> = { a: ['href', 'target', 'rel'], ...NUMERIC_ATTRS };

/** Limites contra conteúdo feito para travar a página. */
export const MAX_DEPTH = 40;
export const MAX_NODES = 6000;

const SAFE_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:']);

/**
 * O endereço, se for http, https ou mailto; senão null. Quem lê o endereço é o mesmo `URL` do navegador (que ignora
 * espaços e quebras de linha dentro do esquema: "java\nscript:" é "javascript:"), e o que sai é o endereço já
 * normalizado por ele: o que foi conferido é exatamente o que vai para o href. Os relativos usam `base`, quando há.
 */
export function safeUrl(raw: string | null | undefined, base?: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = base && /^https?:\/\//i.test(base) ? new URL(trimmed, base) : new URL(trimmed);
  } catch {
    return null;
  }
  if (!SAFE_PROTOCOLS.has(url.protocol)) return null;
  // "http:" sem servidor, ou com usuário e senha embutidos (enganam quem lê o endereço): fora.
  if (url.protocol !== 'mailto:' && (!url.hostname || url.username || url.password)) return null;
  return url.href;
}

const nameOf = (node: SourceNode): string => String(node.nodeName ?? '').toLowerCase();

function smallInt(raw: string | null | undefined, max: number): string | null {
  if (typeof raw !== 'string' || !/^\s*\d{1,4}\s*$/.test(raw)) return null;
  const n = Number(raw.trim());
  return n >= 1 && n <= max ? String(n) : null;
}

/** O texto de um nó e dos filhos (para o que passa do limite de profundidade). */
function plainText(node: SourceNode, budget: { left: number }): string {
  if (budget.left-- <= 0) return '';
  if (node.nodeType === TEXT) return node.nodeValue ?? '';
  if (node.nodeType !== ELEMENT || DROPPED.has(nameOf(node))) return '';
  let out = '';
  for (const kid of Array.from(node.childNodes ?? [])) out += plainText(kid, budget);
  return out;
}

/**
 * Lê uma árvore de nós e devolve a versão limpa. Puro: não cria elementos e não toca na árvore que recebeu.
 * `root` é o contêiner (o <body> do documento lido): só os filhos dele entram no resultado.
 */
export function sanitizeTree(root: SourceNode, opts: SanitizeOptions = {}): SafeNode[] {
  const budget = { left: MAX_NODES };
  const imageLabel = opts.imageLabel ?? 'imagem';

  const walkKids = (node: SourceNode, depth: number): SafeNode[] => {
    const out: SafeNode[] = [];
    for (const kid of Array.from(node.childNodes ?? [])) out.push(...walk(kid, depth));
    return out;
  };

  const walk = (node: SourceNode, depth: number): SafeNode[] => {
    if (budget.left-- <= 0) return [];
    if (node.nodeType === TEXT) {
      const text = node.nodeValue ?? '';
      return text ? [{ text }] : [];
    }
    // Comentários, instruções de processamento, doctype...: nada.
    if (node.nodeType !== ELEMENT) return [];
    const raw = nameOf(node);
    // Elemento de outro vocabulário (SVG, MathML) ou com nome estranho: some inteiro.
    if (node.namespaceURI != null && node.namespaceURI !== HTML_NS) return [];
    if (!/^[a-z][a-z0-9]*$/.test(raw) || DROPPED.has(raw)) return [];
    if (depth >= MAX_DEPTH) {
      const text = plainText(node, budget);
      return text ? [{ text }] : [];
    }
    const attr = (name: string): string | null => (typeof node.getAttribute === 'function' ? node.getAttribute(name) : null);

    if (raw === 'img') {
      // Imagem nunca é carregada daqui (as da fonte pedem login): vira um link para abrir em outra aba.
      const alt = (attr('alt') ?? '').trim().slice(0, 120);
      const label = alt ? `${imageLabel}: ${alt}` : imageLabel;
      const href = safeUrl(attr('src'), opts.base);
      // Só http(s): "mailto:" não é imagem.
      if (href && /^https?:/.test(href)) return [link(href, [{ text: label }])];
      return [{ text: `[${label}]` }];
    }

    const tag = RENAMED[raw] ?? raw;
    if (!ALLOWED_TAGS.has(tag)) return walkKids(node, depth + 1); // tag desconhecida: fica só o conteúdo
    if (VOID_TAGS.has(tag)) return [{ tag, children: [] }];

    const children = walkKids(node, depth + 1);
    if (tag === 'a') {
      const href = safeUrl(attr('href'), opts.base);
      // Link sem endereço seguro: fica o texto, sem ser clicável.
      return href ? [link(href, children)] : children.length ? [{ tag: 'span', children }] : [];
    }
    const attrs: Record<string, string> = {};
    for (const name of NUMERIC_ATTRS[tag] ?? []) {
      const value = smallInt(attr(name), name === 'start' ? 9999 : 50);
      if (value) attrs[name] = value;
    }
    return [Object.keys(attrs).length ? { tag, attrs, children } : { tag, children }];
  };

  return walkKids(root, 0);
}

/** Um link seguro: abre em outra aba e não entrega a página de origem. */
export function link(href: string, children: SafeNode[]): SafeNode {
  return { tag: 'a', attrs: { href, target: '_blank', rel: 'noopener noreferrer' }, children };
}

/**
 * Limpa um texto em HTML. Usa o DOMParser do navegador (o documento que ele devolve é inerte: não roda script, não
 * dispara eventos nem busca imagens). Sem DOMParser (testes em Node), devolve o texto cru como texto.
 */
export function sanitizeHtml(html: string, opts: SanitizeOptions = {}): SafeNode[] {
  if (!html) return [];
  if (typeof DOMParser === 'undefined') return [{ text: html }];
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return sanitizeTree(doc.body as unknown as SourceNode, opts);
}

/**
 * Monta os elementos de uma árvore limpa. Confere a lista de novo (tag, atributo e endereço), para que um `SafeNode`
 * montado à mão por engano também não escape.
 */
export function renderSafe(nodes: readonly SafeNode[], doc: Document = document): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const add = (parent: Node, list: readonly SafeNode[], depth: number): void => {
    for (const node of list) {
      if ('text' in node) {
        parent.appendChild(doc.createTextNode(node.text));
        continue;
      }
      if (!ALLOWED_TAGS.has(node.tag) || depth > MAX_DEPTH + 8) {
        add(parent, node.children, depth + 1);
        continue;
      }
      const el = doc.createElement(node.tag);
      const allowed = RENDER_ATTRS[node.tag] ?? [];
      if (node.tag === 'a') {
        const href = safeUrl(node.attrs?.href);
        if (!href) {
          add(parent, node.children, depth + 1);
          continue;
        }
        el.setAttribute('href', href);
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer');
      } else {
        for (const name of allowed) {
          const value = smallInt(node.attrs?.[name], 9999);
          if (value) el.setAttribute(name, value);
        }
      }
      add(el, node.children, depth + 1);
      parent.appendChild(el);
    }
  };
  add(frag, nodes, 0);
  return frag;
}

/** O texto de uma árvore limpa (para os testes e para resumos). */
export function safeText(nodes: readonly SafeNode[]): string {
  return nodes.map((n) => ('text' in n ? n.text : safeText(n.children))).join('');
}
