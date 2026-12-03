import { describe, expect, it } from 'vitest';
import { isOpenThread, safeHttpUrl } from './mrs-text';

describe('endereços da aba de MRs', () => {
  it('só http e https viram link', () => {
    expect(safeHttpUrl('https://gitlab.example.com/acme/loja/api/-/merge_requests/88')).toBe('https://gitlab.example.com/acme/loja/api/-/merge_requests/88');
    expect(safeHttpUrl('http://gitlab.example.com/x')).toBe('http://gitlab.example.com/x');
    expect(safeHttpUrl('  https://dev.azure.com/acme/Loja  ')).toMatch(/^https:\/\/dev\.azure\.com\/acme\/Loja/);
  });

  it('o resto não passa', () => {
    for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:x', 'file:///c:/x', 'mailto:ana@example.com', '/acme/loja', 'gitlab.example.com/x', '', null, undefined]) {
      expect(safeHttpUrl(bad)).toBeNull();
    }
  });
});

describe('estado de uma thread de revisão', () => {
  it('em aberto: as palavras do GitLab e do Azure', () => {
    for (const s of ['aberto', 'ativo', 'pendente', 'Ativo', ' aberto ', 'active', 'open', 'pending']) expect(isOpenThread(s)).toBe(true);
  });

  it('resolvida, fechada ou sem estado não conta', () => {
    for (const s of ['resolvido', 'fechado', 'não será corrigido', 'por design', 'reaberto depois', '', null, undefined]) expect(isOpenThread(s)).toBe(false);
  });
});
