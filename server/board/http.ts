// Fork (Board): as rotas /api/board/* (a tabela está em docs/board.md). O http/app.ts só entrega a requisição com os
// fatos de acesso (`BoardAccess`); quem pode o quê é decidido aqui, rota por rota:
//
//   leitura  ("todos")    a página neste computador (Host local na porta local) ou a porta do celular, com login
//   página                só a página neste computador: muda dado local (nada vai ao Azure DevOps nem ao GitLab)
//   sync                  como "página", e também pela porta do celular
//   Iris / computador     Host local e conexão pelo loopback, nunca pela porta do celular (como /api/iris/*)
//
// As rotas que a Iris chama mantêm os formatos do My Workflow, de onde o quadro veio. Cada rota só confere o acesso e
// o método e chama a função que faz o trabalho (board.ts, cards.ts, notes.ts...), que lança BoardError com o status.
//
// Respostas demoradas (POST /sync leva minutos; ?refresh=1 e os comentários de MR chamam as CLIs): o servidor HTTP do
// Node só tem prazo para RECEBER a requisição (requestTimeout/headersTimeout); com ela inteira lida, a resposta pode
// demorar o que for (server.timeout é 0). Se quem pediu desistir no meio, o trabalho termina e a resposta é descartada.
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { SyncSourceId } from '../../shared/board';
import { PLUGIN_ID } from '../../shared/board-plugin';
import { HttpError, readJson, sendJson } from '../http/app';
import { errMsg } from '../log';
import { findCardResponse, getBoardCards, itemDetailsResponse } from './board';
import { deleteAgentBadge, localCardsResponse, patchItemLocal, patchLocalCard, postLocalCard, putAgentBadge } from './cards';
import { BoardError, isObj, type BoardCtx } from './ctx';
import { importFromMyWorkflow } from './import-mw';
import { jiraSearchResponse, jiraUsersResponse } from './jira-routes';
import { commentOnMr, editMr, listMergeRequests, listMrWrites, mergeCheck, mergeMr, mergeRequestComments, reviewMr } from './mrs';
import { mrWriteAvailable } from './mrs/write-list';
import { getCardNotes, notesQueueResponse, postAnalysisResult, postInboxEntry, putAnalysisStatus, requestAnalysis } from './notes';
import type { PluginHost } from './plugins';
import { scanRepos } from './repos';
import type { BoardScheduler } from './scheduler';
import { getBoardSettings, parseSettingsUpdate, updateBoardSettings } from './settings';
import { itemSourceResponse, wantsRefresh } from './source-cache';
import { cleanupResponse, storageInfo, storageResponse, vacuum } from './storage';
import type { BoardSync } from './sync-service';
import { readBody } from './validate';

/** Por onde a requisição chegou (calculado em server/http/app.ts). */
export interface BoardAccess {
  /** Veio pela porta do celular (já com login). */
  remote: boolean;
  /** Porta local com cabeçalho Host local: a página aberta neste computador. */
  localHost: boolean;
  /** A conexão vem do próprio computador (loopback). */
  loopback: boolean;
}

export type BoardRoutes = (req: IncomingMessage, res: ServerResponse, url: URL, access: BoardAccess) => void;

export interface BoardRoutesDeps {
  ctx: BoardCtx;
  sync: BoardSync;
  scheduler: BoardScheduler;
  plugins: PluginHost;
  /** No Docker não há CLIs: o sync e a varredura de pastas respondem 409. */
  inDocker: boolean;
  log: { warn(msg: string): void };
}

/** Quem pode chamar uma rota (ver o cabeçalho do arquivo). */
export type BoardRule = 'read' | 'page' | 'sync' | 'iris';

interface Call {
  /** O `:id` do caminho, já decodificado ('' nas rotas sem id). */
  id: string;
  query: URLSearchParams;
  /** O corpo JSON (só nas rotas com `body`). */
  body: unknown;
}

interface Handler {
  rule: BoardRule;
  /** Lê o corpo como JSON (vazio = {}). */
  body?: boolean;
  /** Status da resposta que deu certo (padrão 200). */
  status?: number;
  run(call: Call): unknown;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface BoardRouteInfo {
  method: Method;
  /** Depois de /api/board, ex.: "/items/:id/notes". */
  path: string;
  rule: BoardRule;
}

const PREFIX = '/api/board';
const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);

const DENIED: Record<BoardRule, (access: BoardAccess) => string> = {
  read: () => 'o quadro só abre pelo próprio computador (http://localhost) ou pela porta do celular, com login',
  page: (a) => (a.remote ? 'pela porta do celular o quadro é só para ver e sincronizar: mude os cards pelo computador' : 'o quadro só é mudado pelo próprio computador (http://localhost)'),
  sync: () => 'o sync só é pedido pelo próprio computador (http://localhost) ou pela porta do celular, com login',
  iris: () => 'rota só do próprio computador, pelo loopback (http://127.0.0.1): é a Iris quem chama',
};

