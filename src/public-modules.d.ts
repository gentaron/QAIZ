/** 画面と共有する素の JS (public/*.mjs)。型は使う分だけここに書く */
declare module "*/question.mjs" {
  type Gene = { tag: string; noun: string; fact: string; src: string; q: string; on: string; counter: string };
  type Words = (text: string) => string;
  export const GENES: Record<string, Gene>;
  export const GENE_IDS: string[];
  export const TAGS: Record<string, string>;
  export const TEXTS: string[];
  export function cleanTheme(v: unknown): string;
  export function express(genes: string[], theme: unknown, text: Words): { genes: string[]; theme: string; fact: string; src: string; text: string; counter: string };
  export function kinship(x: { genes: string[]; theme: string }, y: { genes: string[]; theme: string }): { weight: number; why: string };
  export function mine(data: any): { looked: number; found: { kind: string; a: any; b?: any; n: Record<string, number> }[] };
  export function numberQuestion(seed: number, data: any, words: any): { kind: string; looked: number; text: string; counter: string; facts: { source: string; text: string; url: string }[] } | null;
}
declare module "*/star.mjs" {
  type Shape = { radius: number[]; twist: number };
  export const CLEAR: number;
  export function dice(seed: number): () => number;
  export function look(shape: Shape): Float64Array;
  export function apart(a: Float64Array, b: Float64Array): number;
  export function freshStar(seed: number, kept: Float64Array[]): number;
  export function starShape(seed: number): Shape;
  export function between(a: Shape, b: Shape, t: number): Shape;
  export function starPath(shape: Shape): string;
}
