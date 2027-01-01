/**
 * AI のほうから QAIZ を見つけるための案内 (Agentic Resource Discovery 1.0 / AI Catalog / MCP Server Card)。
 *
 * - /.well-known/ai-catalog.json  このサイトが AI に出しているものの一覧。/.well-known/ard.json も同じ中身
 * - /api/mcp/server-card          MCP の名刺。つなぐ前に読む
 *
 * どちらも鍵は要らず、道具の中身も利用者の情報も返さない。規格の原本:
 * https://agenticresourcediscovery.org/spec/ と https://github.com/Agent-Card/ai-catalog (specVersion は 0.9)
 */
import { MODERN_VERSIONS } from "./mcp-modern.ts";
import { SERVER_INFO, SUPPORTED_PROTOCOL_VERSIONS } from "./mcp.ts";
import { PASS } from "./pay/pass.ts";

const CARD = "/api/mcp/server-card";

export function serverCard(origin: string) {
  return {
    $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    name: "fyi.minaeureka/qaiz",
    version: SERVER_INFO.version,
    title: "QAIZ",
    // 規格の上限は 100 文字
    description: "US company financials, rates, inflation, jobs, FX, end-of-life dates and CVEs, with sources.",
    websiteUrl: `${origin}/pass`,
    remotes: [{
      type: "streamable-http",
      url: `${origin}/api/mcp`,
      supportedProtocolVersions: [...MODERN_VERSIONS, ...SUPPORTED_PROTOCOL_VERSIONS],
      headers: [{ name: "Authorization", description: `Bearer <key>. Get a key at ${origin}/pass`, isRequired: true, isSecret: true }],
    }],
  };
}

export function aiCatalog(origin: string) {
  const host = new URL(origin).hostname;
  return {
    specVersion: "0.9",
    host: { displayName: "Hyper Red Cloud Labs", identifier: host, documentationUrl: `${origin}/pass` },
    entries: [{
      identifier: `urn:air:${host}:qaiz:mcp`,
      displayName: "QAIZ",
      type: "application/mcp-server-card+json",
      url: origin + CARD,
      version: SERVER_INFO.version,
      description: "Read-only MCP server that answers facts an AI model's training data gets wrong: latest financials of US-listed companies (SEC EDGAR), US Treasury yields, inflation and jobs, "
        + `reference exchange rates, yearly statistics of eight countries, economic release dates, product end-of-life dates and known vulnerabilities. No stock prices. Every answer carries its source. Key required: ${PASS.calls} calls for 1 USDC (x402). Not investment advice.`,
      tags: ["mcp", "stocks", "sec-edgar", "economy", "interest-rates", "inflation", "exchange-rates", "end-of-life", "vulnerabilities", "osv", "economic-calendar", "x402"],
      representativeQueries: [
        "What were NVIDIA's latest quarterly revenue and net income?",
        "What is the current US 10-year Treasury yield and CPI inflation?",
        "ドル円の参考値と日本の物価上昇率は？",
        "When does Node.js 20 reach end of life?",
        "Does lodash 4.17.20 have known vulnerabilities?",
        "Which economic indicators are released next week?",
        "このバージョンのサポートはいつまで？",
      ],
    }],
  };
}

/** 案内の要求なら答え、違うなら null */
export function discovery(request: Request): Response | null {
  const { pathname, origin } = new URL(request.url);
  const catalog = pathname === "/.well-known/ai-catalog.json" || pathname === "/.well-known/ard.json";
  if (!catalog && pathname !== CARD) return null;
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  return new Response(request.method === "HEAD" ? null : JSON.stringify(catalog ? aiCatalog(origin) : serverCard(origin)), {
    headers: {
      "Content-Type": catalog ? "application/ai-catalog+json" : "application/mcp-server-card+json",
      "Cache-Control": "public, max-age=3600",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