export function boardAllows(rule: BoardRule, access: BoardAccess): boolean {
  if (rule === 'read') return access.localHost || access.remote;
  if (rule === 'page') return access.localHost;
  if (rule === 'sync') return access.localHost || access.remote;
  return access.localHost && access.loopback && !access.remote;
}

/** Decodifica um pedaço do caminho uma vez só. undefined se veio torto ou vazio. */
function decodeSegment(raw: string): string | undefined {
  try {
    const value = decodeURIComponent(raw);
    return value && !value.includes('\0') ? value : undefined;
  } catch {
    return undefined;
  }
}

export function createBoardRoutes(deps: BoardRoutesDeps): BoardRoutes & { list(): BoardRouteInfo[] } {
  const { ctx, sync, scheduler, plugins } = deps;

  const read = (run: Handler['run']): Handler => ({ rule: 'read', run });
  const page = (run: Handler['run'], opts: { body?: boolean; status?: number } = {}): Handler => ({ rule: 'page', ...opts, run });
  const iris = (run: Handler['run'], opts: { body?: boolean } = {}): Handler => ({ rule: 'iris', ...opts, run });

  const settings = () => getBoardSettings(ctx, { plugins: plugins.info(), storage: storageInfo(ctx), intervals: scheduler.intervals() });
  const noCli = (what: string): BoardError =>
    new BoardError(409, `${what} não roda no Docker: as CLIs e as credenciais ficam no computador. Rode o Habblaud fora do Docker (npm start) para sincronizar.`);

  const mrWrite = <T>(run: () => T): T => {
    if (deps.inDocker) throw noCli('A escrita em PRs');
    return run();
  };

  const requestSync = (body: unknown) => {
    if (deps.inDocker) throw noCli('O sync');
    if (!isObj(body)) throw new BoardError(400, 'corpo inválido: mande {"sources": [...]} ou nada (todas as fontes)');
    const sources = body.sources;
    if (sources !== undefined && sources !== null && (!Array.isArray(sources) || sources.length > 100 || sources.some((s) => typeof s !== 'string'))) {
      throw new BoardError(400, 'sources: tem que ser uma lista de fontes (ex.: ["azure", "mrs"])');
    }
    // Fonte desconhecida: o serviço recusa com 400 e a lista das que existem.
    return sync.request((sources ?? undefined) as SyncSourceId[] | undefined);
  };

  // ":id" casa com um pedaço qualquer do caminho. A ordem não importa: nenhum padrão cobre outro.
  const table: [pattern: string, methods: Partial<Record<Method, Handler>>][] = [
    // ?hidden=1: só os cards ocultos (para a tela de Configurações mostrar de novo).
    ['items', { GET: read(({ query }) => getBoardCards(ctx, plugins.cardExtras, { hidden: query.get('hidden') === '1' })) }],
    [
      'items/:id',
      {
        GET: read(({ id }) => itemDetailsResponse(ctx, id, plugins.cardExtras)),
        PATCH: page(({ id, body }) => patchItemLocal(ctx, id, body), { body: true }),
      },
    ],
    ['items/:id/source', { GET: read(({ id, query }) => itemSourceResponse(ctx, id, { refresh: wantsRefresh(query.get('refresh')) })) }],
    [
      'items/:id/agent',
      {
        PUT: iris(({ id, body }) => putAgentBadge(ctx, id, body), { body: true }),
        DELETE: iris(({ id }) => deleteAgentBadge(ctx, id)),
      },
    ],
    ['items/:id/notes', { GET: iris(({ id }) => getCardNotes(ctx, id)) }],
    ['items/:id/notes/inbox', { POST: iris(({ id, body }) => postInboxEntry(ctx, id, body), { body: true }) }],
    ['items/:id/notes/analysis', { PUT: iris(({ id, body }) => putAnalysisStatus(ctx, id, body), { body: true }) }],
    ['items/:id/notes/result', { POST: iris(({ id, body }) => postAnalysisResult(ctx, id, body), { body: true }) }],
    ['items/:id/notes/request', { POST: page(({ id }) => requestAnalysis(ctx, id)) }],
    ['notes/queue', { GET: iris(() => notesQueueResponse(ctx)) }],
    ['cards/find', { GET: read(({ query }) => findCardResponse(ctx, query.get('ref'), { refresh: wantsRefresh(query.get('refresh')) })) }],
    [
      'local-cards',
      {
        GET: read(({ query }) => localCardsResponse(ctx, { project: query.get('project'), all: query.get('all') })),
        POST: page(({ body }) => postLocalCard(ctx, body), { body: true, status: 201 }),
      },
    ],
    ['local-cards/:id', { PATCH: page(({ id, body }) => patchLocalCard(ctx, id, body), { body: true }) }],
    ['merge-requests', { GET: read(() => listMergeRequests(ctx, { running: sync.running().includes('mrs'), extras: plugins.mrExtras })) }],
    [
      'merge-requests/:id/comments',
      {
        GET: read(({ id, query }) => mergeRequestComments(ctx, id, wantsRefresh(query.get('refresh')))),
        POST: page(({ id, body }) => mrWrite(() => commentOnMr(ctx, id, body)), { body: true, status: 201 }),
      },
    ],
    // A escrita em PRs do GitHub: só a página neste computador, só os repositórios da lista de escrita (mrs/write.ts).
    ['merge-requests/:id', { PATCH: page(({ id, body }) => mrWrite(() => editMr(ctx, id, body)), { body: true }) }],
    ['merge-requests/:id/review', { POST: page(({ id, body }) => mrWrite(() => reviewMr(ctx, id, body)), { body: true }) }],
    ['merge-requests/:id/merge-check', { GET: read(({ id }) => mergeCheck(ctx, id)) }],
    ['merge-requests/:id/merge', { POST: page(({ id, body }) => mrWrite(() => mergeMr(ctx, id, body)), { body: true }) }],
    ['mr-writes', { GET: read(() => listMrWrites(ctx)) }],
    ['sync/status', { GET: read(() => sync.status()) }],
    ['sync', { POST: { rule: 'sync', body: true, run: ({ body }) => requestSync(body) } }],
    [
      'settings',
      {
        GET: read(settings),
        PUT: page(
          ({ body }) => {
            const intervals = scheduler.intervals();
            updateBoardSettings(ctx, parseSettingsUpdate(body, intervals, mrWriteAvailable(ctx)), intervals);
            return settings();
          },
          { body: true },
        ),
      },
    ],
    [
      'repos/scan',
      {
        POST: page(() => {
          // No contêiner as pastas do computador não existem: a varredura esvaziaria a lista.
          if (deps.inDocker) throw noCli('A varredura das pastas');
          return scanRepos(ctx);
        }),
      },
    ],
    ['storage', { GET: page(() => storageResponse(ctx)) }],
    ['storage/cleanup', { POST: page(({ body }) => cleanupResponse(ctx, body), { body: true }) }],
    ['storage/vacuum', { POST: page(() => vacuum(ctx)) }],
    ['plugins', { GET: read(() => ({ plugins: plugins.info() })) }],
    // Jira: leituras para a Iris (o quadro nunca escreve no Jira).
    ['jira/search', { GET: iris(({ query }) => jiraSearchResponse(ctx, query.get('jql'), query.get('site'), query.get('max'))) }],
    ['jira/users', { GET: iris(({ query }) => jiraUsersResponse(ctx, query.get('query'), query.get('site'))) }],
    [
      'import',
      {
        POST: iris(
          ({ body }) => {
            const b = readBody(body);
            return importFromMyWorkflow(ctx, b.text('file', { max: 2000 }), { force: b.optBool('force') });
          },
          { body: true },
        ),
      },
    ],
  ];
  const compiled = table.map(([pattern, methods]) => ({ pattern, parts: pattern.split('/'), methods }));

  /** Responde, a não ser que quem pediu já tenha ido embora (uma resposta demorada). */
  const send = (res: ServerResponse, status: number, body: unknown) => {
    if (res.headersSent || res.destroyed || res.writableEnded) return;
    sendJson(res, status, body);
  };

  const fail = (req: IncomingMessage, res: ServerResponse, err: unknown, where?: string) => {
    if (err instanceof BoardError) return send(res, err.status, { error: err.message, ...err.extra });
    if (err instanceof HttpError) return send(res, err.status, { error: err.message });
    deps.log.warn(`Quadro: erro em ${req.method} ${where ?? (req.url ?? '').split('?')[0]}: ${errMsg(err)}`);
    send(res, 500, { error: 'erro interno no quadro (veja o log do servidor)' });
  };

  const notFound = (res: ServerResponse) => send(res, 404, { error: 'rota desconhecida' });
  const notAllowed = (res: ServerResponse, allow: string[]) => {
    res.setHeader('Allow', allow.join(', '));
    send(res, 405, { error: 'método não permitido' });
  };
  const denied = (res: ServerResponse, rule: BoardRule, access: BoardAccess) => send(res, 403, { error: DENIED[rule](access) });

  /** GET /plugins/:id/client.js — o módulo do plugin para o navegador. */
  const clientFile = (req: IncomingMessage, res: ServerResponse, rawId: string, method: string, access: BoardAccess) => {
    if (method !== 'GET') return notAllowed(res, ['GET']);
    if (!boardAllows('read', access)) return denied(res, 'read', access);
    const id = decodeSegment(rawId);
    const file = id && PLUGIN_ID.test(id) ? plugins.clientFile(id) : undefined;
    if (!file) return send(res, 404, { error: 'plugin sem módulo para o navegador (ou desligado)' });
    readFile(file).then(
      (data) => {
        if (res.headersSent || res.destroyed) return;
        res.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Content-Length': data.length,
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin',
        });
        res.end(req.method === 'HEAD' ? undefined : data);
      },
      () => send(res, 404, { error: 'plugin sem módulo para o navegador (ou desligado)' }),
    );
  };

  /** /p/:id/* — as rotas de um plugin: leitura como o resto do quadro; qualquer outro método, só a página local. */
  const pluginRoute = (req: IncomingMessage, res: ServerResponse, url: URL, rawId: string, rest: string, method: string, access: BoardAccess) => {
    const rule: BoardRule = method === 'GET' ? 'read' : 'page';
    if (!boardAllows(rule, access)) {
      req.resume();
      return denied(res, rule, access);
    }
    const id = decodeSegment(rawId);
    if (!id || !PLUGIN_ID.test(id)) {
      req.resume();
      return notFound(res);
    }
    const hasBody = BODY_METHODS.has(method);
    if (!hasBody) req.resume();
    (hasBody ? readJson(req) : Promise.resolve(undefined))
      .then((body) => plugins.route(id, { method, path: rest || '/', query: url.searchParams, body, remote: access.remote }))
      .then((r) => {
        if (!r) return notFound(res);
        const status = Number.isInteger(r.status) && r.status! >= 200 && r.status! <= 599 ? r.status! : 200;
        send(res, status, r.json ?? null);
      })
      .catch((err: unknown) => {
        if (err instanceof BoardError || err instanceof HttpError) return fail(req, res, err);
        deps.log.warn(`Quadro: a rota ${method} ${rest || '/'} do plugin ${id} falhou: ${errMsg(err)}`);
        send(res, 500, { error: `o plugin ${id} falhou ao responder (veja o log do servidor)` });
      });
  };

  const routes: BoardRoutes = (req, res, url, access) => {
    // HEAD é um GET sem corpo (o Node tira o corpo sozinho).
    const method = req.method === 'HEAD' ? 'GET' : (req.method ?? 'GET');
    const path = url.pathname;
    const tail = path === PREFIX ? '' : path.slice(PREFIX.length + 1).replace(/\/+$/, '');
    const segs = tail ? tail.split('/') : [];

    if (segs[0] === 'plugins' && segs.length === 3 && segs[2] === 'client.js') {
      req.resume();
      return clientFile(req, res, segs[1]!, method, access);
    }
    if (segs[0] === 'p' && segs.length >= 2) {
      return pluginRoute(req, res, url, segs[1]!, path.slice(`${PREFIX}/p/${segs[1]}`.length), method, access);
    }

    const route = compiled.find((r) => r.parts.length === segs.length && r.parts.every((p, i) => p === ':id' || p === segs[i]));
    if (!route) {
      req.resume();
      return notFound(res);
    }
    const handler = route.methods[method as Method];
    if (!handler) {
      req.resume();
      return notAllowed(res, Object.keys(route.methods));
    }
    if (!boardAllows(handler.rule, access)) {
      req.resume();
      return denied(res, handler.rule, access);
    }
    const idAt = route.parts.indexOf(':id');
    const id = idAt < 0 ? '' : decodeSegment(segs[idAt]!);
    if (id === undefined) {
      req.resume();
      return send(res, 400, { error: 'id inválido no endereço' });
    }
    if (!handler.body) req.resume();
    (handler.body ? readJson(req) : Promise.resolve(undefined))
      .then((body) => handler.run({ id, query: url.searchParams, body }))
      .then((out) => send(res, handler.status ?? 200, out))
      .catch((err: unknown) => fail(req, res, err, `${PREFIX}/${route.pattern}`));
  };

  return Object.assign(routes, {
    /** As rotas fixas e quem pode chamar cada uma (as dos plugins e o client.js ficam de fora). */
    list: (): BoardRouteInfo[] =>
      compiled.flatMap((r) => Object.entries(r.methods).map(([method, h]) => ({ method: method as Method, path: `/${r.pattern}`, rule: h.rule }))),
  });
}
