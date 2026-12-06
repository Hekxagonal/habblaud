// Fork (Board): os segredos do quadro (hoje, o token e o cloudId do Jira). Ficam fora do board.json: no ambiente do
// processo ou no .env da pasta do Habblaud, nas chaves `BOARD_*`. O ambiente vale antes do arquivo. Só as chaves
// `BOARD_*` do .env são lidas (as outras são de quem abre o Habblaud, como a Iris), e nunca vão para o log nem para
// a página.
import { readFileSync, statSync } from 'node:fs';

export type SecretReader = (key: string) => string | undefined;

/** Lê as linhas `CHAVE=valor` de um .env (sem export, comentários com #, aspas simples ou duplas em volta). */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2]!;
    const q = value[0];
    if ((q === '"' || q === "'") && value.length >= 2 && value.endsWith(q)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '').trim();
    out[m[1]!] = value;
  }
  return out;
}

/**
 * Leitor das chaves `BOARD_*`: o ambiente primeiro, depois o .env (relido quando muda no disco, conferido no máximo a
 * cada 2 s). Sem arquivo, só o ambiente.
 */
export function createSecretReader(file: string | undefined, env: NodeJS.ProcessEnv = process.env, now: () => number = Date.now): SecretReader {
  let values: Record<string, string> = {};
  let mtime = -1;
  let checkedAt = -Infinity;
  const refresh = () => {
    if (!file || now() - checkedAt < 2000) return;
    checkedAt = now();
    let m = 0;
    try {
      m = statSync(file).mtimeMs;
    } catch {
      m = 0;
    }
    if (m === mtime) return;
    mtime = m;
    values = {};
    if (!m) return;
    try {
      for (const [k, v] of Object.entries(parseEnvFile(readFileSync(file, 'utf8')))) if (k.startsWith('BOARD_')) values[k] = v;
    } catch {
      values = {};
    }
  };
  return (key) => {
    if (!key.startsWith('BOARD_')) return undefined;
    const fromEnv = env[key];
    if (fromEnv) return fromEnv;
    refresh();
    return values[key] || undefined;
  };
}
