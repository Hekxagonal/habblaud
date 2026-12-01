// Fork (Iris): a entrada pelo celular liberada pela Iris (phone-pass.ts) e o seu gancho na porta remota (http/remote.ts).
import http, { type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { setQuiet } from '../log';
import { hashPassword, parsePasswordHash } from '../remote/password';
import { createRemoteGate, RemoteSessions } from '../http/remote';
import { IrisBridge } from './bridge';
import { IrisPhonePasses, irisEntryPage, normalizeIp, parsePhonePass, PHONE_PASS_MAX_MS } from './phone-pass';

setQuiet(true);

const HOUR = 60 * 60 * 1000;
const T0 = 1_800_000_000_000;
const req = (remoteAddress: string) => ({ socket: { remoteAddress } }) as unknown as IncomingMessage;

describe('phone-pass', () => {
  it('normaliza o IP e só aceita rede local com prazo no futuro, limitado a 25 h', () => {
    expect(normalizeIp('::ffff:192.168.1.20')).toBe('192.168.1.20');
    expect(normalizeIp('fe80::1%wlan0')).toBe('fe80::1');
    expect(normalizeIp('não é ip')).toBeUndefined();
    expect(parsePhonePass({ ip: '192.168.1.20', until: T0 + HOUR }, T0)).toEqual({ ip: '192.168.1.20', until: T0 + HOUR });
    expect(parsePhonePass({ ip: '8.8.8.8', until: T0 + HOUR }, T0)).toBeUndefined();
    expect(parsePhonePass({ ip: '127.0.0.1', until: T0 + HOUR }, T0)).toBeUndefined();
    expect(parsePhonePass({ ip: '10.0.0.5', until: T0 - 1 }, T0)).toBeUndefined();
    expect(parsePhonePass({ ip: '10.0.0.5', until: T0 + 100 * HOUR }, T0)?.until).toBe(T0 + PHONE_PASS_MAX_MS);
  });

  it('libera o IP só até o prazo', () => {
    let now = T0;
    const passes = new IrisPhonePasses(() => now);
    passes.set([{ ip: '192.168.1.20', until: T0 + 24 * HOUR }, { ip: '1.2.3.4', until: T0 + HOUR }, 'lixo']);
    expect(passes.list()).toEqual([{ ip: '192.168.1.20', until: T0 + 24 * HOUR }]);
    expect(passes.allows(req('::ffff:192.168.1.20'))).toBe(true);
    expect(passes.allows(req('192.168.1.21'))).toBe(false);
    now = T0 + 24 * HOUR;
    expect(passes.allows(req('192.168.1.20'))).toBe(false);
  });

  it('a Iris manda os IPs no estado dela; sem o campo, a lista fica como estava', () => {
    const bridge = new IrisBridge({ onChange: () => {}, now: () => T0 });
    bridge.setState({ protocol: 1, phonePasses: [{ ip: '192.168.1.20', until: T0 + HOUR }] });
    expect(bridge.phonePasses.allows(req('192.168.1.20'))).toBe(true);
    bridge.setState({ protocol: 1 });
    expect(bridge.phonePasses.allows(req('192.168.1.20'))).toBe(true);
    bridge.setState({ protocol: 1, phonePasses: [] });
    expect(bridge.phonePasses.allows(req('192.168.1.20'))).toBe(false);
  });
});

describe('porta remota com a entrada pela Iris', () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (closers.length) await closers.pop()!();
  });

  async function serve(allowed: () => boolean): Promise<string> {
    const hashText = await hashPassword('correct horse battery', 10);
    const cfg = { user: 'ana', passwordHash: parsePasswordHash(hashText)!, passwordHashText: hashText };
    const gate = createRemoteGate({
      config: cfg,
      sessions: new RemoteSessions(Buffer.alloc(32, 7), cfg),
      secure: false,
      irisPass: { allows: allowed, page: (caDownload) => irisEntryPage({ caDownload, caPath: '/remote/ca.crt' }) },
    });
    const server = http.createServer((rq, rs) => {
      if (!gate(rq, rs, new URL(rq.url ?? '/', 'http://x'))) {
        rs.writeHead(200, { 'Content-Type': 'text/plain' });
        rs.end('escritório');
      }
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    closers.push(() => new Promise<void>((ok) => server.close(() => ok())));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it('o IP liberado entra direto; os outros veem o aviso, e usuário e senha não abrem a porta', async () => {
    let allowed = false;
    const base = await serve(() => allowed);
    const home = await fetch(`${base}/`, { redirect: 'manual' });
    expect(home.status).toBe(302);
    expect(home.headers.get('location')).toBe('/login');
    const login = await (await fetch(`${base}/login`)).text();
    expect(login).toContain('app da Iris');
    expect(login).not.toContain('type="password"');
    expect((await fetch(`${base}/api/state`)).status).toBe(401);
    const tryPassword = await fetch(`${base}/api/remote/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: 'ana', password: 'correct horse battery' }),
    });
    expect(tryPassword.status).toBe(403);

    allowed = true;
    expect(await (await fetch(`${base}/`)).text()).toBe('escritório');
    expect((await fetch(`${base}/login`, { redirect: 'manual' })).status).toBe(302);
  });
});
