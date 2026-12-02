// Fork (Board): cards locais, busca de card, selo do agente e os dados locais de um card.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AgentBadge } from '../../shared/board';
import { getBoardCards } from './board';
import {
  clearAgentBadge,
  createLocalCard,
  deleteAgentBadge,
  findCard,
  getItem,
  linkLocalCard,
  listLocalCards,
  localCardsResponse,
  patchItemLocal,
  patchLocalCard,
  postLocalCard,
  putAgentBadge,
  setAgentBadge,
} from './cards';
import { BoardError } from './ctx';
import { createTestCtx, type TestCtx } from './test-ctx';
import { insertItem, insertRepo, TEST_CONFIG } from './test-items';

const NOW = new Date('2026-03-20T12:00:00.000Z');
const newCtx = (config: unknown = TEST_CONFIG) => createTestCtx({ config, now: NOW });
const badge = (status: AgentBadge['status']): AgentBadge => ({ status, title: 'Tarefa', taskId: 't1', updatedAt: '2026-03-20T10:00:00.000Z' });
const thrown = (fn: () => unknown): BoardError => {
  try {
    fn();
  } catch (err) {
    if (err instanceof BoardError) return err;
    throw err;
  }
  throw new Error('não lançou');
};
const localRow = (ctx: TestCtx, id: string) => ctx.db.get<Record<string, unknown>>('SELECT * FROM item_local WHERE item_id = ?', id);

