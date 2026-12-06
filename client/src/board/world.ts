// Fork (Board): os quadros de cards do escritório (docs/board.md, "Os quadros no escritório"). Aqui ficam as regras
// puras (sem DOM nem canvas, testadas em world.test.ts): que pasta de código é de que sala, que papéis cada quadro
// mostra e que filtro o clique num quadro abre. O resto está nos vizinhos:
//
// - world-sim.ts   o estado dos quadros dentro do `Sim` (o que cada um mostra agora, o desenho e o que está sob o clique)
// - world-draw.ts  o desenho dos papéis na ardósia do `blackboard_stand`
// - world-bus.ts   a ligação entre o canvas, a interface da Iris e a tela do quadro
// - world-ui.ts    a dica ao passar o mouse e o que o clique abre
//
// De onde vêm os papéis: com `OfficeSnapshot.board`, de `board.rooms` (os cards em andamento de cada pasta de código)
// e de `board.lobby` (os do prédio todo). Sem `board` (quadro desligado ou servidor antigo) nada daqui roda e os
// quadros seguem só com as tarefas da Iris (client/src/iris/boards.ts), como antes.
//
// Como as duas listas se juntam quando as duas existem (mergeNotes): primeiro os cards com um agente trabalhando ou
// esperando (os do quadro e depois os das tarefas abertas da Iris naquela sala que o resumo não trouxe: um card sem pasta
// de código, ou de outra pasta), para o card do agente sempre ter lugar; nos pregos que sobram, os outros cards do
// quadro, na ordem do servidor. O mesmo card nunca aparece duas vezes. Tarefa da Iris sem card fica fora do quadro.
//
// Essa é a lista que o quadro deveria mostrar; quem prega e tira os papéis é a Iris (client/src/iris/boards.ts).
import { BOARD_ROOM_MAX, SOURCE_STATUSES, type BoardCard, type BoardRoomCard, type BoardSource, type BoardSummary, type ClaudeStatus, type SourceStatus } from '../../../shared/board';
import { irisTaskOpen, type IrisTask } from '../../../shared/iris';

// ---------------------------------------------------------------- caminhos

/**
 * Caminho comparável: barras normais, sem barra repetida nem no fim, sem a barra antes da letra do disco ("/C:/x") e,
 * nos caminhos do Windows (letra de disco ou \\servidor), sem diferença de maiúsculas.
 */
export function normFolder(path: string): string {
  let s = path.trim().replace(/\\/g, '/');
  const unc = s.startsWith('//');
  s = s.replace(/\/{2,}/g, '/');
  if (unc) s = `/${s}`;
  if (/^\/[A-Za-z]:(\/|$)/.test(s)) s = s.slice(1);
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return unc || /^[A-Za-z]:(\/|$)/.test(s) ? s.toLowerCase() : s;
}

/** `child` fica dentro de `parent` (os dois já normalizados; a própria pasta não conta). */
function under(child: string, parent: string): boolean {
  if (!parent || child === parent) return false;
  return child.startsWith(parent.endsWith('/') ? parent : `${parent}/`);
}

/**
 * As pastas de código (`keys`: as chaves de `board.rooms`, ou os `repoPath` dos cards) que são da sala de pasta
 * `roomPath`, na ordem em que os cards entram no quadro:
 *
 *  1. a pasta da própria sala;
 *  2. a pasta em que a sala está dentro (a sala é uma subpasta ou um worktree do repositório do card, ex.:
 *     "repo/.claude/worktrees/x"): só a mais próxima;
 *  3. as pastas dentro da sala (o card é de um repositório dentro do projeto da sala), em ordem alfabética, menos as
 *     que têm uma sala mais próxima (`roomPaths`: as pastas de todas as salas): cada pasta vai para a sala mais funda
 *     que a contém.
 */
