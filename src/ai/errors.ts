/**
 * Workers AI の失敗を分類する。
 *
 * 以前は e.name ("AiError") しか残していなかったので、予算切れなのか、モデルが無いのか、
 * タイムアウトなのかを区別できなかった。分類は **例外のメッセージに含まれる語** だけで決め、
 * 当てはまらなければ "unknown" とする (推測で分類しない)。
 *
 * 語の根拠: Workers AI の無料枠は 1 日 10,000 Neurons (wrangler.toml のコメント)。
 * 超過時のメッセージ文面は実物を取得できていないため、"neuron" / "allocation" / "quota" の
 * いずれかを含むものを予算超過とみなす。実物を見たら test/integrity.test.ts に加えること。
 */
export type AiFailureClass = "budget" | "rate-limit" | "timeout" | "model" | "input" | "bad-output" | "unknown";

const RULES: [AiFailureClass, RegExp][] = [
  ["budget", /neuron|allocation|quota|exceeded your/i],
  ["rate-limit", /\b429\b|rate.?limit|too many requests/i],
  ["timeout", /timed? ?out|timeout|deadline|AbortError/i],
  ["model", /no such model|model not found|unknown model|model .*not (available|supported)/i],
  ["input", /too long|context length|max(imum)? tokens|invalid input|payload too large/i],
];

/** ログや API に載せてよい形にする: 制御文字を除き、長さを切る */
export function sanitizeMessage(s: string, max = 160): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function classifyAiError(e: unknown): { class: AiFailureClass; name: string; message: string } {
  const name = e instanceof Error ? e.name : typeof e;
  const message = sanitizeMessage(e instanceof Error ? e.message : String(e));
  const hay = `${name} ${message}`;
  for (const [cls, re] of RULES) if (re.test(hay)) return { class: cls, name, message };
  return { class: "unknown", name, message };
}

const LABEL: Record<AiFailureClass, string> = {
  budget: "無料枠の上限",
  "rate-limit": "呼び出し頻度の制限",
  timeout: "タイムアウト",
  model: "モデルが使えない",
  input: "入力が大きすぎる・不正",
  "bad-output": "応答の形式が不正",
  unknown: "分類できない失敗",
};

/** 画面とログに出す一行 */
export function describeAiFailure(f: { class: AiFailureClass; name: string; message: string }): string {
  return `AI 呼び出しに失敗 [${f.class}: ${LABEL[f.class]}] ${f.name}${f.message ? ` — ${f.message}` : ""}`;
}
