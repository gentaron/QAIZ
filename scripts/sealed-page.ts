#!/usr/bin/env node
/**
 * 封印ページ (src/sealed.ts) を作る・開く。合言葉は画面に出すだけで、どこにも保存しない。
 *
 *   node scripts/sealed-page.ts seal page.html           新しい URL を作る
 *   SEALED_TOKEN=... node scripts/sealed-page.ts seal page.html   同じ URL のまま中身を差し替える
 *   SEALED_TOKEN=... node scripts/sealed-page.ts open out.html    中身を取り出す
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "sealed");
const ABC = "abcdefghijklmnopqrstuvwxyz" + "234567"; // base32 の文字
export const newToken = (): string => [...randomBytes(26)].map((b) => ABC[b & 31]!).join("");
const digest = (label: string, token: string) => createHash("sha256").update(`${label}\0${token}`).digest();
export const idOf = (token: string) => digest("id", token).subarray(0, 16).toString("hex");

/** 中身のインラインの script / style を CSP のハッシュにして、中身と一緒に封じる */
export function seal(html: string, token: string): Buffer {
  const hashes = (tag: string) => [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))]
    .map((m) => "sha256-" + createHash("sha256").update(m[1]!).digest("base64"));
  const meta = JSON.stringify({ script: hashes("script"), style: hashes("style") });
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", digest("key", token), iv).setAAD(Buffer.from(idOf(token)));
  return Buffer.concat([iv, c.update(meta + "\n" + html, "utf8"), c.final(), c.getAuthTag()]);
}

export function open(box: Buffer, token: string): string {
  const d = createDecipheriv("aes-256-gcm", digest("key", token), box.subarray(0, 12)).setAAD(Buffer.from(idOf(token)));
  d.setAuthTag(box.subarray(-16));
  const plain = Buffer.concat([d.update(box.subarray(12, -16)), d.final()]);
  return plain.subarray(plain.indexOf(10) + 1).toString("utf8");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , cmd, file] = process.argv;
  const token = process.env.SEALED_TOKEN || (cmd === "seal" ? newToken() : "");
  if (!file || !/^[a-z2-7]{26}$/.test(token) || !["seal", "open"].includes(cmd ?? "")) {
    console.error("usage: [SEALED_TOKEN=...] node scripts/sealed-page.ts seal|open <file.html>");
    process.exit(1);
  }
  const box = path.join(DIR, idOf(token) + ".bin");
  if (cmd === "seal") {
    mkdirSync(DIR, { recursive: true });
    writeFileSync(box, seal(readFileSync(file, "utf8"), token));
    console.log(`/x/${token}`);
  } else writeFileSync(file, open(readFileSync(box), token));
}
