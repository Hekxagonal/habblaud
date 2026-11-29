// Rotas da ponte com a Iris (/api/iris/*). Quem chama a trava "só pelo próprio computador" é o http/app.ts; aqui só
// método e corpo. Ver docs/iris.md.
//
//   PUT    /api/iris/state      (Iris)    IrisStatePush            -> {ok, protocol}
//   DELETE /api/iris/state      (Iris)    a Iris fechou            -> {ok}
//   POST   /api/iris/say        (Iris)    IrisSayPush              -> 201 IrisLine
//   POST   /api/iris/messages   (página)  {text}                   -> 202 IrisLine (entregue ao callback da Iris)
//   POST   /api/iris/open-chat  (página)  {mode}                   -> {ok, mode} (a Iris abre a janela de chat)
//   POST   /api/iris/answer     (página)  IrisAnswerPush           -> {ok} (resposta a uma pergunta da Iris; 409 se já respondida)
//   GET    /api/iris            (todos)   IrisInfo | {online:false}
//   GET    /api/iris/profile    (todos)   IrisProfile (conversas, sessões abertas, linha do tempo) | 404
//   GET    /api/iris/avatar     (todos)   IrisAvatarMeta (repassado da Iris)
//   GET    /api/iris/avatar/model e /api/iris/avatar/clip/<nome>   os arquivos GLB/VRM (repassados, com etag)
import type { IncomingMessage, ServerResponse } from 'node:http';
import { HttpError, readJson, sendJson } from '../http/app';
import { IrisError, type IrisBridge } from './bridge';

export function createIrisRoutes(bridge: IrisBridge): (req: IncomingMessage, res: ServerResponse, path: string) => void {
  const fail = (res: ServerResponse, err: unknown) => {
    const status = err instanceof IrisError || err instanceof HttpError ? err.status : 500;
    sendJson(res, status, { error: err instanceof Error ? err.message : String(err) });
  };
  const only = (res: ServerResponse, allow: string) => {
    res.setHeader('Allow', allow);
    sendJson(res, 405, { error: 'método não permitido' });
  };

  return (req, res, path) => {
    const method = req.method ?? 'GET';
    if (path === '/api/iris') {
      if (method !== 'GET') return only(res, 'GET');
      return sendJson(res, 200, bridge.info() ?? { online: false });
    }
    if (path === '/api/iris/profile') {
      if (method !== 'GET') return only(res, 'GET');
      const profile = bridge.profile();
      return profile ? sendJson(res, 200, profile) : sendJson(res, 404, { error: 'a Iris ainda não ligou' });
    }
    if (path === '/api/iris/avatar' || path.startsWith('/api/iris/avatar/')) {
      if (method !== 'GET') return only(res, 'GET');
      const tag = req.headers['if-none-match'];
      bridge
        .avatar(path.slice('/api/iris/avatar'.length), typeof tag === 'string' ? tag : undefined)
        .then((r) => {
          if (r.status === 304) {
            res.writeHead(304, r.etag ? { ETag: r.etag } : {});
            return res.end();
          }
          if (/json/.test(r.type)) {
            // A Iris responde {ok, ...}: tira o `ok` e devolve o resto (ou o erro dela com o mesmo status).
            const body = JSON.parse(r.body.toString('utf8')) as Record<string, unknown>;
            const { ok: _ok, ...rest } = body;
            return sendJson(res, r.status, r.status === 200 ? rest : { error: body.error ?? 'erro na Iris' });
          }
          res.writeHead(r.status, {
            'Content-Type': r.type,
            'Content-Length': r.body.length,
            'Cache-Control': 'no-cache',
            'X-Content-Type-Options': 'nosniff',
            'Cross-Origin-Resource-Policy': 'same-origin',
            ...(r.etag ? { ETag: r.etag } : {}),
          });
          res.end(r.body);
        })
        .catch((err) => fail(res, err));
      return;
    }
    if (path === '/api/iris/open-chat') {
      if (method !== 'POST') return only(res, 'POST');
      readJson(req)
        .then((body) => bridge.openChat(body))
        .then((r) => sendJson(res, 200, r))
        .catch((err) => fail(res, err));
      return;
    }
    if (path === '/api/iris/answer') {
      if (method !== 'POST') return only(res, 'POST');
      readJson(req)
        .then((body) => bridge.answer(body))
        .then((r) => sendJson(res, 200, r))
        .catch((err) => fail(res, err));
      return;
    }
    if (path === '/api/iris/state') {
      if (method === 'DELETE') {
        req.resume();
        bridge.goodbye();
        return sendJson(res, 200, { ok: true });
      }
      if (method !== 'PUT') return only(res, 'PUT, DELETE');
      readJson(req)
        .then((body) => sendJson(res, 200, bridge.setState(body)))
        .catch((err) => fail(res, err));
      return;
    }
    if (path === '/api/iris/say') {
      if (method !== 'POST') return only(res, 'POST');
      readJson(req)
        .then((body) => sendJson(res, 201, bridge.say(body)))
        .catch((err) => fail(res, err));
      return;
    }
    if (path === '/api/iris/messages') {
      if (method !== 'POST') return only(res, 'POST');
      readJson(req)
        .then((body) => bridge.message(body))
        .then((line) => sendJson(res, line.delivery === 'failed' ? 502 : 202, line))
        .catch((err) => fail(res, err));
      return;
    }
    sendJson(res, 404, { error: 'rota desconhecida' });
  };
}
