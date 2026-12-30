// 回数券をブラウザの財布 (MetaMask など) で買う。サーバーの言い値を信じず、下の固定値と違えば署名を求めない。
const FIXED = {
  chainId: 8453,
  network: "eip155:8453",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  payTo: "0xC985000861C0cC9EfC0D81c7bE24232CC5B8Def1",
  amount: "1000000",
};
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const fromHeader = (v) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(v), (c) => c.charCodeAt(0))));
const toHeader = (v) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v))));

export function readOffer(header) {
  const o = (fromHeader(header).accepts ?? []).find((x) => x.network === FIXED.network);
  if (!o || o.scheme !== "exact" || o.amount !== FIXED.amount || !same(o.asset, FIXED.asset) || !same(o.payTo, FIXED.payTo)) throw new Error("条件が想定と違うため、支払いを止めました");
  return o;
}
export function typedData(offer, from, seconds, nonce) {
  const f = (name, type) => ({ name, type });
  return {
    types: {
      EIP712Domain: [f("name", "string"), f("version", "string"), f("chainId", "uint256"), f("verifyingContract", "address")],
      TransferWithAuthorization: [f("from", "address"), f("to", "address"), f("value", "uint256"), f("validAfter", "uint256"), f("validBefore", "uint256"), f("nonce", "bytes32")],
    },
    primaryType: "TransferWithAuthorization",
    domain: { name: "USD Coin", version: "2", chainId: FIXED.chainId, verifyingContract: FIXED.asset },
    message: { from, to: FIXED.payTo, value: FIXED.amount, validAfter: String(seconds - 600), validBefore: String(seconds + offer.maxTimeoutSeconds), nonce },
  };
}
export async function buy(wallet, send = fetch, saved = null, remember = () => {}) {
  let header = saved;
  if (!header) {
    const first = await send("/api/pass");
    const required = first.headers.get("PAYMENT-REQUIRED");
    if (first.status !== 402 || !required) return { status: first.status, body: await first.json() };
    const offer = readOffer(required);
    const [from] = await wallet.request({ method: "eth_requestAccounts" });
    await wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: `0x${FIXED.chainId.toString(16)}` }] });
    const nonce = `0x${[...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
    const data = typedData(offer, from, Math.floor(Date.now() / 1000), nonce);
    const signature = await wallet.request({ method: "eth_signTypedData_v4", params: [from, JSON.stringify(data)] });
    header = toHeader({ x402Version: 2, accepted: offer, payload: { signature, authorization: data.message } });
    // 応答が途中で切れても、同じ署名でやり直せるように覚える (二重に払わない)
    remember(header);
  }
  const res = await send("/api/pass", { headers: { "PAYMENT-SIGNATURE": header } });
  return { status: res.status, body: await res.json() };
}

if (typeof document !== "undefined") {
  const $ = (id) => document.getElementById(id);
  const say = (t) => { $("pass-status").textContent = t; };
  const store = { get: () => { try { return sessionStorage.getItem("qaiz-pass"); } catch { return null; } }, set: (v) => { try { v ? sessionStorage.setItem("qaiz-pass", v) : sessionStorage.removeItem("qaiz-pass"); } catch { /* 使えない環境では覚えない */ } } };
  const button = $("pass-buy"), agree = $("pass-agree");
  let open = false;
  const refresh = () => { button.disabled = !(open && agree.checked); };
  agree.addEventListener("change", refresh);
  fetch("/api/pass").then((r) => {
    open = r.status === 402;
    say(open ? "" : "ただいま販売準備中です。");
    if (!open) button.textContent = "販売準備中";
    refresh();
  }).catch(() => say("状態を確認できません。時間をおいて開き直してください。"));
  button.addEventListener("click", async () => {
    if (!window.ethereum) { say("財布が見つかりません。MetaMask などのアプリ内ブラウザで開いてください。"); return; }
    button.disabled = true;
    say("財布の画面を確認してください。");
    try {
      const { status, body } = await buy(window.ethereum, (...a) => fetch(...a), store.get(), store.set);
      if (status === 200) {
        store.set(null);
        $("pass-key").value = body.mcp;
        $("pass-result").hidden = false;
        say(`購入できました。${body.calls} 回、${body.expiresAt.slice(0, 10)} まで。`);
        return;
      }
      if (body.charged === false) store.set(null);
      say(body.charged === false ? `支払われていません (${body.error})。` : `確認が必要です。もう一度払わず、注文番号 ${body.order} を添えて連絡してください。同じボタンで、同じ支払いの受け取りをやり直せます。`);
    } catch (e) { say(e?.code === 4001 ? "取り消しました。支払われていません。" : `止まりました: ${e?.message ?? "不明"}`); }
    refresh();
  });
  $("pass-copy").addEventListener("click", async () => { $("pass-key").select(); try { await navigator.clipboard.writeText($("pass-key").value); say("コピーしました。"); } catch { say("選択した URL をコピーしてください。"); } });
}
