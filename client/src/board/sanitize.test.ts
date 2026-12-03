// Fork (Board): o limpador de HTML do modal do card. Os testes rodam em Node, sem DOM: a árvore de entrada é feita
// de objetos simples com o formato de um nó (o que o DOMParser entrega no navegador).
import { describe, expect, it } from 'vitest';
import { ALLOWED_TAGS, link, MAX_DEPTH, MAX_NODES, safeText, safeUrl, sanitizeHtml, sanitizeTree, type SafeNode, type SourceNode } from './sanitize';

const HTML_NS = 'http://www.w3.org/1999/xhtml';

const txt = (text: string): SourceNode => ({ nodeType: 3, nodeName: '#text', nodeValue: text, childNodes: [] });
const comment = (text: string): SourceNode => ({ nodeType: 8, nodeName: '#comment', nodeValue: text, childNodes: [] });
function el(name: string, attrs: Record<string, string> = {}, ...kids: (SourceNode | string)[]): SourceNode {
  return {
    nodeType: 1,
    // Como no navegador: nome em maiúsculas para os elementos HTML.
    nodeName: name.toUpperCase(),
    namespaceURI: HTML_NS,
    childNodes: kids.map((k) => (typeof k === 'string' ? txt(k) : k)),
    getAttribute: (n) => (Object.prototype.hasOwnProperty.call(attrs, n) ? attrs[n] : null),
  };
}
const body = (...kids: (SourceNode | string)[]): SourceNode => el('body', {}, ...kids);
const clean = (...kids: (SourceNode | string)[]): SafeNode[] => sanitizeTree(body(...kids));

/** Todas as tags e atributos que sobraram, para conferir que nada fora da lista passou. */
function inventory(nodes: readonly SafeNode[], out = { tags: new Set<string>(), attrs: new Set<string>(), hrefs: [] as string[] }) {
  for (const n of nodes) {
    if ('text' in n) continue;
    out.tags.add(n.tag);
    for (const [k, v] of Object.entries(n.attrs ?? {})) {
      out.attrs.add(`${n.tag}.${k}`);
      if (k === 'href') out.hrefs.push(v);
    }
    inventory(n.children, out);
  }
  return out;
}

describe('safeUrl', () => {
  it('aceita http, https e mailto, e devolve o endereço normalizado', () => {
    expect(safeUrl('https://gitlab.example.com/acme/loja/-/issues/1')).toBe('https://gitlab.example.com/acme/loja/-/issues/1');
    expect(safeUrl('  HTTP://Example.com/a b ')).toBe('http://example.com/a%20b');
    expect(safeUrl('mailto:ana.souza@acme.example')).toBe('mailto:ana.souza@acme.example');
  });

  it('recusa javascript:, data:, vbscript:, file: e afins, com maiúsculas, espaços e quebras no meio', () => {
    for (const bad of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      '  javascript:alert(1)',
      'java\nscript:alert(1)',
      'java\tscript:alert(1)',
      '\u0001javascript:alert(1)',
      'javascript&colon;alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'blob:https://example.com/x',
      'ftp://example.com/x',
      'about:blank',
      '',
      '   ',
    ]) {
      expect(safeUrl(bad), bad).toBeNull();
    }
    expect(safeUrl(null)).toBeNull();
    expect(safeUrl(undefined)).toBeNull();
  });

  it('link relativo só com base http(s); usuário e senha no endereço não passam', () => {
    expect(safeUrl('/acme/loja/-/issues/2')).toBeNull();
    expect(safeUrl('uploads/a.png', 'https://gitlab.example.com/acme/loja/')).toBe('https://gitlab.example.com/acme/loja/uploads/a.png');
    expect(safeUrl('/x', 'javascript:alert(1)')).toBeNull();
    // A base não troca o esquema de um endereço absoluto perigoso.
    expect(safeUrl('javascript:alert(1)', 'https://gitlab.example.com/')).toBeNull();
    expect(safeUrl('https://ana:senha@example.com/')).toBeNull();
    expect(safeUrl('https://example.com@evil.example/')).toBeNull();
  });
});

