import { describe, expect, it } from 'vitest';
import type { IrisAvatarMeta } from '../../../../shared/iris';
import { AVATAR_META_URL, AVATAR_MODEL_URL, avatarCacheKey, avatarClipUrl, fetchAvatarFile, fetchAvatarMeta, loadAvatarFiles, MemoryCache, readBody } from './files';
import { Avatar3dError } from './model';

const META: IrisAvatarMeta = { version: 'azure.vrm:100:1', format: 'vrm', name: 'azure.vrm', clips: ['idle_flying'], hologram: true, hologramOpacity: 0.5, breeze: 0.5 };

/** Uma Iris de mentira atrás do servidor: arquivos com etag, 304 com If-None-Match, e um interruptor de "fora do ar". */
function fakeIris(files: Record<string, { body: Uint8Array; etag: string }>, meta: IrisAvatarMeta = META) {
  const calls: { url: string; ifNoneMatch?: string }[] = [];
  const state = { offline: false, meta };
  const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
    const ifNoneMatch = (init?.headers as Record<string, string> | undefined)?.['If-None-Match'];
    calls.push({ url, ...(ifNoneMatch ? { ifNoneMatch } : {}) });
    if (state.offline) return new Response(JSON.stringify({ error: 'fora' }), { status: 503 });
    if (url === AVATAR_META_URL) return new Response(JSON.stringify(state.meta), { headers: { 'Content-Type': 'application/json' } });
    const f = files[url];
    if (!f) return new Response('{}', { status: 404 });
    if (ifNoneMatch === f.etag) return new Response(null, { status: 304, headers: { ETag: f.etag } });
    return new Response(f.body as BlobPart, { headers: { ETag: f.etag, 'Content-Length': String(f.body.length) } });
  };
  return { calls, state, fetchFn };
}

const bytes = (n: number, fill = 7) => new Uint8Array(n).fill(fill);

describe('Avatar 3D: cache por versão', () => {
  it('guarda pela versão e revalida com If-None-Match (304 = a cópia guardada)', async () => {
    const cache = new MemoryCache();
    const iris = fakeIris({ [AVATAR_MODEL_URL]: { body: bytes(1000), etag: '"1000-1"' } });
    const first = await fetchAvatarFile(cache, META.version, 'model', AVATAR_MODEL_URL, { fetchFn: iris.fetchFn });
    expect(first.length).toBe(1000);
    expect(await cache.match(avatarCacheKey(META.version, 'model'))).toBeTruthy();
    expect(iris.calls[0].ifNoneMatch).toBeUndefined();

    const second = await fetchAvatarFile(cache, META.version, 'model', AVATAR_MODEL_URL, { fetchFn: iris.fetchFn });
    expect(iris.calls[1].ifNoneMatch).toBe('"1000-1"');
    expect([...second]).toEqual([...first]);
  });

  it('versão nova: baixa sem If-None-Match e tira a antiga do cache', async () => {
    const cache = new MemoryCache();
    const iris = fakeIris({ [AVATAR_MODEL_URL]: { body: bytes(10, 1), etag: '"a"' }, [avatarClipUrl('idle_flying')]: { body: bytes(3), etag: '"c"' } });
    await loadAvatarFiles(cache, META, { fetchFn: iris.fetchFn });
    expect(await cache.match(avatarCacheKey(META.version, 'model'))).toBeTruthy();
    expect(await cache.match(avatarCacheKey(META.version, 'clip/idle_flying'))).toBeTruthy();

    const next = { ...META, version: 'azure.vrm:200:2' };
    const files = await loadAvatarFiles(cache, next, { fetchFn: iris.fetchFn });
    expect(files.clips.map((c) => c.name)).toEqual(['idle_flying']);
    const modelCalls = iris.calls.filter((c) => c.url === AVATAR_MODEL_URL);
    expect(modelCalls[1].ifNoneMatch).toBeUndefined();
    expect(await cache.match(avatarCacheKey(META.version, 'model'))).toBeUndefined();
    expect(await cache.match(avatarCacheKey(META.version, 'clip/idle_flying'))).toBeUndefined();
    expect(await cache.match(avatarCacheKey(next.version, 'model'))).toBeTruthy();
  });

  it('com a Iris fora do ar, usa a meta e os arquivos guardados; sem cópia, avisa', async () => {
    const cache = new MemoryCache();
    const iris = fakeIris({ [AVATAR_MODEL_URL]: { body: bytes(5), etag: '"m"' } });
    const fresh = await fetchAvatarMeta(cache, iris.fetchFn);
    expect(fresh).toEqual({ meta: META, stale: false });
    await fetchAvatarFile(cache, META.version, 'model', AVATAR_MODEL_URL, { fetchFn: iris.fetchFn });

    iris.state.offline = true;
    expect(await fetchAvatarMeta(cache, iris.fetchFn)).toEqual({ meta: META, stale: true });
    expect((await fetchAvatarFile(cache, META.version, 'model', AVATAR_MODEL_URL, { fetchFn: iris.fetchFn })).length).toBe(5);

    const empty = new MemoryCache();
    await expect(fetchAvatarMeta(empty, iris.fetchFn)).rejects.toMatchObject({ problem: 'offline' });
    await expect(fetchAvatarFile(empty, META.version, 'model', AVATAR_MODEL_URL, { fetchFn: iris.fetchFn })).rejects.toBeInstanceOf(Avatar3dError);
  });

  it('sem modelo (404) e erro de rede viram problemas com nome', async () => {
    const cache = new MemoryCache();
    const notFound = async () => new Response('{}', { status: 404 });
    await expect(fetchAvatarMeta(cache, notFound)).rejects.toMatchObject({ problem: 'missing' });
    const down = async (): Promise<Response> => {
      throw new TypeError('failed to fetch');
    };
    await expect(fetchAvatarMeta(cache, down)).rejects.toMatchObject({ problem: 'network' });
    await expect(fetchAvatarFile(cache, 'v', 'model', AVATAR_MODEL_URL, { fetchFn: down })).rejects.toMatchObject({ problem: 'network' });
  });

  it('um clipe que falha fica de fora; a meta é normalizada', async () => {
    const cache = new MemoryCache();
    const iris = fakeIris({ [AVATAR_MODEL_URL]: { body: bytes(4), etag: '"m"' } }, { ...META, clips: ['idle_flying', '../x', 'landing'] });
    const { meta } = await fetchAvatarMeta(cache, iris.fetchFn);
    expect(meta.clips).toEqual(['idle_flying', 'landing']);
    const files = await loadAvatarFiles(cache, meta, { fetchFn: iris.fetchFn });
    expect(files.model.length).toBe(4);
    expect(files.clips).toEqual([]);
  });

  it('o progresso do download segue o content-length', async () => {
    const seen: [number, number][] = [];
    const chunks = [bytes(3), bytes(4), bytes(3)];
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const ch of chunks) c.enqueue(ch);
        c.close();
      },
    });
    const data = await readBody(new Response(body, { headers: { 'Content-Length': '10' } }), (got, total) => seen.push([got, total]));
    expect(data.length).toBe(10);
    expect(seen).toEqual([
      [3, 10],
      [7, 10],
      [10, 10],
    ]);
  });
});
