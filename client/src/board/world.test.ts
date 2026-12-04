// Fork (Board): as regras dos quadros do escritório (board/world.ts): que pasta é de que sala, que papéis cada quadro
// mostra, a faixa das colunas e o filtro que o clique abre. Dados de mentira (acme).
import { describe, expect, it } from 'vitest';
import type { BoardRoomCard, BoardSummary } from '../../../shared/board';
import type { IrisTask } from '../../../shared/iris';
import { countsBar, irisNote, matchRoomKeys, mergeNotes, MockRoomAlias, normFolder, roomCards, roomFolders, sourceOfCardId } from './world';

const card = (n: number, extra: Partial<BoardRoomCard> = {}): BoardRoomCard => ({ id: `ado:${n}`, ref: `BUG#${n}`, title: `Card ${n}`, source: 'azure', sourceStatus: 'doing', claude: null, ...extra });

describe('normFolder', () => {
  it('iguala barras, barra no fim e maiúsculas nos caminhos do Windows', () => {
    expect(normFolder('C:\\Code\\Acme\\Web\\')).toBe('c:/code/acme/web');
    expect(normFolder('c:/code//acme/web')).toBe('c:/code/acme/web');
    expect(normFolder('/C:/Code/Acme/Web')).toBe('c:/code/acme/web');
    expect(normFolder('\\\\Servidor\\Repos\\Web')).toBe('//servidor/repos/web');
  });

  it('mantém as maiúsculas fora do Windows e a raiz', () => {
    expect(normFolder('/home/Ana/Projetos/web/')).toBe('/home/Ana/Projetos/web');
    expect(normFolder('/')).toBe('/');
    expect(normFolder('  ')).toBe('');
  });
});

describe('matchRoomKeys', () => {
  it('acha a pasta da própria sala, escrita de outro jeito', () => {
    expect(matchRoomKeys('C:\\code\\acme\\web', ['c:/Code/acme/web/', 'C:/code/acme/api'])).toEqual(['c:/Code/acme/web/']);
    expect(matchRoomKeys('/home/ana/web', ['/home/ana/web', '/home/ana/WEB'])).toEqual(['/home/ana/web']);
  });

  it('não confunde pastas que só começam igual', () => {
    expect(matchRoomKeys('C:/code/acme/web', ['C:/code/acme/web-admin', 'C:/code/acme/we'])).toEqual([]);
  });

  it('a sala num worktree ou numa subpasta do repositório mostra os cards dele (só o mais próximo)', () => {
    const keys = ['C:/code/acme', 'C:/code/acme/web', 'C:/code/acme/api'];
    expect(matchRoomKeys('C:\\code\\acme\\web\\.claude\\worktrees\\fix-1', keys)).toEqual(['C:/code/acme/web']);
    expect(matchRoomKeys('C:/code/acme/web/packages/ui', keys)).toEqual(['C:/code/acme/web']);
  });

  it('a sala recebe as pastas que ficam dentro dela, em ordem', () => {
    expect(matchRoomKeys('C:/code/acme', ['C:/code/acme/web', 'C:/code/acme/api', 'C:/code/outra/web'])).toEqual(['C:/code/acme/api', 'C:/code/acme/web']);
  });

  it('a pasta de dentro vai para a sala mais funda que a contém', () => {
    const keys = ['C:/code/acme/web', 'C:/code/acme/web/docs', 'C:/code/acme/api'];
    const rooms = ['C:/code', 'C:/code/acme/web'];
    expect(matchRoomKeys('C:/code', keys, rooms)).toEqual(['C:/code/acme/api']);
    expect(matchRoomKeys('C:/code/acme/web', keys, rooms)).toEqual(['C:/code/acme/web', 'C:/code/acme/web/docs']);
  });

  it('a própria pasta vem antes da de fora e das de dentro', () => {
    const keys = ['/r/a/b/c', '/r/a', '/r/a/b'];
    expect(matchRoomKeys('/r/a/b', keys)).toEqual(['/r/a/b', '/r/a', '/r/a/b/c']);
  });

  it('sem pasta, nada', () => {
    expect(matchRoomKeys('', ['/r/a'])).toEqual([]);
    expect(matchRoomKeys('/r/a', ['', ' '])).toEqual([]);
  });
});

