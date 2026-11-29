// Fork (Iris): os arquivos do Avatar 3D (GET /api/iris/avatar, /avatar/model e /avatar/clip/<nome>, que o servidor do
// Habblaud repassa da Iris). A cópia fica na Cache API com a chave pela versão do modelo e é revalidada por ETag
// (If-None-Match -> 304), como o visualizador do celular da Iris (assistent-iris, src/mobile/avatar.ts, fetchModel).
// Sem `caches` (página fora de um contexto seguro, navegador antigo), a cópia fica só na memória da página.
// Com a Iris fora do ar, a última meta e os arquivos guardados ainda servem (ela aparece parada e apagada).
// Sem three nem DOM: testado em files.test.ts.
import type { IrisAvatarMeta } from '../../../../shared/iris';
import { Avatar3dError, problemFromStatus } from './model';

export const AVATAR_META_URL = '/api/iris/avatar';
export const AVATAR_MODEL_URL = '/api/iris/avatar/model';
export const avatarClipUrl = (name: string): string => `/api/iris/avatar/clip/${encodeURIComponent(name)}`;

/** Nome do cache na Cache API. */
export const AVATAR_CACHE = 'habblaud-iris-avatar';
const PREFIX = '/__iris-avatar/';
const META_KEY = `${PREFIX}meta`;

/** Chave de um arquivo guardado: muda com a versão do modelo. */
export const avatarCacheKey = (version: string, file: string): string => `${PREFIX}v/${encodeURIComponent(version)}/${file}`;

/** O pedaço da Cache API que é usado (a de verdade ou a da memória). */
export interface CacheLike {
  match(key: string): Promise<Response | undefined>;
  put(key: string, res: Response): Promise<void>;
  delete(key: string): Promise<boolean>;
  keys(): Promise<readonly { url: string }[]>;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** A cópia na memória (sem Cache API): vale enquanto a página estiver aberta. */
export class MemoryCache implements CacheLike {
  private items = new Map<string, { body: Uint8Array; headers: [string, string][] }>();

  async match(key: string): Promise<Response | undefined> {
    const it = this.items.get(key);
    return it ? new Response(it.body.slice() as BlobPart, { headers: it.headers }) : undefined;
  }

  async put(key: string, res: Response): Promise<void> {
    this.items.set(key, { body: new Uint8Array(await res.arrayBuffer()), headers: [...res.headers.entries()] });
  }

  async delete(key: string): Promise<boolean> {
    return this.items.delete(key);
  }

  async keys(): Promise<readonly { url: string }[]> {
    return [...this.items.keys()].map((url) => ({ url }));
  }
}

let memory: MemoryCache | null = null;

/** O cache do Avatar 3D: o da Cache API quando existe; senão, o da memória. */
export async function openAvatarCache(): Promise<CacheLike> {
  if (typeof caches !== 'undefined') {
    try {
      return await caches.open(AVATAR_CACHE);
    } catch {
      // Cache API bloqueada (ex.: armazenamento desligado): cai na memória.
    }
  }
  return (memory ??= new MemoryCache());
}

const pathOf = (url: string): string => {
  try {
    return decodeURIComponent(new URL(url, 'http://x').pathname);
  } catch {
    return url;
  }
};

function isMeta(raw: unknown): raw is IrisAvatarMeta {
  const m = raw as IrisAvatarMeta | null;
  return !!m && typeof m === 'object' && typeof m.version === 'string' && !!m.version && (m.format === 'vrm' || m.format === 'glb');
}

/** Normaliza a meta vinda da Iris (campos que faltam ganham o padrão do desktop). */
export function sanitizeMeta(m: IrisAvatarMeta): IrisAvatarMeta {
  return {
    version: m.version,
    format: m.format,
    name: typeof m.name === 'string' ? m.name : '',
    clips: Array.isArray(m.clips) ? m.clips.filter((c): c is string => typeof c === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(c)) : [],
    hologram: m.hologram !== false,
    hologramOpacity: typeof m.hologramOpacity === 'number' && Number.isFinite(m.hologramOpacity) ? m.hologramOpacity : 0.5,
    breeze: typeof m.breeze === 'number' && Number.isFinite(m.breeze) ? m.breeze : 0.5,
  };
}

/**
 * GET /api/iris/avatar. Com a Iris fora do ar (503) ou sem rede, devolve a última meta guardada (`stale`), se houver;
 * senão, lança Avatar3dError com o problema.
 */
export async function fetchAvatarMeta(cache: CacheLike, fetchFn: FetchLike = fetch): Promise<{ meta: IrisAvatarMeta; stale: boolean }> {
  const kept = async (): Promise<IrisAvatarMeta | null> => {
    try {
      const raw = await (await cache.match(META_KEY))?.json();
      return isMeta(raw) ? sanitizeMeta(raw) : null;
    } catch {
      return null;
    }
  };
  let res: Response;
  try {
    res = await fetchFn(AVATAR_META_URL, { headers: { Accept: 'application/json' }, cache: 'no-store' });
  } catch (err) {
    const old = await kept();
    if (old) return { meta: old, stale: true };
    throw new Avatar3dError('network', String(err));
  }
  if (!res.ok) {
    const problem = problemFromStatus(res.status);
    const old = problem === 'offline' || res.status >= 500 ? await kept() : null;
    if (old) return { meta: old, stale: true };
    throw new Avatar3dError(problem, `HTTP ${res.status}`);
  }
  const raw: unknown = await res.json().catch(() => null);
  if (!isMeta(raw)) throw new Avatar3dError('broken', 'meta inválida');
  const meta = sanitizeMeta(raw);
  await cache.put(META_KEY, new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } })).catch(() => undefined);
  return { meta, stale: false };
}

