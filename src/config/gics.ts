import type { IndustryGroupId, SectorId } from "../types.ts";

/**
 * GICS 風の 3 層分類: GICS セクター (11) → 産業グループ (25) → QAIZ セクター (ダッシュボードのセル)。
 *
 * 注意 — これは **QAIZ が手で付けた分類** であり、MSCI / S&P Dow Jones の
 * 公式 GICS データではない。公式の銘柄別 GICS コードはライセンスデータなので
 * 取り込んでいない (無料原則)。コード番号は 2023 年改定後の GICS 構造に
 * 合わせてあるが、各銘柄への割り当ては一次情報で照合していない。
 * 分類に疑義があれば「分類のほうを疑う」こと。
 *
 * QAIZ セクター (SectorId) は GICS セクターの下位バケット (semis, banks,
 * biotech, defense など) を含むため、GICS と 1 対 1 ではない。整合性は
 * `SECTOR_TO_GICS` と `INDUSTRY_GROUPS[*].gicsSector` の突き合わせで
 * テストしている (test/universe.test.ts)。
 */

export type GicsSectorId =
  | "10" // Energy
  | "15" // Materials
  | "20" // Industrials
  | "25" // Consumer Discretionary
  | "30" // Consumer Staples
  | "35" // Health Care
  | "40" // Financials
  | "45" // Information Technology
  | "50" // Communication Services
  | "55" // Utilities
  | "60"; // Real Estate

export const GICS_SECTORS: Record<GicsSectorId, { nameJa: string; nameEn: string }> = {
  "10": { nameJa: "エネルギー", nameEn: "Energy" },
  "15": { nameJa: "素材", nameEn: "Materials" },
  "20": { nameJa: "資本財・サービス", nameEn: "Industrials" },
  "25": { nameJa: "一般消費財・サービス", nameEn: "Consumer Discretionary" },
  "30": { nameJa: "生活必需品", nameEn: "Consumer Staples" },
  "35": { nameJa: "ヘルスケア", nameEn: "Health Care" },
  "40": { nameJa: "金融", nameEn: "Financials" },
  "45": { nameJa: "情報技術", nameEn: "Information Technology" },
  "50": { nameJa: "コミュニケーション・サービス", nameEn: "Communication Services" },
  "55": { nameJa: "公益事業", nameEn: "Utilities" },
  "60": { nameJa: "不動産", nameEn: "Real Estate" },
};

export const INDUSTRY_GROUPS: Record<
  IndustryGroupId,
  { code: string; gicsSector: GicsSectorId; nameJa: string; nameEn: string }
> = {
  "energy":                    { code: "1010", gicsSector: "10", nameJa: "エネルギー",               nameEn: "Energy" },
  "materials":                 { code: "1510", gicsSector: "15", nameJa: "素材",                     nameEn: "Materials" },
  "capital-goods":             { code: "2010", gicsSector: "20", nameJa: "資本財",                   nameEn: "Capital Goods" },
  "commercial-services":       { code: "2020", gicsSector: "20", nameJa: "商業・専門サービス",       nameEn: "Commercial & Professional Services" },
  "transportation":            { code: "2030", gicsSector: "20", nameJa: "運輸",                     nameEn: "Transportation" },
  "autos":                     { code: "2510", gicsSector: "25", nameJa: "自動車・自動車部品",       nameEn: "Automobiles & Components" },
  "consumer-durables":         { code: "2520", gicsSector: "25", nameJa: "耐久消費財・アパレル",     nameEn: "Consumer Durables & Apparel" },
  "consumer-services":         { code: "2530", gicsSector: "25", nameJa: "消費者サービス",           nameEn: "Consumer Services" },
  "discretionary-retail":      { code: "2550", gicsSector: "25", nameJa: "一般消費財・流通小売",     nameEn: "Consumer Discretionary Distribution & Retail" },
  "staples-retail":            { code: "3010", gicsSector: "30", nameJa: "生活必需品流通・小売",     nameEn: "Consumer Staples Distribution & Retail" },
  "food-beverage-tobacco":     { code: "3020", gicsSector: "30", nameJa: "食品・飲料・タバコ",       nameEn: "Food, Beverage & Tobacco" },
  "household-products":        { code: "3030", gicsSector: "30", nameJa: "家庭用品・パーソナル用品", nameEn: "Household & Personal Products" },
  "health-equipment-services": { code: "3510", gicsSector: "35", nameJa: "ヘルスケア機器・サービス", nameEn: "Health Care Equipment & Services" },
  "pharma-biotech":            { code: "3520", gicsSector: "35", nameJa: "医薬品・バイオ・ライフサイエンス", nameEn: "Pharmaceuticals, Biotechnology & Life Sciences" },
  "banks":                     { code: "4010", gicsSector: "40", nameJa: "銀行",                     nameEn: "Banks" },
  "financial-services":        { code: "4020", gicsSector: "40", nameJa: "金融サービス",             nameEn: "Financial Services" },
  "insurance":                 { code: "4030", gicsSector: "40", nameJa: "保険",                     nameEn: "Insurance" },
  "software-services":         { code: "4510", gicsSector: "45", nameJa: "ソフトウェア・サービス",   nameEn: "Software & Services" },
  "tech-hardware":             { code: "4520", gicsSector: "45", nameJa: "テクノロジー・ハードウェア", nameEn: "Technology Hardware & Equipment" },
  "semis":                     { code: "4530", gicsSector: "45", nameJa: "半導体・半導体製造装置",   nameEn: "Semiconductors & Semiconductor Equipment" },
  "telecom":                   { code: "5010", gicsSector: "50", nameJa: "電気通信サービス",         nameEn: "Telecommunication Services" },
  "media-entertainment":       { code: "5020", gicsSector: "50", nameJa: "メディア・娯楽",           nameEn: "Media & Entertainment" },
  "utilities":                 { code: "5510", gicsSector: "55", nameJa: "公益事業",                 nameEn: "Utilities" },
  "equity-reits":              { code: "6010", gicsSector: "60", nameJa: "エクイティ REIT",          nameEn: "Equity Real Estate Investment Trusts (REITs)" },
  "real-estate-management":    { code: "6020", gicsSector: "60", nameJa: "不動産管理・開発",         nameEn: "Real Estate Management & Development" },
};

/**
 * QAIZ セクター → 親 GICS セクター。
 * 非株式バケット (gold は現物 ETF を含むので null、bonds/commodities/crypto/broad/macro) は null。
 * gold セルに入る**個別株** (金鉱株) は GICS では素材 (15) なので、
 * 銘柄単位の整合性チェックでは gold → "15" として扱う (`expectedGicsSector`)。
 */
export const SECTOR_TO_GICS: Record<SectorId, GicsSectorId | null> = {
  tech: "45",
  semis: "45",
  software: "45",
  communication: "50",
  discretionary: "25",
  staples: "30",
  energy: "10",
  financials: "40",
  banks: "40",
  health: "35",
  biotech: "35",
  industrials: "20",
  defense: "20",
  materials: "15",
  utilities: "55",
  realestate: "60",
  gold: null,
  crypto: null,
  bonds: null,
  commodities: null,
  broad: null,
  macro: null,
};

/** 個別株がこの QAIZ セクターに入るとき、期待される GICS セクター */
export function expectedGicsSector(sector: SectorId): GicsSectorId | null {
  if (sector === "gold") return "15";
  return SECTOR_TO_GICS[sector];
}