export function matchRoomKeys(roomPath: string, keys: readonly string[], roomPaths: readonly string[] = []): string[] {
  const room = normFolder(roomPath);
  if (!room) return [];
  const others = roomPaths.map(normFolder).filter((r) => r && r !== room);
  const exact: string[] = [];
  const inside: { key: string; norm: string }[] = [];
  let outer: { key: string; norm: string } | null = null;
  for (const key of keys) {
    const norm = normFolder(key);
    if (!norm) continue;
    if (norm === room) exact.push(key);
    else if (under(room, norm)) {
      if (!outer || norm.length > outer.norm.length) outer = { key, norm };
    } else if (under(norm, room)) {
      // Outra sala mais funda (dentro desta) é a pasta do card ou a contém: o card é dela.
      const closer = others.some((r) => under(r, room) && (norm === r || under(norm, r)));
      if (!closer) inside.push({ key, norm });
    }
  }
  inside.sort((a, b) => (a.norm < b.norm ? -1 : a.norm > b.norm ? 1 : 0));
  return [...exact, ...(outer ? [outer.key] : []), ...inside.map((i) => i.key)];
}

// ---------------------------------------------------------------- papéis

/** Um papel pregado num quadro do escritório. */
export interface WorldNote {
  /** Id do card ("ado:4133", "gitlab:<host>:212", "jira:<nome>:10042", "local:12"). */
  id: string;
  ref: string;
  title: string;
  source: BoardSource;
  /** O selo do agente (o sinal aceso no papel); null = sem selo. */
  claude: ClaudeStatus | null;
  /** Veio só da lista de tarefas da Iris (o resumo do quadro não trouxe este card). */
  iris?: boolean;
}

const activeAgent = (c: { claude: ClaudeStatus | null }): boolean => c.claude === 'working' || c.claude === 'waiting';

/**
 * Os cards do quadro de uma sala: os de todas as pastas dela (matchRoomKeys), sem repetir, com os que têm um agente
 * trabalhando ou esperando na frente (o resto fica na ordem do servidor), até BOARD_ROOM_MAX.
 */
export function roomCards(rooms: BoardSummary['rooms'], roomPath: string, roomPaths: readonly string[] = []): BoardRoomCard[] {
  const seen = new Set<string>();
  const all: BoardRoomCard[] = [];
  for (const key of matchRoomKeys(roomPath, Object.keys(rooms), roomPaths)) {
    for (const card of rooms[key] ?? []) {
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      all.push(card);
    }
  }
  // Array.prototype.sort é estável: dentro de cada grupo vale a ordem de chegada.
  return all.sort((a, b) => Number(activeAgent(b)) - Number(activeAgent(a))).slice(0, BOARD_ROOM_MAX);
}

/** A fonte de um card pelo id (as tarefas da Iris só trazem o id). */
export function sourceOfCardId(id: string): BoardSource {
  if (id.startsWith('ado:') || id.startsWith('azure:')) return 'azure';
  if (id.startsWith('gitlab:')) return 'gitlab';
  if (id.startsWith('jira:')) return 'jira';
  return 'local';
}

/** O papel do card de uma tarefa aberta da Iris; null = tarefa sem card ou já terminada. */
export function irisNote(task: IrisTask): WorldNote | null {
  if (!task.card || !irisTaskOpen(task)) return null;
  return { id: task.card.id, ref: task.card.ref, title: task.card.title, source: sourceOfCardId(task.card.id), claude: task.status === 'waiting' ? 'waiting' : 'working', iris: true };
}

/** O papel de um card do resumo do quadro. */
export const boardNote = (c: BoardRoomCard): WorldNote => ({ id: c.id, ref: c.ref, title: c.title, source: c.source, claude: c.claude });

/**
 * Os papéis que um quadro deveria ter: os cards com agente ativo, os das tarefas da Iris (`extras`) e, nos pregos que
 * sobram, os outros cards do quadro. Nunca o mesmo card duas vezes.
 */
export function mergeNotes(cards: readonly BoardRoomCard[], extras: readonly WorldNote[] = [], max = BOARD_ROOM_MAX): WorldNote[] {
  const out: WorldNote[] = [];
  const seen = new Set<string>();
  const push = (n: WorldNote): void => {
    if (out.length >= max || seen.has(n.id)) return;
    seen.add(n.id);
    out.push(n);
  };
  for (const c of cards) if (activeAgent(c)) push(boardNote(c));
  for (const n of extras) push(n);
  for (const c of cards) push(boardNote(c));
  return out;
}

