import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

const html = readFileSync(import.meta.dirname + "/../public/index.html", "utf8");
test("copy and file download share the full collected snapshot", () => {
  assert.match(html, /id="copyall"/);
  assert.match(html, /id="downloadall"/);
  assert.match(html, /copyToClipboard\(COPY\.text\)/);
  assert.match(html, /const text = COPY\.text;\s*try\s*\{\s*downloadCopyFile\(text, COPY\.at\)/);
  assert.match(html, /file\.disabled = !COPY\.text \|\| COPY\.state !== "ready"/);
});

test("download preserves over 200,000 characters of UTF-8 text without truncation", async () => {
  const source = html.match(/function downloadCopyFile\(text, at\) \{[\s\S]*?\n\}(?=\nfunction toast)/);
  assert.ok(source);
  const snapshots: NodeBlob[] = [];
  const events: string[] = [];
  const timers: (() => void)[] = [];
  const link = { href: "", download: "", style: { display: "" },
    click() { events.push("click"); }, remove() { events.push("remove"); } };
  const mockURL = {
    createObjectURL(blob: NodeBlob) { snapshots.push(blob); return "blob:qaiz-test"; },
    revokeObjectURL(url: string) { assert.equal(url, "blob:qaiz-test"); events.push("revoke"); }
  };
  const mockDocument = { createElement(tag: string) { assert.equal(tag, "a"); return link; },
    body: { appendChild(el: unknown) { assert.equal(el, link); events.push("append"); } } };
  const mockTimer = (fn: () => void, delay: number) => { assert.ok(delay >= 1000); timers.push(fn); };
  const download = new Function("Blob", "URL", "document", "setTimeout", source[0] + "\nreturn downloadCopyFile;")(
    NodeBlob, mockURL, mockDocument, mockTimer
  ) as (text: string, at: string) => string;
  const text = "市場観測|株式📈\n".repeat(25000) + "末尾\n";
  assert.ok(text.length > 200000);
  const name = download(text, "2026-12-02T00:00:00.000Z");
  assert.equal(name, "QAIZ-WF-2026-12-02T00-00-00-000Z.txt");
  assert.equal(link.download, name);
  assert.equal(link.href, "blob:qaiz-test");
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].type, "text/plain;charset=utf-8");
  assert.equal(await snapshots[0].text(), text);
  assert.deepEqual(events, ["append", "click", "remove"]);
  assert.equal(timers.length, 1);
  timers[0]();
  assert.deepEqual(events, ["append", "click", "remove", "revoke"]);
});
