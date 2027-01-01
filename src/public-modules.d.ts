/** 画面と共有する素の JS (public/*.mjs)。型は使う分だけここに書く */
declare module "*/question.mjs" {
  export const QUESTIONS: string[];
  export function makeQuestion(seed: number, data: any, words: any): { seed: number; text: string; facts: { source: string; text: string; url: string }[] };
}
declare module "*/star.mjs" {
  type Shape = { radius: number[]; twist: number };
  export function starShape(seed: number): Shape;
  export function between(a: Shape, b: Shape, t: number): Shape;
  export function starPath(shape: Shape): string;
}