describe('roomCards', () => {
  const rooms: BoardSummary['rooms'] = {
    'C:/code/acme/web': [card(1), card(2), card(3)],
    'C:/code/acme/web/docs': [card(4, { claude: 'working' }), card(2)],
    'C:/code/acme/api': [card(9)],
  };

  it('junta as pastas da sala sem repetir, com quem tem agente na frente, até 3', () => {
    expect(roomCards(rooms, 'c:\\code\\acme\\web', []).map((c) => c.id)).toEqual(['ado:4', 'ado:1', 'ado:2']);
  });

  it('sala sem pasta no quadro fica vazia', () => {
    expect(roomCards(rooms, 'C:/code/outra', [])).toEqual([]);
  });

  it('aguardando e trabalhando contam como agente ativo; finalizou não', () => {
    const list = roomCards({ '/r': [card(1, { claude: 'done' }), card(2, { claude: 'waiting' }), card(3, { claude: 'working' })] }, '/r');
    expect(list.map((c) => c.id)).toEqual(['ado:2', 'ado:3', 'ado:1']);
  });
});

describe('papéis: o quadro e as tarefas da Iris', () => {
  const task = (n: number, extra: Partial<IrisTask> = {}): IrisTask => ({ id: `t${n}`, title: `Tarefa ${n}`, status: 'working', card: { id: `ado:${n}`, ref: `BUG#${n}`, title: `Card ${n}` }, updatedAt: 0, ...extra });

  it('a fonte sai do id do card', () => {
    expect(sourceOfCardId('ado:4133')).toBe('azure');
    expect(sourceOfCardId('gitlab:gitlab.example.com:212')).toBe('gitlab');
    expect(sourceOfCardId('local:12')).toBe('local');
  });

  it('só tarefa aberta e com card vira papel', () => {
    expect(irisNote(task(1))).toEqual({ id: 'ado:1', ref: 'BUG#1', title: 'Card 1', source: 'azure', claude: 'working', iris: true });
    expect(irisNote(task(2, { status: 'waiting' }))?.claude).toBe('waiting');
    expect(irisNote(task(3, { status: 'done' }))).toBeNull();
    expect(irisNote(task(4, { card: undefined }))).toBeNull();
  });

  it('os cards com agente vêm primeiro (os do quadro e os das tarefas) e o mesmo card não aparece duas vezes', () => {
    const extras = [irisNote(task(2))!, irisNote(task(7))!, irisNote(task(8))!];
    const notes = mergeNotes([card(1), card(2, { claude: 'waiting' })], extras);
    expect(notes.map((n) => n.id)).toEqual(['ado:2', 'ado:7', 'ado:8']);
    // O card 2 é o do quadro (com o selo que o quadro diz), não o da tarefa.
    expect(notes[0]).toEqual({ id: 'ado:2', ref: 'BUG#2', title: 'Card 2', source: 'azure', claude: 'waiting' });
    expect(notes[1].iris).toBe(true);
  });

  it('o card do agente tem lugar mesmo com o quadro cheio de cards sem agente', () => {
    expect(mergeNotes([card(1), card(2), card(3)], [irisNote(task(7))!]).map((n) => n.id)).toEqual(['ado:7', 'ado:1', 'ado:2']);
    expect(mergeNotes([], [irisNote(task(7))!]).map((n) => n.id)).toEqual(['ado:7']);
  });
});

