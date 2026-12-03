/**
 * public/_headers の CSP を、public/*.html のインライン <script> から作り直す。
 *
 *   node scripts/update-csp.ts          # 書き換える
 *   node scripts/update-csp.ts --check  # 食い違いがあれば終了コード 1 (test/security-headers.test.ts も同じ検査をする)
 *
 * script-src に 'unsafe-inline' を入れない代わりに、インラインスクリプトの sha256 を列挙する。
 * index.html のインラインスクリプトを 1 文字でも変えたら、これを走らせないと画面が真っ白になる
 * (ブラウザが実行を拒否する)。だからテストで食い違いを落とす。
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PUBLIC = join(import.meta.dirname, "..", "public");
const HEADERS = join(PUBLIC, "_headers");

/** src 属性の無い <script> の中身 (ブラウザがハッシュを取るのと同じ、タグの間の生の文字列) */
export function inlineScripts(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
    if (/\ssrc\s*=/i.test(m[1] ?? "")) continue;
    out.push(m[2]);
  }
  return out;
}

/** dir の下の .html を、サブディレクトリも含めて全部 (配信されるのは public/ の全体) */
export function htmlFiles(dir = PUBLIC): string[] {
  const out: string[] = [];
  for (const n of readdirSync(dir).sort()) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out.push(...htmlFiles(p));
    else if (n.endsWith(".html")) out.push(p);
  }
  return out;
}

export function scriptHashes(dir = PUBLIC): string[] {
  const hashes = new Set<string>();
  for (const f of htmlFiles(dir)) {
    for (const s of inlineScripts(readFileSync(f, "utf8"))) {
      hashes.add(`'sha256-${createHash("sha256").update(s, "utf8").digest("base64")}'`);
    }
  }
  return [...hashes].sort();
}

export function withHashes(headers: string, hashes: string[]): string {
  return headers.replace(/(script-src 'self')(?: 'sha256-[A-Za-z0-9+/=]+')*/, `$1${hashes.map((h) => ` ${h}`).join("")}`);
}

if (import.meta.main) {
  const current = readFileSync(HEADERS, "utf8");
  const next = withHashes(current, scriptHashes());
  if (process.argv.includes("--check")) {
    if (next !== current) {
      console.error("public/_headers の CSP ハッシュが古い。`node scripts/update-csp.ts` を実行する");
      process.exit(1);
    }
    console.log("CSP ハッシュは最新");
  } else {
    writeFileSync(HEADERS, next);
    console.log(next === current ? "変更なし" : "public/_headers を更新した");
  }
}
