// Fork (Iris): entrada pelo celular liberada pela Iris, no lugar do usuário e senha da porta remota (http/remote.ts).
//
// No app da Iris no celular, o toque no ícone do escritório pede à Iris (no próprio computador) que libere o IP daquele
// celular por 24 horas; a Iris manda a lista dos IPs liberados no estado dela (PUT /api/iris/state, `phonePasses`). Na
// porta remota, um IP liberado e dentro do prazo entra sem login; os outros veem um aviso para entrar pelo app da Iris
// (a tela de usuário e senha some). Vale só com a ponte da Iris ligada e fora do Docker: no Docker toda conexão chega
// com o endereço do gateway, e um IP liberado abriria a porta para a rede inteira.
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import type { IrisPhonePass } from '../../shared/iris';
import { getLocale, tr } from '../../shared/i18n';

/** O prazo mais longo aceito para um IP liberado (a Iris libera por 24 h; uma folga para relógios). */
export const PHONE_PASS_MAX_MS = 25 * 60 * 60 * 1000;
export const MAX_PHONE_PASSES = 20;

/** O endereço como o Node o entrega, sem o prefixo IPv4-mapeado ("::ffff:192.168.0.5" → "192.168.0.5"). */
export function normalizeIp(address: string | undefined): string | undefined {
  if (!address) return undefined;
  const ip = address.trim().toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '').replace(/%.*$/, '');
  return isIP(ip) ? ip : undefined;
}

/** Só endereços de rede local: um IP público nunca vira passe. */
export function isPrivateIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return /^f[cd][0-9a-f]{2}:/.test(ip) || /^fe[89ab][0-9a-f]:/.test(ip);
}

/** Um passe vindo da Iris: IP de rede local e prazo no futuro, nunca maior que PHONE_PASS_MAX_MS. */
export function parsePhonePass(raw: unknown, now: number): IrisPhonePass | undefined {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined;
  const ip = normalizeIp(typeof r?.ip === 'string' ? r.ip : undefined);
  const until = typeof r?.until === 'number' && Number.isFinite(r.until) ? Math.min(r.until, now + PHONE_PASS_MAX_MS) : 0;
  return ip && isPrivateIp(ip) && until > now ? { ip, until } : undefined;
}

/** Os IPs liberados pela Iris (a última lista que ela mandou). */
export class IrisPhonePasses {
  private passes: IrisPhonePass[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  set(raw: unknown): void {
    const now = this.now();
    const list = Array.isArray(raw) ? raw : [];
    this.passes = list
      .slice(0, MAX_PHONE_PASSES)
      .map((x) => parsePhonePass(x, now))
      .filter((p): p is IrisPhonePass => !!p);
  }

  /** O IP da conexão está liberado agora? */
  allows(req: IncomingMessage): boolean {
    const ip = normalizeIp(req.socket.remoteAddress);
    const now = this.now();
    return !!ip && this.passes.some((p) => p.ip === ip && p.until > now);
  }

  list(): IrisPhonePass[] {
    const now = this.now();
    return this.passes.filter((p) => p.until > now).map((p) => ({ ...p }));
  }
}

/** Texto nosso (tr) dentro do HTML: escapa o que o HTML interpretaria. */
function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** A tela de login da porta remota, no modo Iris: um aviso para entrar pelo app dela (e o certificado, se faltar). */
export function irisEntryPage(opts: { caDownload: boolean; caPath: string }): string {
  const ca = opts.caDownload
    ? `<p class="ca">${esc(tr('Primeira vez neste celular?'))} <a href="${opts.caPath}" download="habblaud-ca.crt">${esc(tr('Instale o certificado do Habblaud'))}</a> ${esc(tr('para tirar o aviso de segurança (confira a impressão digital que o npm run remote:setup mostrou).'))}</p>`
    : '';
  return `<!doctype html>
<html lang="${getLocale()}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${esc(tr('Habblaud · entre pelo app da Iris'))}</title>
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png">
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #14161f; color: #e8e6df;
         font: 16px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; padding: 16px; }
  main { width: 100%; max-width: 380px; background: #1e2130; border: 2px solid #3a3f58; border-radius: 10px; padding: 24px; }
  h1 { margin: 0 0 12px; font-size: 22px; color: #f4c95d; }
  p { margin: 0 0 14px; color: #c9cbd6; font-size: 14px; }
  p.muted, p.ca { color: #9aa0b8; font-size: 13px; }
  p.ca { margin: 18px 0 0; }
  a { color: #f4c95d; }
  button { width: 100%; margin-top: 6px; padding: 12px; font: inherit; font-weight: 700; color: #14161f; background: #f4c95d;
           border: 0; border-radius: 6px; cursor: pointer; }
</style>
</head>
<body>
<main>
  <h1>Habblaud</h1>
  <p>${esc(tr('Para abrir o escritório pelo celular, entre pelo app da Iris: toque no ícone do escritório (o prédio) no topo do app.'))}</p>
  <p class="muted">${esc(tr('O app libera este celular por 24 horas. Este aviso aparece quando a liberação venceu ou o celular mudou de endereço na rede.'))}</p>
  <button type="button" onclick="location.replace('/')">${esc(tr('Já toquei no app: tentar de novo'))}</button>
  ${ca}
</main>
</body>
</html>
`;
}