describe('sanitizeTree', () => {
  it('mantém o texto e as tags da lista', () => {
    const out = clean(el('p', {}, 'Olá ', el('strong', {}, 'mundo'), el('br'), el('em', {}, 'fim')), el('ul', {}, el('li', {}, 'um'), el('li', {}, el('code', {}, 'dois'))));
    expect(out).toEqual([
      { tag: 'p', children: [{ text: 'Olá ' }, { tag: 'strong', children: [{ text: 'mundo' }] }, { tag: 'br', children: [] }, { tag: 'em', children: [{ text: 'fim' }] }] },
      { tag: 'ul', children: [{ tag: 'li', children: [{ text: 'um' }] }, { tag: 'li', children: [{ tag: 'code', children: [{ text: 'dois' }] }] }] },
    ]);
  });

  it('script, style, iframe, object, formulários, svg e math somem com o conteúdo', () => {
    const out = clean(
      'antes ',
      el('script', {}, 'alert(1)'),
      el('style', {}, 'body{display:none}'),
      el('iframe', { src: 'https://evil.example/' }, 'x'),
      el('object', { data: 'https://evil.example/x.swf' }, el('embed', { src: 'x' })),
      el('noscript', {}, el('img', { src: 'https://evil.example/pixel.gif' })),
      el('template', {}, el('p', {}, 'escondido')),
      el('textarea', {}, '<script>'),
      el('input', { value: 'x' }),
      el('button', { onclick: 'alert(1)' }, 'clique'),
      el('select', {}, el('option', {}, 'a')),
      el('video', { src: 'https://evil.example/v.mp4' }, 'v'),
      el('link', { rel: 'stylesheet', href: 'https://evil.example/x.css' }),
      el('meta', { 'http-equiv': 'refresh', content: '0;url=https://evil.example/' }),
      el('base', { href: 'https://evil.example/' }),
      { ...el('svg', {}, el('script', {}, 'alert(1)'), 'desenho'), nodeName: 'svg', namespaceURI: 'http://www.w3.org/2000/svg' },
      { ...el('math', {}, 'x'), nodeName: 'math', namespaceURI: 'http://www.w3.org/1998/Math/MathML' },
      comment('<script>alert(1)</script>'),
      ' depois',
    );
    expect(out).toEqual([{ text: 'antes ' }, { text: ' depois' }]);
  });

  it('elemento de outro vocabulário some mesmo com nome de tag permitida', () => {
    // <svg><a href="javascript:...">: um "a" do SVG não é o "a" do HTML.
    const svgA = { ...el('a', { href: 'https://example.com/' }, 'x'), nodeName: 'a', namespaceURI: 'http://www.w3.org/2000/svg' };
    expect(clean(svgA, el('p', {}, 'ok'))).toEqual([{ tag: 'p', children: [{ text: 'ok' }] }]);
  });

  it('tira todos os atributos: eventos, style, class, id, data-*', () => {
    const out = clean(
      el('p', { onclick: 'alert(1)', onmouseover: 'alert(2)', style: 'position:fixed;inset:0', class: 'x', id: 'y', 'data-x': '1', title: 't', contenteditable: 'true' }, 'texto'),
      el('div', { style: 'background:url(javascript:alert(1))', onload: 'x()' }, el('span', { style: 'color:red', onfocus: 'x()', tabindex: '0' }, 'dentro')),
    );
    expect(out).toEqual([
      { tag: 'p', children: [{ text: 'texto' }] },
      { tag: 'div', children: [{ tag: 'span', children: [{ text: 'dentro' }] }] },
    ]);
    expect([...inventory(out).attrs]).toEqual([]);
  });

  it('link: só com endereço seguro, sempre em outra aba e sem os outros atributos', () => {
    const out = clean(
      el('a', { href: 'https://example.com/a', onclick: 'steal()', target: '_self', rel: 'opener', style: 'x', download: 'x' }, 'bom'),
      el('a', { href: 'javascript:alert(1)' }, 'ruim'),
      el('a', { href: ' JAVASCRIPT:alert(1)' }, el('b', {}, 'ruim 2')),
      el('a', { href: 'data:text/html;base64,PHNjcmlwdD4=' }, 'ruim 3'),
      el('a', { name: 'ancora' }, 'sem href'),
      el('a', { href: 'javascript:alert(1)' }),
      el('a', { href: 'mailto:bruno.lima@acme.example' }, 'e-mail'),
    );
    expect(out).toEqual([
      link('https://example.com/a', [{ text: 'bom' }]),
      { tag: 'span', children: [{ text: 'ruim' }] },
      { tag: 'span', children: [{ tag: 'b', children: [{ text: 'ruim 2' }] }] },
      { tag: 'span', children: [{ text: 'ruim 3' }] },
      { tag: 'span', children: [{ text: 'sem href' }] },
      link('mailto:bruno.lima@acme.example', [{ text: 'e-mail' }]),
    ]);
    expect((out[0] as { attrs: Record<string, string> }).attrs).toEqual({ href: 'https://example.com/a', target: '_blank', rel: 'noopener noreferrer' });
  });

  it('link relativo: com base vira absoluto; sem base perde o link', () => {
    const a = el('a', { href: '/acme/loja/-/issues/7' }, '#7');
    expect(sanitizeTree(body(a))).toEqual([{ tag: 'span', children: [{ text: '#7' }] }]);
    expect(sanitizeTree(body(a), { base: 'https://gitlab.example.com/acme/loja/' })).toEqual([link('https://gitlab.example.com/acme/loja/-/issues/7', [{ text: '#7' }])]);
  });

  it('imagem nunca é carregada: vira um link "imagem" (ou só texto, sem endereço seguro)', () => {
    const out = clean(
      el('img', { src: 'https://dev.azure.com/acme/_apis/wit/attachments/abc', alt: 'tela do erro', onerror: 'alert(1)', style: 'x' }),
      el('img', { src: 'https://gitlab.example.com/uploads/a.png' }),
      el('img', { src: 'data:image/png;base64,AAAA', alt: 'colada' }),
      el('img', { src: 'javascript:alert(1)' }),
      el('img', { src: 'mailto:ana.souza@acme.example' }),
      el('img', { onerror: 'alert(1)' }),
    );
    expect(out).toEqual([
      link('https://dev.azure.com/acme/_apis/wit/attachments/abc', [{ text: 'imagem: tela do erro' }]),
      link('https://gitlab.example.com/uploads/a.png', [{ text: 'imagem' }]),
      { text: '[imagem: colada]' },
      { text: '[imagem]' },
      { text: '[imagem]' },
      { text: '[imagem]' },
    ]);
    expect(inventory(out).tags.has('img')).toBe(false);
    expect(sanitizeTree(body(el('img', { src: 'https://example.com/a.png' })), { imageLabel: 'image' })).toEqual([link('https://example.com/a.png', [{ text: 'image' }])]);
  });

  it('tag desconhecida perde a casca e fica o conteúdo; as renomeadas viram a da lista', () => {
    const out = clean(
      el('font', { color: 'red', size: '7' }, 'vermelho'),
      el('marquee', { onstart: 'alert(1)' }, el('p', {}, 'anda')),
      el('details', {}, el('summary', {}, 'Resumo'), el('p', {}, 'corpo')),
      el('form', { action: 'https://evil.example/', method: 'post' }, 'campo: ', el('input', { name: 'senha' }), el('label', {}, 'rótulo')),
      el('del', {}, 'riscado'),
      el('strike', {}, 'riscado 2'),
      el('ins', {}, 'novo'),
      el('kbd', {}, 'Ctrl'),
    );
    expect(out).toEqual([
      { text: 'vermelho' },
      { tag: 'p', children: [{ text: 'anda' }] },
      { text: 'Resumo' },
      { tag: 'p', children: [{ text: 'corpo' }] },
      { text: 'campo: ' },
      { text: 'rótulo' },
      { tag: 's', children: [{ text: 'riscado' }] },
      { tag: 's', children: [{ text: 'riscado 2' }] },
      { tag: 'u', children: [{ text: 'novo' }] },
      { tag: 'code', children: [{ text: 'Ctrl' }] },
    ]);
  });

  it('nome de tag estranho some (não vira elemento)', () => {
    expect(clean(el('x-foo', {}, 'a'), el('o:p', {}, 'b'), el('h7', {}, 'c'), el('p', {}, 'd'))).toEqual([{ text: 'c' }, { tag: 'p', children: [{ text: 'd' }] }]);
  });

  it('tabela: as partes passam e colspan/rowspan/start só como número pequeno', () => {
    const out = clean(
      el(
        'table',
        { border: '1', style: 'width:9999px', onclick: 'x()' },
        el('colgroup', {}, el('col', { style: 'width:1px' })),
        el('thead', {}, el('tr', {}, el('th', { colspan: '2', scope: 'col' }, 'A'))),
        el('tbody', {}, el('tr', {}, el('td', { rowspan: '3', colspan: '9999' }, '1'), el('td', { colspan: 'javascript:1', rowspan: '0' }, '2'))),
      ),
      el('ol', { start: '5', type: 'a', onclick: 'x()' }, el('li', {}, 'cinco')),
      el('ol', { start: '-1' }, el('li', {}, 'um')),
    );
    expect(out).toEqual([
      {
        tag: 'table',
        children: [
          { tag: 'thead', children: [{ tag: 'tr', children: [{ tag: 'th', attrs: { colspan: '2' }, children: [{ text: 'A' }] }] }] },
          { tag: 'tbody', children: [{ tag: 'tr', children: [{ tag: 'td', attrs: { rowspan: '3' }, children: [{ text: '1' }] }, { tag: 'td', children: [{ text: '2' }] }] }] },
        ],
      },
      { tag: 'ol', attrs: { start: '5' }, children: [{ tag: 'li', children: [{ text: 'cinco' }] }] },
      { tag: 'ol', children: [{ tag: 'li', children: [{ text: 'um' }] }] },
    ]);
  });

  it('lixo aninhado: o que é bom sobra, o resto some, em qualquer profundidade', () => {
    const out = clean(
      el(
        'div',
        { onclick: 'a()' },
        el('span', { style: 'x' }, el('script', {}, 'alert(1)'), el('b', { onmouseover: 'b()' }, 'negrito', el('iframe', { srcdoc: '<script>alert(1)</script>' }))),
        el('blockquote', {}, el('a', { href: 'javascript:alert(1)' }, el('img', { src: 'javascript:alert(2)', onerror: 'c()' }), el('style', {}, '*{}'))),
        el('pre', {}, el('code', {}, '<script>alert("texto, não tag")</script>')),
      ),
    );
    expect(out).toEqual([
      {
        tag: 'div',
        children: [
          { tag: 'span', children: [{ tag: 'b', children: [{ text: 'negrito' }] }] },
          { tag: 'blockquote', children: [{ tag: 'span', children: [{ text: '[imagem]' }] }] },
          { tag: 'pre', children: [{ tag: 'code', children: [{ text: '<script>alert("texto, não tag")</script>' }] }] },
        ],
      },
    ]);
    const inv = inventory(out);
    expect([...inv.tags].every((t) => ALLOWED_TAGS.has(t))).toBe(true);
    expect([...inv.attrs]).toEqual([]);
  });

  it('fundo demais: depois do limite fica só o texto', () => {
    let deep: SourceNode = el('b', {}, 'fundo', el('script', {}, 'alert(1)'));
    for (let i = 0; i < MAX_DEPTH + 20; i++) deep = el('div', {}, deep);
    const out = clean(deep);
    let depth = 0;
    let cur: SafeNode | undefined = out[0];
    while (cur && 'tag' in cur) {
      depth++;
      cur = cur.children[0];
    }
    expect(depth).toBe(MAX_DEPTH);
    expect(safeText(out)).toBe('fundo');
  });

  it('nós demais: para no limite, sem travar', () => {
    const many = Array.from({ length: MAX_NODES * 2 }, (_, i) => el('p', {}, String(i)));
    const out = clean(...many);
    expect(out.length).toBeLessThanOrEqual(MAX_NODES);
    expect(out.length).toBeGreaterThan(MAX_NODES / 2 - 2);
  });

  it('não muda a árvore que recebeu', () => {
    const tree = body(el('p', { onclick: 'x()' }, 'a', el('script', {}, 'b')));
    const before = JSON.stringify(tree);
    sanitizeTree(tree);
    expect(JSON.stringify(tree)).toBe(before);
  });

  it('árvores ao acaso: só sai o que está na lista', () => {
    // Gerador simples e repetível (sem depender do Math.random).
    let seed = 20261202;
    const rnd = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const names = ['p', 'div', 'span', 'a', 'img', 'script', 'style', 'iframe', 'b', 'table', 'tr', 'td', 'svg', 'form', 'input', 'h1', 'ul', 'li', 'object', 'x-y', 'font', 'pre', 'code', 'math', 'template'];
    const attrNames = ['href', 'src', 'onclick', 'onerror', 'style', 'class', 'colspan', 'srcdoc', 'formaction', 'xlink:href', 'background', 'action'];
    const values = ['javascript:alert(1)', 'https://example.com/x', 'data:text/html,x', ' jAvAsCrIpT:alert(1)', '2', 'x', '//evil.example/x', 'vbscript:x', 'mailto:ana.souza@acme.example'];
    const build = (depth: number): SourceNode => {
      if (depth > 5 || rnd(4) === 0) return txt(values[rnd(values.length)]);
      const attrs: Record<string, string> = {};
      for (let i = rnd(4); i > 0; i--) attrs[attrNames[rnd(attrNames.length)]] = values[rnd(values.length)];
      return el(names[rnd(names.length)], attrs, ...Array.from({ length: rnd(4) }, () => build(depth + 1)));
    };
    for (let round = 0; round < 300; round++) {
      const inv = inventory(sanitizeTree(body(build(0), build(0))));
      for (const t of inv.tags) expect(ALLOWED_TAGS.has(t), t).toBe(true);
      for (const a of inv.attrs) expect(['a.href', 'a.target', 'a.rel', 'td.colspan'].includes(a), a).toBe(true);
      for (const href of inv.hrefs) expect(/^(https?:\/\/|mailto:)/.test(href), href).toBe(true);
    }
  });
});

describe('sanitizeHtml', () => {
  it('sem DOMParser (Node): o HTML vira texto puro, nunca elementos', () => {
    expect(sanitizeHtml('<img src=x onerror=alert(1)>')).toEqual([{ text: '<img src=x onerror=alert(1)>' }]);
    expect(sanitizeHtml('')).toEqual([]);
  });
});
