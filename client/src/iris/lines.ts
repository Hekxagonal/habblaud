// Fork (Iris): as falas curtas da Iris quando está à toa (passeios e rodas), no tom de uma assistente simpática. As
// rodas (world/social/social.ts) falam com as frases de todo mundo; `irisVoice` troca as genéricas (convite, aceite,
// assunto do papo, reação) por uma dela e deixa as da roda (gol, ponto, empate...) como estão. Puro.
import { tr } from '../../../shared/i18n';
import * as L from '../world/social/lines';
import { CATCHPHRASES } from '../world/social/persona';

export type IrisPool = readonly string[];

export const IRIS_LINES = {
  invite: [tr('Uma pausa rapidinha? ☕'), tr('Posso fazer companhia? 😊'), tr('Bora esticar as pernas?'), tr('Tudo certo por aí?')],
  accept: [tr('Claro! 😊'), tr('Adoraria!'), tr('Vamos!'), tr('Só um minutinho… pronto!')],
  chat: [
    tr('Os agentes estão a todo vapor hoje ✨'),
    tr('Já conferi os cards do dia ✅'),
    tr('Se precisar, é só me chamar 💜'),
    tr('Anotei tudo, pode deixar 📝'),
    tr('Ninguém esqueceu de beber água? 💧'),
    tr('Hoje tá produtivo, hein!'),
    tr('Adoro ver o escritório cheio 😊'),
    tr('Uma pausa ajuda a pensar melhor'),
  ],
  react: [tr('Que legal!'), tr('Haha, adorei!'), tr('Sério? 😮'), tr('Faz todo sentido!'), tr('Que bom!')],
  /** Ao chegar em cada passeio sozinha (nem sempre fala). */
  coffee: [tr('Um cafezinho pra recarregar ☕'), tr('Café fresquinho ☕')],
  water: [tr('Hidratação em dia 💧'), tr('Um copinho d’água 💧')],
  snack: [tr('Só um lanchinho 🍪'), tr('Hmm, biscoito 🍪')],
  lounge: [tr('Um minutinho de pausa 🛋️'), tr('Que sofá confortável!')],
  mirror: [tr('Headset no lugar ✨'), tr('Pronta pro próximo recado ✨')],
  window: [tr('Que vista! 🌆'), tr('Dia bonito lá fora')],
  shelf: [tr('Esse livro parece bom 📚')],
  arcade: [tr('Só uma partidinha 👾')],
  back: [tr('De volta ao balcão! 💜'), tr('Recepção aberta 😊')],
  /** Nos quadros de cards (iris/boards.ts): pregando, tirando, anotando, arrumando o da recepção. */
  pin: [tr('Card novo no quadro 📌'), tr('Pregando o card 📌')],
  unpin: [tr('Card pronto, tirando do quadro ✅'), tr('Esse já foi ✅')],
  note: [tr('Anotando no card 📝'), tr('Nota nova no card 📝')],
  tidy: [tr('Quadro em dia 📋'), tr('Atualizando o quadro 📋')],
} satisfies Record<string, IrisPool>;

export type IrisSolo = 'coffee' | 'water' | 'snack' | 'lounge' | 'mirror' | 'window' | 'shelf' | 'arcade';

type Kind = 'invite' | 'accept' | 'chat' | 'react';

/** Molde de uma frase com campos ({nome}, {sala}...) em expressão (qualquer valor no lugar do campo). */
function matcher(template: string): RegExp {
  const parts = template.split(/\{(?:nome|sala|v|a|b)\}/);
  return new RegExp(`^${parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+')}$`, 's');
}

let table: { exact: Map<string, Kind>; patterns: [RegExp, Kind][] } | null = null;

/** As frases genéricas das rodas, por tipo (montado na primeira vez: as frases já traduzidas). */
function lineTable(): { exact: Map<string, Kind>; patterns: [RegExp, Kind][] } {
  if (table) return table;
  const exact = new Map<string, Kind>();
  const patterns: [RegExp, Kind][] = [];
  const add = (pool: readonly string[], kind: Kind) => {
    for (const s of pool) {
      if (/\{\w+\}/.test(s)) patterns.push([matcher(s), kind]);
      else if (!exact.has(s)) exact.set(s, kind);
    }
  };
  const I = L.INVITE;
  for (const pool of [I.tv, I.futebol, I.novela, I.desenho, I.kitchen, I.kitchenGossip, I.talk, I.mirror]) add(pool, 'invite');
  for (const pool of [L.ACCEPT, L.ACCEPT_BET, L.ACCEPT_BROKE, L.ACCEPT_SLEEPY, L.ACCEPT_SHELL, L.ACCEPT_STINGY]) add(pool, 'accept');
  const C = L.CHAT;
  for (const pool of [C.fofoca, C.work, C.cafeina, C.piadas, C.esporte, C.series, C.games, C.leitura, C.calma, C.apostas, C.economia, C.generic]) add(pool, 'chat');
  add(CATCHPHRASES, 'chat');
  add(C.react, 'react');
  table = { exact, patterns };
  return table;
}

function kindOf(text: string): Kind | null {
  const t = lineTable();
  const hit = t.exact.get(text);
  if (hit) return hit;
  for (const [re, kind] of t.patterns) if (re.test(text)) return kind;
  return null;
}

/** Sorteia uma fala do conjunto, evitando repetir `avoid`. */
export function pickLine(pool: IrisPool, rng: () => number, avoid?: string): string {
  const start = Math.floor(rng() * pool.length);
  for (let i = 0; i < pool.length; i++) {
    const s = pool[(start + i) % pool.length];
    if (s !== avoid || pool.length === 1) return s;
  }
  return pool[0];
}

/**
 * A fala que a Iris diz no lugar de `text` (uma frase genérica das rodas vira uma dela; as da roda — gol, ponto,
 * empate — ficam como estão).
 */
export function irisVoice(text: string, rng: () => number): string {
  const kind = kindOf(text);
  return kind ? pickLine(IRIS_LINES[kind], rng, text) : text;
}