// ---------------------------------------------------------------- resumo das colunas (quadro da recepção)

/**
 * A faixa de `width` pixels com a proporção dos cards por coluna, na ordem das colunas. Coluna com card nunca some
 * (pelo menos 1 px); sem card nenhum, a faixa fica vazia.
 */
export function countsBar(counts: Readonly<Record<SourceStatus, number>>, width: number): { status: SourceStatus; w: number }[] {
  const present = SOURCE_STATUSES.filter((s) => (counts[s] ?? 0) > 0);
  const total = present.reduce((sum, s) => sum + counts[s], 0);
  const w = Math.floor(width);
  if (!total || w < present.length) return [];
  const segs = present.map((status) => ({ status, w: Math.max(1, Math.floor((counts[status] / total) * w)) }));
  // O que sobrou (ou passou) do arredondamento vai para a coluna mais larga, um pixel por vez.
  let left = w - segs.reduce((sum, s) => sum + s.w, 0);
  while (left !== 0) {
    const widest = segs.reduce((a, b) => (b.w > a.w ? b : a));
    widest.w += Math.sign(left);
    left -= Math.sign(left);
  }
  return segs;
}

// ---------------------------------------------------------------- o filtro do clique num quadro de sala

/**
 * As pastas do filtro "Pasta" (`f.rp`, relativas a `reposRoot`) que mostram os cards de uma sala: as pastas dos cards
 * cuja pasta no disco é da sala (a mesma regra de matchRoomKeys); sem nenhum card assim, a pasta conhecida do quadro
 * (`repoFolders`) com que o caminho da sala termina. Lista vazia = a sala não é de nenhuma pasta do quadro.
 */
export function roomFolders(cards: readonly Pick<BoardCard, 'repos'>[], repoFolders: readonly string[], roomPath: string, roomPaths: readonly string[] = []): string[] {
  const byPath = new Map<string, string>();
  for (const { folder, path } of cards.flatMap((c) => c.repos)) if (path && !byPath.has(path)) byPath.set(path, folder);
  const folders = [...new Set(matchRoomKeys(roomPath, [...byPath.keys()], roomPaths).map((key) => byPath.get(key)!))];
  if (folders.length) return folders;
  const room = normFolder(roomPath);
  // normFolder já deixou o caminho do Windows em minúsculas: lá a pasta relativa é comparada do mesmo jeito.
  const windows = room.startsWith('//') || /^[a-z]:(\/|$)/.test(room);
  let best: string | null = null;
  for (const folder of repoFolders) {
    const rel = folder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!rel) continue;
    if (room.endsWith(`/${windows ? rel.toLowerCase() : rel}`) && (!best || rel.length > best.length)) best = folder;
  }
  return best ? [best] : [];
}

// ---------------------------------------------------------------- modo demonstração (?mock=1)

/**
 * No ?mock=1 as salas são as do simulador ("/Users/dev/projetos/loja-virtual") e os cards de mentira moram noutras
 * pastas ("C:/code/loja/web"): cada sala nova fica com a próxima pasta livre que tem cards e continua com ela enquanto
 * existir (os papéis não trocam de sala quando outra fecha).
 */
export class MockRoomAlias {
  private readonly byRoom = new Map<string, string>();

  /** Atualiza as duplas com as salas e as pastas de agora. Devolve a pasta de cada sala (as sem pasta ficam de fora). */
  assign(roomPaths: readonly string[], keys: readonly string[]): ReadonlyMap<string, string> {
    const rooms = new Set(roomPaths);
    for (const [room, key] of [...this.byRoom]) if (!rooms.has(room) || !keys.includes(key)) this.byRoom.delete(room);
    const taken = new Set(this.byRoom.values());
    const free = keys.filter((k) => !taken.has(k));
    for (const room of roomPaths) {
      if (this.byRoom.has(room)) continue;
      const key = free.shift();
      if (key === undefined) break;
      this.byRoom.set(room, key);
    }
    return this.byRoom;
  }
}
