// Rotas da ponte com a Iris (/api/iris/*). Quem chama a trava "só pelo próprio computador" é o http/app.ts; aqui só
// método e corpo. Ver docs/iris.md.
//
//   PUT    /api/iris/state      (Iris)    IrisStatePush            -> {ok, protocol}
//   DELETE /api/iris/state      (Iris)    a Iris fechou            -> {ok}
//   POST   /api/iris/say        (Iris)    IrisSayPush              -> 201 IrisLine
//   POST   /api/iris/messages   (página)  {text}                   -> 202 IrisLine (entregue ao callback da Iris)
//   GET    /api/iris            (todos)   IrisInfo | {online:false}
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
