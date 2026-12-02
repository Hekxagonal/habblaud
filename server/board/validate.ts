// Fork (Board): conferência do corpo JSON das rotas do quadro (no lugar do zod do My Workflow). Cada leitor devolve o
// valor já limpo ou lança BoardError 400 dizendo qual campo está errado. Campos desconhecidos são ignorados.
import { BoardError, isObj } from './ctx';

export interface TextRule {
  /** Mínimo de caracteres depois de aparar (padrão 1). */
  min?: number;
  max?: number;
  /** Tira os espaços das pontas (padrão true). */
  trim?: boolean;
}

// Data e hora ISO com fuso ("Z" ou "+03:00"); os segundos podem faltar.
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

export interface BodyReader {
  fail(message: string): never;
  /** O campo veio (null conta como vindo). */
  has(key: string): boolean;
  text(key: string, rule?: TextRule): string;
  /** undefined se não veio. Com `nullable`, null passa como null; com `nullish`, null vira undefined. */
  optText(key: string, rule?: TextRule & { nullable?: boolean; nullish?: boolean }): string | null | undefined;
  oneOf<T extends string>(key: string, values: readonly T[]): T;
  optOneOf<T extends string>(key: string, values: readonly T[]): T | undefined;
  optBool(key: string): boolean | undefined;
  optIsoDate(key: string): string | undefined;
  isoDate(key: string): string;
  textList(key: string, rule: { minItems?: number; maxItems: number; min?: number; max?: number }): string[];
}

/**
 * Lê o corpo de uma rota. `extra` vai junto no erro: as rotas que a Iris chama respondem {ok: false, error}, então
 * passam {ok: false}.
 */
export function readBody(raw: unknown, extra?: Record<string, unknown>): BodyReader {
  const fail = (message: string): never => {
    throw new BoardError(400, message, extra);
  };
  if (!isObj(raw)) fail('corpo inválido: mande um objeto JSON');
  const body = raw as Record<string, unknown>;

  const checkText = (key: string, value: unknown, rule: TextRule): string => {
    if (typeof value !== 'string') return fail(`${key}: tem que ser um texto`);
    const text = rule.trim === false ? value : value.trim();
    const min = rule.min ?? 1;
    if (text.length < min) return fail(min === 1 ? `${key}: não pode ficar vazio` : `${key}: no mínimo ${min} caracteres`);
    if (rule.max !== undefined && text.length > rule.max) return fail(`${key}: no máximo ${rule.max} caracteres`);
    return text;
  };
  const checkOneOf = <T extends string>(key: string, value: unknown, values: readonly T[]): T => {
    if (typeof value !== 'string' || !(values as readonly string[]).includes(value)) return fail(`${key}: tem que ser um de ${values.join(', ')}`);
    return value as T;
  };
  const checkIsoDate = (key: string, value: unknown): string => {
    if (typeof value !== 'string' || !ISO_DATETIME.test(value) || Number.isNaN(Date.parse(value))) {
      return fail(`${key}: tem que ser data e hora ISO com fuso (ex.: 2026-01-31T12:00:00Z)`);
    }
    return value;
  };

  return {
    fail,
    has: (key) => body[key] !== undefined,
    text: (key, rule = {}) => checkText(key, body[key], rule),
    optText: (key, rule = {}) => {
      const value = body[key];
      if (value === undefined) return undefined;
      if (value === null) {
        if (rule.nullish) return undefined;
        if (rule.nullable) return null;
      }
      return checkText(key, value, rule);
    },
    oneOf: (key, values) => checkOneOf(key, body[key], values),
    optOneOf: (key, values) => (body[key] === undefined ? undefined : checkOneOf(key, body[key], values)),
    optBool: (key) => {
      const value = body[key];
      if (value === undefined) return undefined;
      if (typeof value !== 'boolean') return fail(`${key}: tem que ser true ou false`);
      return value;
    },
    optIsoDate: (key) => (body[key] === undefined ? undefined : checkIsoDate(key, body[key])),
    isoDate: (key) => checkIsoDate(key, body[key]),
    textList: (key, rule) => {
      const value = body[key];
      if (!Array.isArray(value)) return fail(`${key}: tem que ser uma lista`);
      if (value.length < (rule.minItems ?? 0)) return fail(`${key}: no mínimo ${rule.minItems} item(ns)`);
      if (value.length > rule.maxItems) return fail(`${key}: no máximo ${rule.maxItems} itens`);
      return value.map((item, i) => checkText(`${key}[${i}]`, item, { min: rule.min, max: rule.max, trim: false }));
    },
  };
}