describe('countsBar', () => {
  const counts = (todo: number, doing: number, review: number, validation: number, done: number) => ({ todo, doing, review, validation, done });
  const width = (segs: { w: number }[]) => segs.reduce((sum, s) => sum + s.w, 0);

  it('reparte a largura na proporção e na ordem das colunas', () => {
    expect(countsBar(counts(9, 6, 0, 0, 3), 18)).toEqual([
      { status: 'todo', w: 9 },
      { status: 'doing', w: 6 },
      { status: 'done', w: 3 },
    ]);
  });

  it('coluna com card nunca some e a soma dá a largura', () => {
    const segs = countsBar(counts(200, 1, 1, 1, 1), 18);
    expect(segs.map((s) => s.status)).toEqual(['todo', 'doing', 'review', 'validation', 'done']);
    expect(segs.every((s) => s.w >= 1)).toBe(true);
    expect(width(segs)).toBe(18);
    expect(width(countsBar(counts(1, 1, 1, 0, 0), 18))).toBe(18);
  });

  it('sem card (ou sem lugar), faixa vazia', () => {
    expect(countsBar(counts(0, 0, 0, 0, 0), 18)).toEqual([]);
    expect(countsBar(counts(1, 1, 1, 1, 1), 3)).toEqual([]);
  });
});

describe('roomFolders', () => {
  const cards = [
    { repos: [{ folder: 'acme/web', path: 'C:/code/acme/web' }] },
    // Uma história com as pastas dos filhos.
    { repos: [{ folder: 'acme/web', path: 'C:/code/acme/web' }, { folder: 'acme/api', path: 'C:/code/acme/api' }] },
    { repos: [{ folder: 'acme/app', path: null }] },
    { repos: [] },
  ];
  const known = ['acme/api', 'acme/app', 'acme/web', 'app'];

  it('a pasta dos cards que são da sala (mesma regra dos papéis)', () => {
    expect(roomFolders(cards, known, 'c:\\code\\acme\\web', [])).toEqual(['acme/web']);
    expect(roomFolders(cards, known, 'C:/code/acme/web/.claude/worktrees/x', [])).toEqual(['acme/web']);
    expect(roomFolders(cards, known, 'C:/code/acme', [])).toEqual(['acme/api', 'acme/web']);
  });

  it('sem card com a pasta no disco, a pasta conhecida com que o caminho termina (a mais longa)', () => {
    expect(roomFolders(cards, known, 'C:\\Code\\Acme\\App', [])).toEqual(['acme/app']);
    expect(roomFolders([], ['Acme/Web'], '/home/ana/Acme/Web', [])).toEqual(['Acme/Web']);
    // Fora do Windows as maiúsculas contam.
    expect(roomFolders([], ['Acme/Web'], '/home/ana/acme/web', [])).toEqual([]);
  });

  it('sala que não é de nenhuma pasta do quadro: nada', () => {
    expect(roomFolders(cards, known, 'C:/outros/projeto', [])).toEqual([]);
    expect(roomFolders(cards, known, 'C:/code/acme/webapp', [])).toEqual([]);
  });
});

describe('MockRoomAlias', () => {
  it('cada sala nova fica com a próxima pasta livre e continua com ela', () => {
    const alias = new MockRoomAlias();
    const keys = ['K1', 'K2'];
    expect([...alias.assign(['/a', '/b', '/c'], keys)]).toEqual([['/a', 'K1'], ['/b', 'K2']]);
    // A sala /a fechou: a pasta dela vai para a próxima sala sem pasta, e /b não troca.
    expect([...alias.assign(['/b', '/c'], keys)]).toEqual([['/b', 'K2'], ['/c', 'K1']]);
    expect([...alias.assign(['/b', '/c', '/d'], keys)]).toEqual([['/b', 'K2'], ['/c', 'K1']]);
  });

  it('pasta que saiu do resumo solta a sala', () => {
    const alias = new MockRoomAlias();
    alias.assign(['/a'], ['K1']);
    expect([...alias.assign(['/a'], ['K2'])]).toEqual([['/a', 'K2']]);
    expect([...alias.assign(['/a'], [])]).toEqual([]);
  });
});