/** Lê o corpo aos pedaços, avisando o progresso pelo content-length (o modelo tem dezenas de MB). */
export async function readBody(res: Response, onProgress?: (got: number, total: number) => void): Promise<Uint8Array> {
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body) {
    const data = new Uint8Array(await res.arrayBuffer());
    onProgress?.(data.length, total || data.length);
    return data;
  }
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onProgress?.(got, total);
  }
  const data = new Uint8Array(got);
  let at = 0;
  for (const part of parts) {
    data.set(part, at);
    at += part.length;
  }
  return data;
}

/**
 * Um arquivo do modelo: a cópia guardada quando a Iris diz que não mudou (304), ou quando ela está fora do ar; senão,
 * o arquivo novo, que passa a ser a cópia daquela versão.
 */
export async function fetchAvatarFile(
  cache: CacheLike,
  version: string,
  file: string,
  url: string,
  opts: { fetchFn?: FetchLike; onProgress?: (got: number, total: number) => void } = {},
): Promise<Uint8Array> {
  const fetchFn = opts.fetchFn ?? fetch;
  const key = avatarCacheKey(version, file);
  const kept = await cache.match(key).catch(() => undefined);
  const tag = kept?.headers.get('etag');
  const fromKept = async () => new Uint8Array(await kept!.arrayBuffer());
  let res: Response;
  try {
    res = await fetchFn(url, { headers: tag ? { 'If-None-Match': tag } : {}, cache: 'no-store' });
  } catch (err) {
    if (kept) return fromKept();
    throw new Avatar3dError('network', String(err));
  }
  if (res.status === 304 && kept) return fromKept();
  if (!res.ok) {
    if (kept && res.status >= 500) return fromKept();
    throw new Avatar3dError(problemFromStatus(res.status), `HTTP ${res.status}`);
  }
  const data = await readBody(res, opts.onProgress);
  const headers = new Headers({ 'Content-Type': res.headers.get('content-type') ?? 'application/octet-stream' });
  const etag = res.headers.get('etag');
  if (etag) headers.set('ETag', etag);
  await cache.put(key, new Response(data as BlobPart, { headers })).catch(() => undefined);
  return data;
}

/** Tira do cache os arquivos de outras versões (cada modelo tem dezenas de MB; trocar não pode empilhá-los). */
export async function pruneAvatarCache(cache: CacheLike, version: string): Promise<number> {
  const keep = avatarCacheKey(version, '');
  let removed = 0;
  try {
    for (const req of await cache.keys()) {
      const path = pathOf(req.url);
      if (path === META_KEY || !path.startsWith(PREFIX)) continue;
      if (!path.startsWith(pathOf(keep))) {
        await cache.delete(req.url);
        removed++;
      }
    }
  } catch {
    // Sem como listar: fica o que está.
  }
  return removed;
}

export interface AvatarFiles {
  model: Uint8Array;
  clips: { name: string; data: Uint8Array }[];
}

/** O modelo e os clipes da meta. Um clipe que falha só fica de fora (ela usa o que tem, como no celular). */
export async function loadAvatarFiles(
  cache: CacheLike,
  meta: IrisAvatarMeta,
  opts: { fetchFn?: FetchLike; onProgress?: (got: number, total: number) => void } = {},
): Promise<AvatarFiles> {
  const [model, ...clips] = await Promise.all([
    fetchAvatarFile(cache, meta.version, 'model', AVATAR_MODEL_URL, opts),
    ...meta.clips.map((name) =>
      fetchAvatarFile(cache, meta.version, `clip/${name}`, avatarClipUrl(name), { fetchFn: opts.fetchFn })
        .then((data) => ({ name, data }))
        .catch(() => null),
    ),
  ]);
  await pruneAvatarCache(cache, meta.version);
  return { model: model as Uint8Array, clips: (clips as ({ name: string; data: Uint8Array } | null)[]).filter((c): c is { name: string; data: Uint8Array } => !!c) };
}