describe('cards locais', () => {
  it('cria com a ref L-<n> em sequência e o id local:<hex>', () => {
    const ctx = newCtx();
    const first = createLocalCard(ctx, { title: '  Arrumar o script  ', createdBy: 'claude' });
    expect(first).toMatchObject({
      ref: 'L-1',
      source: 'local',
      origin: 'local',
      title: 'Arrumar o script',
      url: '',
      project: 'pessoal',
      projectShort: 'pessoal',
      roles: ['assignee'],
      type: 'Tarefa local',
      sourceState: 'A fazer',
      sourceStatus: 'todo',
      sourceStatusMapped: true,
      context: false,
      raw: { createdBy: 'claude' },
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      missingSince: null,
    });
    expect(first.id).toMatch(/^local:[0-9a-f]{6}$/);

    // O projeto: o que veio; senão, a pasta; senão, "pessoal".
    const second = createLocalCard(ctx, { title: 'Outro', repoFolder: 'loja-web', createdBy: 'app' });
    expect(second).toMatchObject({ ref: 'L-2', project: 'loja-web', raw: { createdBy: 'app' } });
    expect(localRow(ctx, second.id)).toMatchObject({ repo_folder: 'loja-web' });
    expect(createLocalCard(ctx, { title: 'Com projeto', project: ' scripts ', repoFolder: 'loja-web', createdBy: 'app' })).toMatchObject({ ref: 'L-3', project: 'scripts' });

    // A sequência segue o maior número, não a quantidade de cards.
    insertItem(ctx, { id: 'local:aaaaaa', ref: 'L-40' });
    expect(createLocalCard(ctx, { title: 'Depois do 40', createdBy: 'app' }).ref).toBe('L-41');
    expect(thrown(() => createLocalCard(ctx, { title: '   ', createdBy: 'app' }))).toMatchObject({ status: 400, message: 'título obrigatório' });
  });

  it('POST /local-cards confere o corpo e devolve o card (a Iris lê id, ref, title e projectShort)', () => {
    const ctx = newCtx();
    const card = postLocalCard(ctx, { title: 'Investigar o erro', project: 'scripts', createdBy: 'claude', sobra: 1 });
    expect(card).toMatchObject({ ref: 'L-1', title: 'Investigar o erro', projectShort: 'scripts' });
    expect(getBoardCards(ctx).cards[0]).toMatchObject({ id: card.id, createdByClaude: true });
    // Sem createdBy, o card é do quadro.
    expect(postLocalCard(ctx, { title: 'Do quadro', repoFolder: null }).raw).toEqual({ createdBy: 'app' });

    for (const body of [null, 'texto', [], {}, { title: '' }, { title: '   ' }, { title: 'x'.repeat(301) }, { title: 7 }, { title: 'ok', project: null }, { title: 'ok', project: 'p'.repeat(101) }, { title: 'ok', repoFolder: ' ' }, { title: 'ok', createdBy: 'iris' }]) {
      const err = thrown(() => postLocalCard(ctx, body));
      expect(err.status, JSON.stringify(body)).toBe(400);
      // Esta rota responde só {error}, sem o ok: false.
      expect(err.extra).toBeUndefined();
    }
    expect(listLocalCards(ctx).length).toBe(2);
  });

  it('lista os abertos, os mexidos por último primeiro; filtra por projeto; all inclui os concluídos', () => {
    const ctx = newCtx();
    const a = createLocalCard(ctx, { title: 'A', project: 'scripts', createdBy: 'app' });
    ctx.advance(1000);
    const b = createLocalCard(ctx, { title: 'B', project: 'Loja Web', createdBy: 'app' });
    ctx.advance(1000);
    const c = createLocalCard(ctx, { title: 'C', project: 'scripts', createdBy: 'app' });
    ctx.advance(1000);
    const d = createLocalCard(ctx, { title: 'D', project: 'scripts', createdBy: 'app' });
    patchLocalCard(ctx, c.id, { status: 'done' });
    patchItemLocal(ctx, d.id, { hidden: true });
    insertItem(ctx, { id: 'ado:1' });

    expect(listLocalCards(ctx).map((i) => i.ref)).toEqual(['L-2', 'L-1']);
    expect(listLocalCards(ctx, { includeDone: true }).map((i) => i.ref)).toEqual(['L-3', 'L-2', 'L-1']);
    expect(listLocalCards(ctx, { project: 'WEB' }).map((i) => i.ref)).toEqual(['L-2']);

    expect(localCardsResponse(ctx, { project: ' scripts ', all: '1' })).toEqual({
      ok: true,
      cards: [
        { id: c.id, ref: 'L-3', title: 'C', project: 'scripts', column: 'Concluído', updatedAt: new Date(NOW.getTime() + 3000).toISOString() },
        { id: a.id, ref: 'L-1', title: 'A', project: 'scripts', column: 'A fazer', updatedAt: NOW.toISOString() },
      ],
    });
    expect(localCardsResponse(ctx, { all: '0' }).cards.map((x) => x.id)).toEqual([b.id, a.id]);
    expect(localCardsResponse(ctx, {}).cards.length).toBe(2);
  });

  it('PATCH muda o título e a coluna, só de card local', () => {
    const ctx = newCtx();
    const card = createLocalCard(ctx, { title: 'Antes', createdBy: 'app' });
    insertItem(ctx, { id: 'ado:1' });
    ctx.advance(60_000);

    expect(patchLocalCard(ctx, card.id, { title: ' Depois ', status: 'review' })).toEqual({ ok: true });
    expect(getItem(ctx, card.id)).toMatchObject({ title: 'Depois', sourceStatus: 'review', sourceState: 'Revisão', updatedAt: new Date(NOW.getTime() + 60_000).toISOString() });
    expect(patchLocalCard(ctx, card.id, {})).toEqual({ ok: true });

    expect(thrown(() => patchLocalCard(ctx, 'local:nao-existe', { title: 'x' }))).toMatchObject({ status: 404, message: 'card local não encontrado: local:nao-existe' });
    // Um card do Azure não é editável: para esta rota ele não existe.
    expect(thrown(() => patchLocalCard(ctx, 'ado:1', { title: 'x' }))).toMatchObject({ status: 404 });
    expect(getItem(ctx, 'ado:1')?.title).toBe('Card 1');
    for (const body of [null, { title: '' }, { status: 'arquivado' }, { linkTo: '' }, { linkTo: 5 }]) {
      expect(thrown(() => patchLocalCard(ctx, card.id, body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('linkTo arquiva o card local e passa o selo para o card de verdade', () => {
    const ctx = newCtx();
    const card = createLocalCard(ctx, { title: 'Virou um card', createdBy: 'claude' });
    const other = createLocalCard(ctx, { title: 'Outro local', createdBy: 'app' });
    insertItem(ctx, { id: 'ado:1' });
    setAgentBadge(ctx, card.id, badge('working'));
    patchItemLocal(ctx, 'ado:1', { note: 'já tinha nota' });

    expect(patchLocalCard(ctx, card.id, { linkTo: 'ado:1' })).toEqual({ linkedTo: 'ado:1' });
    expect(localRow(ctx, card.id)).toMatchObject({ hidden: 1 });
    expect(localRow(ctx, 'ado:1')).toMatchObject({ agent: JSON.stringify(badge('working')), agent_cleared_at: null, note: 'já tinha nota' });
    const cards = getBoardCards(ctx).cards;
    expect(cards.map((c) => c.id).sort()).toEqual(['ado:1', other.id].sort());
    expect(cards.find((c) => c.id === 'ado:1')!.local.claude).toBe('working');

    // Um card local sem selo só é arquivado.
    expect(linkLocalCard(ctx, other.id, 'ado:1').id).toBe('ado:1');
    expect(localRow(ctx, other.id)).toMatchObject({ hidden: 1, agent: null });
  });

  it('linkTo recusado não muda nada (nem o título que veio junto)', () => {
    const ctx = newCtx();
    const card = createLocalCard(ctx, { title: 'Antes', createdBy: 'app' });
    const other = createLocalCard(ctx, { title: 'Outro local', createdBy: 'app' });
    expect(thrown(() => patchLocalCard(ctx, card.id, { title: 'Depois', status: 'done', linkTo: other.id }))).toMatchObject({ status: 400, message: `card de destino inválido: ${other.id}` });
    expect(thrown(() => patchLocalCard(ctx, card.id, { linkTo: 'ado:404' })).status).toBe(400);
    expect(getItem(ctx, card.id)).toMatchObject({ title: 'Antes', sourceStatus: 'todo' });
    expect(localRow(ctx, card.id)).toBeUndefined();
  });
});

describe('findCard', () => {
  const seed = () => {
    const ctx = newCtx();
    insertItem(ctx, { id: 'ado:158', ref: 'BUG#158', title: 'Erro no login' });
    insertItem(ctx, { id: 'gitlab:gitlab.example.com:900', ref: 'app#549', project: 'grupo/sub/app' });
    insertItem(ctx, { id: 'gitlab:gitlab.example.com:901', ref: 'app#549', project: 'outro/app' });
    insertItem(ctx, { id: 'gitlab:gitlab.example.com:902', ref: 'api#12', project: 'grupo/api', missingSince: '2026-03-01T00:00:00.000Z' });
    insertItem(ctx, { id: 'local:abc123', ref: 'L-3' });
    return ctx;
  };
  const idOf = (found: ReturnType<typeof findCard>) => (found && 'item' in found ? found.item.id : found && 'candidates' in found ? found.candidates.map((c) => c.id) : null);

  it('acha pelo id, pela ref (sem diferenciar maiúsculas) e só pelo número', () => {
    const ctx = seed();
    expect(idOf(findCard(ctx, 'ado:158'))).toBe('ado:158');
    expect(idOf(findCard(ctx, 'local:abc123'))).toBe('local:abc123');
    expect(idOf(findCard(ctx, '  bug#158 '))).toBe('ado:158');
    expect(idOf(findCard(ctx, 'l-3'))).toBe('local:abc123');
    expect(idOf(findCard(ctx, '#158'))).toBe('ado:158');
    expect(idOf(findCard(ctx, '158'))).toBe('ado:158');
    // O iid do GitLab; e um card que já saiu do quadro ainda é achado.
    expect(idOf(findCard(ctx, '12'))).toBe('gitlab:gitlab.example.com:902');
    expect(idOf(findCard(ctx, 'api#12'))).toBe('gitlab:gitlab.example.com:902');
  });

  it('acha pelo endereço do card no Azure DevOps e no GitLab', () => {
    const ctx = seed();
    expect(idOf(findCard(ctx, 'https://dev.azure.com/acme/Loja/_workitems/edit/158'))).toBe('ado:158');
    expect(idOf(findCard(ctx, 'https://dev.azure.com/acme/Loja/_workitems/edit/158?view=x'))).toBe('ado:158');
    // No GitLab o projeto do endereço desempata a mesma ref em dois projetos.
    expect(idOf(findCard(ctx, 'https://gitlab.example.com/grupo/sub/app/-/issues/549'))).toBe('gitlab:gitlab.example.com:900');
    expect(idOf(findCard(ctx, 'https://GitLab.Example.com/outro/app/-/work_items/549'))).toBe('gitlab:gitlab.example.com:901');
    expect(findCard(ctx, 'https://gitlab.example.com/grupo/nada/-/issues/549')).toBeNull();
    expect(findCard(ctx, 'https://outro.example.com/grupo/sub/app/-/issues/549')).toBeNull();
  });

  it('devolve os candidatos quando a ref serve a mais de um card, e null quando não acha', () => {
    const ctx = seed();
    expect(idOf(findCard(ctx, 'app#549'))).toEqual(['gitlab:gitlab.example.com:900', 'gitlab:gitlab.example.com:901']);
    expect(idOf(findCard(ctx, '549'))).toEqual(['gitlab:gitlab.example.com:900', 'gitlab:gitlab.example.com:901']);
    expect(findCard(ctx, '')).toBeNull();
    expect(findCard(ctx, 'ado:999')).toBeNull();
    expect(findCard(ctx, 'nada a ver')).toBeNull();
    expect(findCard(ctx, '777')).toBeNull();
  });
});

describe('selo do agente', () => {
  it('num card local o selo leva o card para a coluna dele', () => {
    const ctx = newCtx();
    const card = createLocalCard(ctx, { title: 'Tarefa', createdBy: 'claude' });
    const column = () => {
      const item = getItem(ctx, card.id)!;
      return [item.sourceStatus, item.sourceState];
    };
    expect(setAgentBadge(ctx, card.id, badge('working'))).toBe(true);
    expect(column()).toEqual(['doing', 'Em andamento']);
    setAgentBadge(ctx, card.id, badge('waiting'));
    expect(column()).toEqual(['doing', 'Em andamento']);
    setAgentBadge(ctx, card.id, badge('done'));
    expect(column()).toEqual(['done', 'Concluído']);
    setAgentBadge(ctx, card.id, badge('failed'));
    expect(column()).toEqual(['todo', 'A fazer']);
    setAgentBadge(ctx, card.id, badge('working'));
    setAgentBadge(ctx, card.id, badge('abandoned'));
    expect(column()).toEqual(['todo', 'A fazer']);
    // "abandoned" aparece como "failed".
    expect(getBoardCards(ctx).cards[0]!.local).toMatchObject({ claude: 'failed', agent: { status: 'abandoned' } });

    // Limpar marca quando foi; a coluna fica onde estava. Um selo novo zera a marca.
    ctx.advance(5000);
    expect(clearAgentBadge(ctx, card.id)).toBe(true);
    expect(localRow(ctx, card.id)).toMatchObject({ agent: null, agent_cleared_at: new Date(NOW.getTime() + 5000).toISOString() });
    expect(column()).toEqual(['todo', 'A fazer']);
    ctx.advance(5000);
    // Limpar de novo não mexe na data (não há selo para tirar).
    clearAgentBadge(ctx, card.id);
    expect(localRow(ctx, card.id)).toMatchObject({ agent_cleared_at: new Date(NOW.getTime() + 5000).toISOString() });
    setAgentBadge(ctx, card.id, badge('working'));
    expect(localRow(ctx, card.id)).toMatchObject({ agent_cleared_at: null });
  });

  it('num card do Azure ou do GitLab o selo não mexe na coluna nem na data do card', () => {
    const ctx = newCtx();
    insertItem(ctx, { id: 'ado:1', sourceStatus: 'review', sourceState: 'Code Review' });
    setAgentBadge(ctx, 'ado:1', badge('done'));
    expect(getItem(ctx, 'ado:1')).toMatchObject({ sourceStatus: 'review', sourceState: 'Code Review', updatedAt: '2026-03-01T12:00:00.000Z' });
    expect(getBoardCards(ctx).cards[0]!.local.claude).toBe('done');
    clearAgentBadge(ctx, 'ado:1');
    expect(getBoardCards(ctx).cards[0]).toMatchObject({ local: { claude: null, agent: null }, hiddenUnlessFiltered: false });
    // Card que não tem linha local: limpar não cria uma.
    insertItem(ctx, { id: 'ado:2' });
    expect(clearAgentBadge(ctx, 'ado:2')).toBe(true);
    expect(localRow(ctx, 'ado:2')).toBeUndefined();
    expect(setAgentBadge(ctx, 'ado:404', badge('working'))).toBe(false);
    expect(clearAgentBadge(ctx, 'ado:404')).toBe(false);
  });

  describe('a pasta que vem com o selo', () => {
    const root = mkdtempSync(join(tmpdir(), 'board-cards-'));
    afterAll(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'grupo', 'api', 'src'), { recursive: true });
    mkdirSync(join(root, 'solto', 'dentro'), { recursive: true });

    it('troca o caminho absoluto pela pasta dentro de reposRoot', () => {
      const ctx = newCtx({ ...TEST_CONFIG, reposRoot: root });
      insertRepo(ctx, 'grupo', join(root, 'grupo'));
      insertRepo(ctx, 'grupo/api', join(root, 'grupo', 'api'));
      for (const id of ['ado:1', 'ado:2', 'ado:3', 'ado:4', 'ado:5']) insertItem(ctx, { id });
      const folder = (id: string) => localRow(ctx, id)?.agent_repo_folder;

      // Dentro de um repositório varrido: o mais fundo que contém o caminho.
      setAgentBadge(ctx, 'ado:1', badge('working'), join(root, 'grupo', 'api', 'src'));
      expect(folder('ado:1')).toBe('grupo/api');
      // Dentro de reposRoot, fora de um repositório varrido: a pasta de primeiro nível.
      setAgentBadge(ctx, 'ado:2', badge('working'), join(root, 'solto', 'dentro'));
      expect(folder('ado:2')).toBe('solto');
      // Uma pasta relativa entra como veio.
      setAgentBadge(ctx, 'ado:3', badge('working'), 'grupo/api');
      expect(folder('ado:3')).toBe('grupo/api');
      // Fora de reposRoot (ou a própria raiz): não define pasta, e não apaga a que já havia.
      setAgentBadge(ctx, 'ado:4', badge('working'), tmpdir());
      setAgentBadge(ctx, 'ado:5', badge('working'), root);
      expect(folder('ado:4')).toBeNull();
      expect(folder('ado:5')).toBeNull();
      setAgentBadge(ctx, 'ado:1', badge('done'), tmpdir());
      setAgentBadge(ctx, 'ado:3', badge('done'));
      expect(folder('ado:1')).toBe('grupo/api');
      expect(folder('ado:3')).toBe('grupo/api');

      const card = getBoardCards(ctx).cards.find((c) => c.id === 'ado:1')!;
      expect(card).toMatchObject({ repoFolder: 'grupo/api', repoFolderSource: 'agent', repoPath: join(root, 'grupo', 'api') });
    });
  });

  it('PUT confere o corpo e responde {ok, agent}; os erros levam ok: false', () => {
    const ctx = newCtx();
    insertItem(ctx, { id: 'ado:1' });
    const body = { status: 'working', title: ' Corrigir o login ', taskId: ' t-9 ', updatedAt: '2026-03-20T09:00:00-03:00', repoFolder: 'loja-web', sobra: true };
    expect(putAgentBadge(ctx, 'ado:1', body)).toEqual({ ok: true, agent: { status: 'working', title: 'Corrigir o login', taskId: 't-9', updatedAt: '2026-03-20T09:00:00-03:00' } });
    expect(localRow(ctx, 'ado:1')).toMatchObject({ agent_repo_folder: 'loja-web' });
    // repoFolder null é o mesmo que não mandar.
    expect(putAgentBadge(ctx, 'ado:1', { ...body, repoFolder: null, updatedAt: '2026-03-20T12:00:00.123Z' }).ok).toBe(true);
    expect(localRow(ctx, 'ado:1')).toMatchObject({ agent_repo_folder: 'loja-web' });

    const bad = [null, {}, { ...body, status: 'pausado' }, { ...body, title: '  ' }, { ...body, title: 'x'.repeat(301) }, { ...body, taskId: undefined }, { ...body, taskId: 'x'.repeat(101) }, { ...body, updatedAt: 'ontem' }, { ...body, updatedAt: '2026-03-20T09:00:00' }, { ...body, updatedAt: 1 }, { ...body, repoFolder: '' }, { ...body, repoFolder: 'x'.repeat(501) }];
    for (const b of bad) expect(thrown(() => putAgentBadge(ctx, 'ado:1', b)), JSON.stringify(b)).toMatchObject({ status: 400, extra: { ok: false } });

    expect(thrown(() => putAgentBadge(ctx, 'ado:404', body))).toMatchObject({ status: 404, message: 'card não encontrado: ado:404', extra: { ok: false } });
    expect(deleteAgentBadge(ctx, 'ado:1')).toEqual({ ok: true });
    expect(localRow(ctx, 'ado:1')).toMatchObject({ agent: null, agent_cleared_at: NOW.toISOString() });
    expect(thrown(() => deleteAgentBadge(ctx, 'ado:404'))).toMatchObject({ status: 404, extra: { ok: false } });
  });
});

describe('patchItemLocal', () => {
  it('muda só o que veio e devolve a linha local', () => {
    const ctx = newCtx();
    insertItem(ctx, { id: 'ado:1' });
    expect(patchItemLocal(ctx, 'ado:1', { manualStatus: ' Foco ', pinned: true, sobra: 1 })).toEqual({
      itemId: 'ado:1',
      pinned: true,
      hidden: false,
      note: null,
      manualStatus: 'Foco',
      manualStatusAt: NOW.toISOString(),
      repoFolder: null,
      agent: null,
      agentClearedAt: null,
      agentRepoFolder: null,
      notesInbox: null,
      analysis: null,
    });
    ctx.advance(1000);
    // A nota entra como veio (sem aparar); o resto fica.
    expect(patchItemLocal(ctx, 'ado:1', { note: ' linha\n', repoFolder: ' loja-web ' })).toMatchObject({ note: ' linha\n', repoFolder: 'loja-web', pinned: true, manualStatus: 'Foco', manualStatusAt: NOW.toISOString() });
    // null limpa: o status manual (com a data dele), a nota e a pasta (volta para a automática).
    expect(patchItemLocal(ctx, 'ado:1', { manualStatus: null, note: null, repoFolder: null, pinned: false, hidden: true })).toMatchObject({
      manualStatus: null,
      manualStatusAt: null,
      note: null,
      repoFolder: null,
      pinned: false,
      hidden: true,
    });
    expect(patchItemLocal(ctx, 'ado:1', { note: 'x'.repeat(2000) }).note).toHaveLength(2000);
    expect(patchItemLocal(ctx, 'ado:1', { note: '' }).note).toBe('');
  });

  it('um corpo vazio só garante a linha; o selo e as anotações não são tocados', () => {
    const ctx = newCtx();
    insertItem(ctx, { id: 'ado:1' });
    expect(patchItemLocal(ctx, 'ado:1', {})).toMatchObject({ itemId: 'ado:1', pinned: false, hidden: false });
    setAgentBadge(ctx, 'ado:1', badge('working'), 'loja-web');
    expect(patchItemLocal(ctx, 'ado:1', { agent: null, agentRepoFolder: 'x', notesInbox: [], pinned: true })).toMatchObject({ agent: badge('working'), agentRepoFolder: 'loja-web', pinned: true });
  });

  it('recusa corpo inválido (400) e card que não existe (404), sem o ok: false', () => {
    const ctx = newCtx();
    insertItem(ctx, { id: 'ado:1' });
    const bad = [null, 'x', { manualStatus: '' }, { manualStatus: '  ' }, { manualStatus: 'x'.repeat(41) }, { manualStatus: 3 }, { pinned: 'sim' }, { pinned: null }, { hidden: 1 }, { note: 'x'.repeat(2001) }, { note: 5 }, { repoFolder: '' }, { repoFolder: 7 }];
    for (const body of bad) {
      const err = thrown(() => patchItemLocal(ctx, 'ado:1', body));
      expect(err.status, JSON.stringify(body)).toBe(400);
      expect(err.extra).toBeUndefined();
    }
    expect(localRow(ctx, 'ado:1')).toBeUndefined();
    // O corpo é conferido antes do card.
    expect(thrown(() => patchItemLocal(ctx, 'ado:404', { pinned: 'sim' })).status).toBe(400);
    expect(thrown(() => patchItemLocal(ctx, 'ado:404', { pinned: true }))).toMatchObject({ status: 404, message: 'card não encontrado: ado:404' });
  });
});
