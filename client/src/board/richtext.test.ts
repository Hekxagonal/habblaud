// Fork (Board): o Markdown das fontes virando a árvore limpa do modal (sem DOM: roda em Node).
import { describe, expect, it } from 'vitest';
import { markdownToSafe, richToSafe, tableCells } from './richtext';
import { ALLOWED_TAGS, link, safeText, type SafeNode } from './sanitize';

const t = (text: string): SafeNode => ({ text });
const e = (tag: string, ...children: SafeNode[]): SafeNode => ({ tag, children });
/** Um limpador de HTML de mentira: marca o que recebeu (o de verdade precisa do DOMParser). */
const fakeHtml = (html: string): SafeNode[] => [t(`«${html}»`)];
const md = (src: string) => markdownToSafe(src, { html: fakeHtml });

function tags(nodes: readonly SafeNode[], out = new Set<string>()): Set<string> {
  for (const n of nodes) {
    if ('tag' in n) {
      out.add(n.tag);
      tags(n.children, out);
    }
  }
  return out;
}

describe('markdownToSafe', () => {
  it('parágrafos, negrito, itálico, código e quebra de linha', () => {
    expect(md('Olá **mundo** e *todos*.\nSegunda linha com `código`.\n\nOutro parágrafo.')).toEqual([
      e('p', t('Olá '), e('strong', t('mundo')), t(' e '), e('em', t('todos')), t('.'), e('br'), t('Segunda linha com '), e('code', t('código')), t('.')),
      e('p', t('Outro parágrafo.')),
    ]);
  });

  it('títulos ficam abaixo dos títulos do modal', () => {
    expect(md('# Um\n## Dois\n### Três\n###### Seis')).toEqual([e('h4', t('Um')), e('h5', t('Dois')), e('h6', t('Três')), e('h6', t('Seis'))]);
  });

  it('links: só os seguros são clicáveis; os relativos usam a base', () => {
    expect(md('Veja [a doc](https://example.com/doc) e [isto](javascript:alert)')).toEqual([e('p', t('Veja '), link('https://example.com/doc', [t('a doc')]), t(' e '), t('isto'))]);
    expect(markdownToSafe('[tarefa](../issues/7)', { base: 'https://gitlab.example.com/acme/loja/-/issues/1' })).toEqual([e('p', link('https://gitlab.example.com/acme/loja/-/issues/7', [t('tarefa')]))]);
    expect(md('[**forte**](https://example.com/)')).toEqual([e('p', link('https://example.com/', [e('strong', t('forte'))]))]);
    // Link dentro do rótulo de outro link: só o texto.
    expect(safeText(md('[https://a.example/x](https://b.example/y)'))).toBe('https://a.example/x');
  });

  it('endereços soltos e autolinks viram links; a pontuação do fim fica de fora', () => {
    expect(md('Ver https://example.com/a?b=1, depois <https://example.com/c>.')).toEqual([
      e('p', t('Ver '), link('https://example.com/a?b=1', [t('https://example.com/a?b=1')]), t(', depois '), link('https://example.com/c', [t('https://example.com/c')]), t('.')),
    ]);
  });

  it('imagens nunca carregam: viram link "imagem" (ou texto, sem endereço seguro)', () => {
    expect(md('Antes ![tela](https://gitlab.example.com/uploads/tela.png) depois')).toEqual([e('p', t('Antes '), link('https://gitlab.example.com/uploads/tela.png', [t('imagem: tela')]), t(' depois'))]);
    expect(md('![](https://example.com/a.png)')).toEqual([e('p', link('https://example.com/a.png', [t('imagem')]))]);
    expect(md('![x](data:image/png;base64,AAAA)')).toEqual([e('p', t('[imagem: x]'))]);
    expect(markdownToSafe('![x](/uploads/a.png)', { base: 'https://gitlab.example.com/acme/loja/', imageLabel: 'image' })).toEqual([e('p', link('https://gitlab.example.com/uploads/a.png', [t('image: x')]))]);
    expect(tags(md('![a](https://example.com/a.png)')).has('img')).toBe(false);
  });

  it('listas com níveis, numeradas e de tarefas', () => {
    expect(md('- um\n  - dentro\n  - dentro 2\n- dois')).toEqual([e('ul', e('li', t('um'), e('ul', e('li', t('dentro')), e('li', t('dentro 2')))), e('li', t('dois')))]);
    expect(md('3. três\n4. quatro')).toEqual([{ tag: 'ol', attrs: { start: '3' }, children: [e('li', t('três')), e('li', t('quatro'))] }]);
    expect(md('- [ ] fazer\n- [x] feito')).toEqual([e('ul', e('li', t('☐ '), t('fazer')), e('li', t('☑ '), t('feito')))]);
  });

  it('bloco de código, citação e linha', () => {
    expect(md('```js\nconst a = "<script>";\n```')).toEqual([e('pre', e('code', t('const a = "<script>";')))]);
    expect(md('> citado **forte**')).toEqual([e('blockquote', e('p', t('citado '), e('strong', t('forte'))))]);
    expect(md('a\n\n---\n\nb')).toEqual([e('p', t('a')), e('hr'), e('p', t('b'))]);
  });

  it('tabelas de verdade, com cabeçalho', () => {
    expect(md('| Campo | Valor |\n| --- | :---: |\n| a | **1** |\n| b \\| c | 2 |')).toEqual([
      e('table', e('thead', e('tr', e('th', t('Campo')), e('th', t('Valor')))), e('tbody', e('tr', e('td', t('a')), e('td', e('strong', t('1')))), e('tr', e('td', t('b | c')), e('td', t('2'))))),
    ]);
    expect(tableCells('| a | b |')).toEqual(['a', 'b']);
    expect(tableCells('a|b|')).toEqual(['a', 'b']);
  });

  it('HTML no meio do Markdown vai para o limpador de HTML; "a < b" é só texto', () => {
    expect(md('linha<br>outra <img src=x onerror=alert(1)>')).toEqual([e('p', t('«linha<br>outra <img src=x onerror=alert(1)>»'))]);
    expect(md('se a < b e c > d, então <3')).toEqual([e('p', t('se a < b e c > d, então <3'))]);
    // Sem limpador de mentira e sem DOMParser (Node): o HTML aparece como texto, nunca como tag.
    const out = markdownToSafe('<script>alert(1)</script> <b onclick="x()">oi</b>');
    expect(tags(out)).toEqual(new Set(['p']));
    expect(safeText(out)).toBe('<script>alert(1)</script> <b onclick="x()">oi</b>');
  });

  it('entidades viram o caractere no texto e nos links, nunca uma tag; no código ficam como estão', () => {
    expect(md('a coluna **&quot;Status&quot;** &amp;lt; `&lt;`')).toEqual([e('p', t('a coluna '), e('strong', t('"Status"')), t(' &lt; '), e('code', t('&lt;')))]);
    expect(md('&lt;input disabled&gt;')).toEqual([e('p', t('<input disabled>'))]);
    expect(md('[x](https://example.com/?a=1&amp;b=2)')).toEqual([e('p', link('https://example.com/?a=1&b=2', [t('x')]))]);
    expect(md('[x](javascript&#58;alert)')).toEqual([e('p', t('x'))]);
  });

  it('só saem tags da lista', () => {
    const out = md('# T\n\ntexto **a** *b* `c` [d](https://example.com)\n\n- x\n  1. y\n\n> q\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\ncode\n```\n\n---');
    for (const tag of tags(out)) expect(ALLOWED_TAGS.has(tag), tag).toBe(true);
  });
});

describe('richToSafe', () => {
  it('escolhe o caminho pelo formato', () => {
    expect(richToSafe('markdown', '**a**')).toEqual([e('p', e('strong', t('a')))]);
    expect(richToSafe('html', '<b>a</b>', { html: fakeHtml })).toEqual([t('«<b>a</b>»')]);
    // Sem DOMParser, o HTML vira texto.
    expect(richToSafe('html', '<b onclick="x()">a</b>')).toEqual([t('<b onclick="x()">a</b>')]);
  });
});
