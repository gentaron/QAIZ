import type { IndustryGroupId, Instrument, RegionId, SectorId } from "../types.ts";
import { EXTENDED_EQUITIES, EXTENDED_PRIORITY } from "./universe-extended.ts";

/**
 * 分析ユニバース。
 *
 * 構成方針:
 *  - 各地域 × セクターに「代表 ETF (sector-proxy)」を 1 本置く。セクターの
 *    リターン・テクニカルはここから取る。指数より ETF を優先するのは、
 *    出来高が取れて需給の判断材料が増えるため。
 *  - その下に「代表構成銘柄 (constituent)」を置く。PER/PBR/ROE のような
 *    ファンダメンタルズは ETF では取れないので、セクターのバリュエーションは
 *    構成銘柄の中央値で代表させる。
 *  - 「etf」はセクター代表ではない ETF (業種・テーマ・国・ファクター・債券・
 *    コモディティ)。ローテーションとファクター順位には入れない。
 *  - benchmark はリスク計測 (β・相関) の基準、macro はレジーム判定の入力。
 *
 * 分類 (industry) は GICS 風の産業グループ (src/config/gics.ts)。**QAIZ が手で
 * 付けたもので、公式 GICS データではない**。銘柄の GICS セクターと QAIZ
 * セクターの整合はテストで縛っている。
 *
 * シンボルは Yahoo Finance 形式。ここに書いたシンボルが実在するかは
 * このリポジトリの中では確かめられない (開発環境から Yahoo に届かない)。
 * そのため取得時に **Yahoo が返す通貨と、ここに書いた通貨を突き合わせ**、
 * 食い違えば別銘柄を掴んだとみなして捨てる (pipeline.ts の fetchOne)。
 * 取れなかった銘柄は /api/meta の errors に no-price: / currency-mismatch: で残る。
 *
 * priority が小さいものから取りに行く。無料枠のサブリクエスト上限に当たった
 * ときに落ちるのは priority の大きい銘柄だけになるようにしてある。
 */

function inst(
  symbol: string,
  name: string,
  nameJa: string,
  region: RegionId,
  sector: SectorId,
  role: Instrument["role"],
  assetClass: Instrument["assetClass"],
  currency: string,
  extra: Partial<Instrument> = {}
): Instrument {
  return { symbol, name, nameJa, region, sector, role, assetClass, currency, ...extra };
}

/** 個別株の行: [symbol, name, nameJa, sector, industry, priority?] */
type EqRow = [string, string, string, SectorId, IndustryGroupId, number?];

function equities(region: RegionId, currency: string, rows: EqRow[]): Instrument[] {
  return rows.map(([symbol, name, nameJa, sector, industry, priority]) =>
    inst(symbol, name, nameJa, region, sector, "constituent", "equity", currency, {
      industry,
      priority: priority ?? 5,
    })
  );
}

/** ETF の行: [symbol, name, nameJa, region, sector, theme, priority?, stooq?] */
type EtfRow = [string, string, string, RegionId, SectorId, string, number?, string?];

function etfs(currency: string, rows: EtfRow[]): Instrument[] {
  return rows.map(([symbol, name, nameJa, region, sector, theme, priority, stooq]) =>
    inst(symbol, name, nameJa, region, sector, "etf", "etf", currency, {
      theme,
      priority: priority ?? 5,
      ...(stooq ? { stooq } : {}),
    })
  );
}

/* ================================================================== */
/* 米国                                                                */
/* ================================================================== */

/* ---------------- 米国: セクター ETF (セル代表) ---------------- */
const US_SECTOR_ETFS: Instrument[] = [
  inst("XLK",  "Technology Select Sector SPDR", "米国 情報技術", "US", "tech", "sector-proxy", "etf", "USD", { stooq: "xlk.us", priority: 1 }),
  inst("SMH",  "VanEck Semiconductor ETF",      "米国 半導体",   "US", "semis", "sector-proxy", "etf", "USD", { stooq: "smh.us", priority: 1 }),
  inst("IGV",  "iShares Expanded Tech-Software","米国 ソフトウェア","US","software","sector-proxy","etf","USD", { stooq: "igv.us", priority: 2 }),
  inst("XLC",  "Communication Services SPDR",   "米国 通信サービス","US","communication","sector-proxy","etf","USD", { stooq: "xlc.us", priority: 1 }),
  inst("XLY",  "Consumer Discretionary SPDR",   "米国 一般消費財","US","discretionary","sector-proxy","etf","USD", { stooq: "xly.us", priority: 1 }),
  inst("XLP",  "Consumer Staples SPDR",         "米国 生活必需品","US","staples","sector-proxy","etf","USD", { stooq: "xlp.us", priority: 1 }),
  inst("XLE",  "Energy Select Sector SPDR",     "米国 エネルギー","US","energy","sector-proxy","etf","USD", { stooq: "xle.us", priority: 1 }),
  inst("XLF",  "Financial Select Sector SPDR",  "米国 金融",     "US","financials","sector-proxy","etf","USD", { stooq: "xlf.us", priority: 1 }),
  inst("KBE",  "SPDR S&P Bank ETF",             "米国 銀行",     "US","banks","sector-proxy","etf","USD", { stooq: "kbe.us", priority: 2 }),
  inst("XLV",  "Health Care Select Sector SPDR","米国 ヘルスケア","US","health","sector-proxy","etf","USD", { stooq: "xlv.us", priority: 1 }),
  inst("XBI",  "SPDR S&P Biotech ETF",          "米国 バイオテク","US","biotech","sector-proxy","etf","USD", { stooq: "xbi.us", priority: 2 }),
  inst("XLI",  "Industrial Select Sector SPDR", "米国 資本財",   "US","industrials","sector-proxy","etf","USD", { stooq: "xli.us", priority: 1 }),
  inst("ITA",  "iShares Aerospace & Defense",   "米国 防衛・宇宙","US","defense","sector-proxy","etf","USD", { stooq: "ita.us", priority: 2 }),
  inst("XLB",  "Materials Select Sector SPDR",  "米国 素材",     "US","materials","sector-proxy","etf","USD", { stooq: "xlb.us", priority: 1 }),
  inst("XLU",  "Utilities Select Sector SPDR",  "米国 公益",     "US","utilities","sector-proxy","etf","USD", { stooq: "xlu.us", priority: 1 }),
  inst("XLRE", "Real Estate Select Sector SPDR","米国 不動産",   "US","realestate","sector-proxy","etf","USD", { stooq: "xlre.us", priority: 1 }),
  inst("GLD",  "SPDR Gold Shares",              "金 (ゴールド)", "US","gold","sector-proxy","etf","USD", { stooq: "gld.us", priority: 2 }),
  inst("AGG",  "iShares Core US Aggregate Bond","米国 総合債券", "US","bonds","sector-proxy","etf","USD", { stooq: "agg.us", priority: 2 }),
];

/* ---------------- 米国: 業種・テーマ・ファクター ETF ---------------- */
const US_ETFS: Instrument[] = etfs("USD", [
  // 市場全体・規模・スタイル・ファクター
  ["SPY",  "SPDR S&P 500 ETF",              "S&P500 ETF",         "US", "broad", "index:large", 2, "spy.us"],
  ["QQQ",  "Invesco QQQ Trust",             "NASDAQ100 ETF",      "US", "broad", "index:growth", 2, "qqq.us"],
  ["DIA",  "SPDR Dow Jones Industrial",     "ダウ平均 ETF",       "US", "broad", "index:large", 3],
  ["IWM",  "iShares Russell 2000",          "米小型株 ETF",       "US", "broad", "size:small", 2, "iwm.us"],
  ["MDY",  "SPDR S&P MidCap 400",           "米中型株 ETF",       "US", "broad", "size:mid", 4],
  ["IJR",  "iShares Core S&P Small-Cap",    "S&P600 小型株",      "US", "broad", "size:small", 4],
  ["RSP",  "Invesco S&P 500 Equal Weight",  "S&P500 均等加重",    "US", "broad", "factor:equal-weight", 3],
  ["VTI",  "Vanguard Total Stock Market",   "米国株全体",         "US", "broad", "index:total", 4],
  ["MTUM", "iShares MSCI USA Momentum",     "米 モメンタム",      "US", "broad", "factor:momentum", 3],
  ["QUAL", "iShares MSCI USA Quality",      "米 クオリティ",      "US", "broad", "factor:quality", 3],
  ["USMV", "iShares MSCI USA Min Vol",      "米 最小分散",        "US", "broad", "factor:low-vol", 3],
  ["VLUE", "iShares MSCI USA Value",        "米 バリュー",        "US", "broad", "factor:value", 3],
  ["IWF",  "iShares Russell 1000 Growth",   "米 大型グロース",    "US", "broad", "style:growth", 4],
  ["IWD",  "iShares Russell 1000 Value",    "米 大型バリュー",    "US", "broad", "style:value", 4],
  ["SCHD", "Schwab US Dividend Equity",     "米 高配当",          "US", "broad", "factor:dividend", 4],
  ["VIG",  "Vanguard Dividend Appreciation","米 連続増配",        "US", "broad", "factor:dividend-growth", 5],
  ["SPLV", "Invesco S&P 500 Low Volatility","米 低ボラ",          "US", "broad", "factor:low-vol", 5],
  ["SPHB", "Invesco S&P 500 High Beta",     "米 高ベータ",        "US", "broad", "factor:high-beta", 5],
  // 情報技術・半導体・ソフトウェア
  ["VGT",  "Vanguard Information Technology","米 IT (VGT)",       "US", "tech", "sector:broad", 4],
  ["ARKK", "ARK Innovation ETF",            "破壊的イノベーション","US", "tech", "theme:innovation", 4],
  ["SOXX", "iShares Semiconductor ETF",     "米 半導体 (SOXX)",   "US", "semis", "industry:semis", 3],
  ["XSD",  "SPDR S&P Semiconductor",        "米 半導体 均等",     "US", "semis", "industry:semis-equal", 5],
  ["CIBR", "First Trust Cybersecurity",     "サイバーセキュリティ","US", "software", "theme:cybersecurity", 4],
  ["SKYY", "First Trust Cloud Computing",   "クラウド",           "US", "software", "theme:cloud", 5],
  ["BOTZ", "Global X Robotics & AI",        "ロボティクス・AI",   "US", "industrials", "theme:robotics-ai", 4],
  // 通信・一般消費財
  ["XTL",  "SPDR S&P Telecom",              "米 通信",            "US", "communication", "industry:telecom", 5],
  ["XRT",  "SPDR S&P Retail",               "米 小売",            "US", "discretionary", "industry:retail", 4],
  ["XHB",  "SPDR S&P Homebuilders",         "米 住宅関連",        "US", "discretionary", "industry:homebuilders", 4],
  ["ITB",  "iShares US Home Construction",  "米 住宅建設",        "US", "discretionary", "industry:home-construction", 5],
  // エネルギー
  ["XOP",  "SPDR S&P Oil & Gas E&P",        "米 石油ガス開発",    "US", "energy", "industry:exploration-production", 3],
  ["OIH",  "VanEck Oil Services",           "米 油田サービス",    "US", "energy", "industry:oil-services", 4],
  ["AMLP", "Alerian MLP ETF",               "米 MLP",             "US", "energy", "industry:midstream", 5],
  ["URA",  "Global X Uranium",              "ウラン",             "US", "energy", "theme:uranium", 4],
  ["TAN",  "Invesco Solar ETF",             "太陽光",             "US", "energy", "theme:clean-energy", 4],
  ["ICLN", "iShares Global Clean Energy",   "クリーンエネルギー", "US", "energy", "theme:clean-energy", 4],
  // 金融
  ["KRE",  "SPDR S&P Regional Banking",     "米 地銀",            "US", "banks", "industry:regional-banks", 3],
  ["KIE",  "SPDR S&P Insurance",            "米 保険",            "US", "financials", "industry:insurance", 4],
  ["IAI",  "iShares US Broker-Dealers",     "米 証券・取引所",    "US", "financials", "industry:capital-markets", 5],
  // ヘルスケア
  ["IBB",  "iShares Biotechnology",         "米 バイオ (IBB)",    "US", "biotech", "industry:biotech", 3],
  ["IHI",  "iShares US Medical Devices",    "米 医療機器",        "US", "health", "industry:medical-devices", 4],
  ["XPH",  "SPDR S&P Pharmaceuticals",      "米 医薬品",          "US", "health", "industry:pharma", 5],
  // 資本財・防衛
  ["IYT",  "iShares Transportation",        "米 運輸",            "US", "industrials", "industry:transportation", 4],
  ["JETS", "US Global Jets",                "航空",               "US", "industrials", "industry:airlines", 5],
  ["PAVE", "Global X US Infrastructure",    "米 インフラ",        "US", "industrials", "theme:infrastructure", 4],
  ["XAR",  "SPDR S&P Aerospace & Defense",  "米 航空宇宙・防衛 均等","US", "defense", "industry:aerospace-defense", 4],
  // 素材・貴金属
  ["XME",  "SPDR S&P Metals & Mining",      "米 金属・鉱業",      "US", "materials", "industry:metals-mining", 3],
  ["COPX", "Global X Copper Miners",        "銅鉱株",             "US", "materials", "theme:copper", 4],
  ["LIT",  "Global X Lithium & Battery",    "リチウム・電池",     "US", "materials", "theme:battery", 4],
  ["REMX", "VanEck Rare Earth/Strategic Metals","レアアース",     "US", "materials", "theme:rare-earth", 5],
  ["GDX",  "VanEck Gold Miners",            "金鉱株",             "US", "gold", "industry:gold-miners", 3],
  ["GDXJ", "VanEck Junior Gold Miners",     "中小型金鉱株",       "US", "gold", "industry:gold-miners-junior", 5],
  ["SIL",  "Global X Silver Miners",        "銀鉱株",             "US", "gold", "industry:silver-miners", 5],
  ["SLV",  "iShares Silver Trust",          "銀 (シルバー)",      "US", "gold", "physical:silver", 3],
  ["PPLT", "abrdn Platinum Shares",         "プラチナ",           "US", "gold", "physical:platinum", 5],
  // 不動産
  ["VNQ",  "Vanguard Real Estate",          "米 REIT",            "US", "realestate", "industry:reits", 3],
  ["IYR",  "iShares US Real Estate",        "米 不動産 (IYR)",    "US", "realestate", "industry:reits", 5],
  // 債券
  ["SHY",  "iShares 1-3 Year Treasury",     "米 短期国債",        "US", "bonds", "duration:short", 3],
  ["IEF",  "iShares 7-10 Year Treasury",    "米 中期国債",        "US", "bonds", "duration:intermediate", 3],
  ["BIL",  "SPDR 1-3 Month T-Bill",         "米 T-Bill",          "US", "bonds", "duration:cash", 4],
  ["GOVT", "iShares US Treasury Bond",      "米 国債全体",        "US", "bonds", "duration:total", 5],
  ["TIP",  "iShares TIPS Bond",             "米 物価連動債",      "US", "bonds", "inflation-linked", 3],
  ["MUB",  "iShares National Muni Bond",    "米 地方債",          "US", "bonds", "credit:muni", 5],
  ["MBB",  "iShares MBS ETF",               "米 MBS",             "US", "bonds", "credit:mbs", 5],
  ["JNK",  "SPDR Bloomberg High Yield",     "米 ハイイールド (JNK)","US", "bonds", "credit:high-yield", 5],
  ["BKLN", "Invesco Senior Loan",           "米 バンクローン",    "US", "bonds", "credit:loans", 5],
  // 暗号資産 (現物 ETF)
  ["IBIT", "iShares Bitcoin Trust",         "ビットコイン現物ETF","US", "crypto", "physical:bitcoin", 4],
  ["ETHA", "iShares Ethereum Trust",        "イーサリアム現物ETF","US", "crypto", "physical:ether", 5],
]);

/* ---------------- 米国: 個別株 ---------------- */
const US_EQUITIES: Instrument[] = equities("US", "USD", [
  // 情報技術 (ハードウェア・ITサービス)
  ["AAPL", "Apple",                  "アップル",           "tech", "tech-hardware", 1],
  ["CSCO", "Cisco Systems",          "シスコ",             "tech", "tech-hardware", 3],
  ["IBM",  "IBM",                    "IBM",                "tech", "software-services", 3],
  ["ACN",  "Accenture",              "アクセンチュア",     "tech", "software-services", 3],
  ["ANET", "Arista Networks",        "アリスタ",           "tech", "tech-hardware", 4],
  ["DELL", "Dell Technologies",      "デル",               "tech", "tech-hardware", 4],
  ["HPQ",  "HP Inc",                 "HP",                 "tech", "tech-hardware", 5],
  ["APH",  "Amphenol",               "アンフェノール",     "tech", "tech-hardware", 4],
  ["MSI",  "Motorola Solutions",     "モトローラ",         "tech", "tech-hardware", 5],
  ["GLW",  "Corning",                "コーニング",         "tech", "tech-hardware", 5],
  ["TEL",  "TE Connectivity",        "TEコネクティビティ", "tech", "tech-hardware", 5],
  // 半導体
  ["NVDA", "NVIDIA",                 "エヌビディア",       "semis", "semis", 1],
  ["AVGO", "Broadcom",               "ブロードコム",       "semis", "semis", 2],
  ["AMD",  "Advanced Micro Devices", "AMD",                "semis", "semis", 3],
  ["MU",   "Micron Technology",      "マイクロン",         "semis", "semis", 3],
  ["QCOM", "Qualcomm",               "クアルコム",         "semis", "semis", 3],
  ["TXN",  "Texas Instruments",      "テキサス・インスツルメンツ", "semis", "semis", 3],
  ["INTC", "Intel",                  "インテル",           "semis", "semis", 3],
  ["AMAT", "Applied Materials",      "アプライド・マテリアルズ", "semis", "semis", 3],
  ["LRCX", "Lam Research",           "ラムリサーチ",       "semis", "semis", 4],
  ["KLAC", "KLA",                    "KLA",                "semis", "semis", 4],
  ["ADI",  "Analog Devices",         "アナログ・デバイセズ","semis", "semis", 4],
  ["MRVL", "Marvell Technology",     "マーベル",           "semis", "semis", 4],
  ["NXPI", "NXP Semiconductors",     "NXP",                "semis", "semis", 5],
  ["MCHP", "Microchip Technology",   "マイクロチップ",     "semis", "semis", 5],
  ["ON",   "ON Semiconductor",       "オン・セミコンダクター", "semis", "semis", 5],
  ["MPWR", "Monolithic Power Systems","モノリシック・パワー", "semis", "semis", 5],
  // ソフトウェア
  ["MSFT", "Microsoft",              "マイクロソフト",     "software", "software-services", 1],
  ["ORCL", "Oracle",                 "オラクル",           "software", "software-services", 3],
  ["CRM",  "Salesforce",             "セールスフォース",   "software", "software-services", 3],
  ["ADBE", "Adobe",                  "アドビ",             "software", "software-services", 3],
  ["NOW",  "ServiceNow",             "サービスナウ",       "software", "software-services", 3],
  ["INTU", "Intuit",                 "インテュイット",     "software", "software-services", 4],
  ["PLTR", "Palantir Technologies",  "パランティア",       "software", "software-services", 3],
  ["PANW", "Palo Alto Networks",     "パロアルト",         "software", "software-services", 4],
  ["CRWD", "CrowdStrike",            "クラウドストライク", "software", "software-services", 4],
  ["SNPS", "Synopsys",               "シノプシス",         "software", "software-services", 4],
  ["CDNS", "Cadence Design Systems", "ケイデンス",         "software", "software-services", 4],
  ["ADSK", "Autodesk",               "オートデスク",       "software", "software-services", 5],
  ["WDAY", "Workday",                "ワークデイ",         "software", "software-services", 5],
  ["FTNT", "Fortinet",               "フォーティネット",   "software", "software-services", 5],
  ["DDOG", "Datadog",                "データドッグ",       "software", "software-services", 5],
  ["SNOW", "Snowflake",              "スノーフレイク",     "software", "software-services", 5],
  ["ZS",   "Zscaler",                "ゼットスケーラー",   "software", "software-services", 5],
  ["NET",  "Cloudflare",             "クラウドフレア",     "software", "software-services", 5],
  // 通信サービス
  ["GOOGL","Alphabet",               "アルファベット",     "communication", "media-entertainment", 1],
  ["META", "Meta Platforms",         "メタ",               "communication", "media-entertainment", 2],
  ["NFLX", "Netflix",                "ネットフリックス",   "communication", "media-entertainment", 3],
  ["DIS",  "Walt Disney",            "ディズニー",         "communication", "media-entertainment", 3],
  ["CMCSA","Comcast",                "コムキャスト",       "communication", "media-entertainment", 4],
  ["T",    "AT&T",                   "AT&T",               "communication", "telecom", 3],
  ["VZ",   "Verizon",                "ベライゾン",         "communication", "telecom", 3],
  ["TMUS", "T-Mobile US",            "Tモバイル",          "communication", "telecom", 4],
  ["CHTR", "Charter Communications", "チャーター",         "communication", "media-entertainment", 5],
  ["EA",   "Electronic Arts",        "エレクトロニック・アーツ", "communication", "media-entertainment", 5],
  ["TTWO", "Take-Two Interactive",   "テイクツー",         "communication", "media-entertainment", 5],
  // 一般消費財
  ["AMZN", "Amazon.com",             "アマゾン",           "discretionary", "discretionary-retail", 1],
  ["TSLA", "Tesla",                  "テスラ",             "discretionary", "autos", 2],
  ["HD",   "Home Depot",             "ホームデポ",         "discretionary", "discretionary-retail", 3],
  ["MCD",  "McDonald's",             "マクドナルド",       "discretionary", "consumer-services", 3],
  ["NKE",  "Nike",                   "ナイキ",             "discretionary", "consumer-durables", 3],
  ["LOW",  "Lowe's",                 "ロウズ",             "discretionary", "discretionary-retail", 4],
  ["SBUX", "Starbucks",              "スターバックス",     "discretionary", "consumer-services", 4],
  ["BKNG", "Booking Holdings",       "ブッキング",         "discretionary", "consumer-services", 4],
  ["TJX",  "TJX Companies",          "TJX",                "discretionary", "discretionary-retail", 4],
  ["CMG",  "Chipotle Mexican Grill", "チポトレ",           "discretionary", "consumer-services", 5],
  ["ORLY", "O'Reilly Automotive",    "オライリー",         "discretionary", "discretionary-retail", 5],
  ["AZO",  "AutoZone",               "オートゾーン",       "discretionary", "discretionary-retail", 5],
  ["MAR",  "Marriott International", "マリオット",         "discretionary", "consumer-services", 5],
  ["HLT",  "Hilton Worldwide",       "ヒルトン",           "discretionary", "consumer-services", 5],
  ["GM",   "General Motors",         "GM",                 "discretionary", "autos", 4],
  ["F",    "Ford Motor",             "フォード",           "discretionary", "autos", 4],
  ["ROST", "Ross Stores",            "ロス・ストアーズ",   "discretionary", "discretionary-retail", 5],
  ["ABNB", "Airbnb",                 "エアビーアンドビー", "discretionary", "consumer-services", 5],
  ["DHI",  "D.R. Horton",            "DRホートン",         "discretionary", "consumer-durables", 5],
  ["LEN",  "Lennar",                 "レナー",             "discretionary", "consumer-durables", 5],
  ["YUM",  "Yum! Brands",            "ヤム・ブランズ",     "discretionary", "consumer-services", 5],
  ["RCL",  "Royal Caribbean",        "ロイヤル・カリビアン","discretionary", "consumer-services", 5],
  // 生活必需品
  ["PG",   "Procter & Gamble",       "P&G",                "staples", "household-products", 2],
  ["KO",   "Coca-Cola",              "コカ・コーラ",       "staples", "food-beverage-tobacco", 3],
  ["COST", "Costco",                 "コストコ",           "staples", "staples-retail", 3],
  ["WMT",  "Walmart",                "ウォルマート",       "staples", "staples-retail", 2],
  ["PEP",  "PepsiCo",                "ペプシコ",           "staples", "food-beverage-tobacco", 3],
  ["PM",   "Philip Morris International","フィリップ・モリス","staples", "food-beverage-tobacco", 3],
  ["MO",   "Altria",                 "アルトリア",         "staples", "food-beverage-tobacco", 4],
  ["MDLZ", "Mondelez",               "モンデリーズ",       "staples", "food-beverage-tobacco", 4],
  ["CL",   "Colgate-Palmolive",      "コルゲート",         "staples", "household-products", 4],
  ["KMB",  "Kimberly-Clark",         "キンバリー・クラーク","staples", "household-products", 5],
  ["GIS",  "General Mills",          "ゼネラル・ミルズ",   "staples", "food-beverage-tobacco", 5],
  ["KHC",  "Kraft Heinz",            "クラフト・ハインツ", "staples", "food-beverage-tobacco", 5],
  ["KR",   "Kroger",                 "クローガー",         "staples", "staples-retail", 5],
  ["TGT",  "Target",                 "ターゲット",         "staples", "staples-retail", 4],
  ["DG",   "Dollar General",         "ダラー・ゼネラル",   "staples", "staples-retail", 5],
  ["STZ",  "Constellation Brands",   "コンステレーション", "staples", "food-beverage-tobacco", 5],
  ["KDP",  "Keurig Dr Pepper",       "キューリグ・ドクターペッパー", "staples", "food-beverage-tobacco", 5],
  ["HSY",  "Hershey",                "ハーシー",           "staples", "food-beverage-tobacco", 5],
  ["MNST", "Monster Beverage",       "モンスター",         "staples", "food-beverage-tobacco", 5],
  // エネルギー
  ["XOM",  "Exxon Mobil",            "エクソンモービル",   "energy", "energy", 2],
  ["CVX",  "Chevron",                "シェブロン",         "energy", "energy", 3],
  ["COP",  "ConocoPhillips",         "コノコフィリップス", "energy", "energy", 3],
  ["EOG",  "EOG Resources",          "EOG",                "energy", "energy", 4],
  ["SLB",  "Schlumberger",           "シュルンベルジェ",   "energy", "energy", 4],
  ["OXY",  "Occidental Petroleum",   "オキシデンタル",     "energy", "energy", 4],
  ["PSX",  "Phillips 66",            "フィリップス66",     "energy", "energy", 5],
  ["MPC",  "Marathon Petroleum",     "マラソン・ペトロリアム","energy", "energy", 5],
  ["VLO",  "Valero Energy",          "バレロ",             "energy", "energy", 5],
  ["WMB",  "Williams Companies",     "ウィリアムズ",       "energy", "energy", 5],
  ["KMI",  "Kinder Morgan",          "キンダー・モルガン", "energy", "energy", 5],
  ["OKE",  "ONEOK",                  "ワンオーク",         "energy", "energy", 5],
  ["HAL",  "Halliburton",            "ハリバートン",       "energy", "energy", 5],
  ["DVN",  "Devon Energy",           "デボン",             "energy", "energy", 5],
  ["FANG", "Diamondback Energy",     "ダイヤモンドバック", "energy", "energy", 5],
  ["BKR",  "Baker Hughes",           "ベーカー・ヒューズ", "energy", "energy", 5],
  // 金融 (銀行以外)
  ["BRK-B","Berkshire Hathaway",     "バークシャー",       "financials", "financial-services", 2],
  ["V",    "Visa",                   "ビザ",               "financials", "financial-services", 3],
  ["MA",   "Mastercard",             "マスターカード",     "financials", "financial-services", 3],
  ["AXP",  "American Express",       "アメックス",         "financials", "financial-services", 4],
  ["GS",   "Goldman Sachs",          "ゴールドマン・サックス","financials", "financial-services", 3],
  ["MS",   "Morgan Stanley",         "モルガン・スタンレー","financials", "financial-services", 3],
  ["BLK",  "BlackRock",              "ブラックロック",     "financials", "financial-services", 4],
  ["SCHW", "Charles Schwab",         "チャールズ・シュワブ","financials", "financial-services", 4],
  ["SPGI", "S&P Global",             "S&Pグローバル",      "financials", "financial-services", 4],
  ["MCO",  "Moody's",                "ムーディーズ",       "financials", "financial-services", 5],
  ["CME",  "CME Group",              "CMEグループ",        "financials", "financial-services", 5],
  ["ICE",  "Intercontinental Exchange","ICE",              "financials", "financial-services", 5],
  ["PYPL", "PayPal",                 "ペイパル",           "financials", "financial-services", 5],
  ["COF",  "Capital One",            "キャピタル・ワン",   "financials", "financial-services", 5],
  ["KKR",  "KKR & Co",               "KKR",                "financials", "financial-services", 5],
  ["BX",   "Blackstone",             "ブラックストーン",   "financials", "financial-services", 4],
  ["APO",  "Apollo Global Management","アポロ",            "financials", "financial-services", 5],
  ["PGR",  "Progressive",            "プログレッシブ",     "financials", "insurance", 4],
  ["CB",   "Chubb",                  "チャブ",             "financials", "insurance", 4],
  ["MMC",  "Marsh & McLennan",       "マーシュ・マクレナン","financials", "insurance", 5],
  ["AON",  "Aon",                    "エーオン",           "financials", "insurance", 5],
  ["MET",  "MetLife",                "メットライフ",       "financials", "insurance", 5],
  ["PRU",  "Prudential Financial",   "プルデンシャル",     "financials", "insurance", 5],
  ["AIG",  "American International Group","AIG",          "financials", "insurance", 5],
  ["TRV",  "Travelers",              "トラベラーズ",       "financials", "insurance", 5],
  ["ALL",  "Allstate",               "オールステート",     "financials", "insurance", 5],
  // 銀行
  ["JPM",  "JPMorgan Chase",         "JPモルガン",         "banks", "banks", 2],
  ["BAC",  "Bank of America",        "バンカメ",           "banks", "banks", 3],
  ["WFC",  "Wells Fargo",            "ウェルズ・ファーゴ", "banks", "banks", 3],
  ["C",    "Citigroup",              "シティグループ",     "banks", "banks", 3],
  ["USB",  "U.S. Bancorp",           "USバンコープ",       "banks", "banks", 4],
  ["PNC",  "PNC Financial",          "PNC",                "banks", "banks", 4],
  ["TFC",  "Truist Financial",       "トゥルーイスト",     "banks", "banks", 5],
  ["MTB",  "M&T Bank",               "M&T銀行",            "banks", "banks", 5],
  ["FITB", "Fifth Third Bancorp",    "フィフス・サード",   "banks", "banks", 5],
  // ヘルスケア
  ["LLY",  "Eli Lilly",              "イーライリリー",     "health", "pharma-biotech", 2],
  ["UNH",  "UnitedHealth",           "ユナイテッドヘルス", "health", "health-equipment-services", 3],
  ["JNJ",  "Johnson & Johnson",      "J&J",                "health", "pharma-biotech", 3],
  ["ABBV", "AbbVie",                 "アッヴィ",           "health", "pharma-biotech", 3],
  ["MRK",  "Merck & Co",             "メルク",             "health", "pharma-biotech", 3],
  ["PFE",  "Pfizer",                 "ファイザー",         "health", "pharma-biotech", 3],
  ["TMO",  "Thermo Fisher Scientific","サーモフィッシャー", "health", "pharma-biotech", 4],
  ["ABT",  "Abbott Laboratories",    "アボット",           "health", "health-equipment-services", 4],
  ["DHR",  "Danaher",                "ダナハー",           "health", "pharma-biotech", 4],
  ["ISRG", "Intuitive Surgical",     "インテュイティブ・サージカル", "health", "health-equipment-services", 4],
  ["SYK",  "Stryker",                "ストライカー",       "health", "health-equipment-services", 5],
  ["BSX",  "Boston Scientific",      "ボストン・サイエンティフィック", "health", "health-equipment-services", 5],
  ["MDT",  "Medtronic",              "メドトロニック",     "health", "health-equipment-services", 5],
  ["CVS",  "CVS Health",             "CVSヘルス",          "health", "health-equipment-services", 5],
  ["CI",   "Cigna Group",            "シグナ",             "health", "health-equipment-services", 5],
  ["ELV",  "Elevance Health",        "エレバンス",         "health", "health-equipment-services", 5],
  ["HCA",  "HCA Healthcare",         "HCA",                "health", "health-equipment-services", 5],
  ["BMY",  "Bristol-Myers Squibb",   "ブリストル・マイヤーズ", "health", "pharma-biotech", 4],
  ["ZTS",  "Zoetis",                 "ゾエティス",         "health", "pharma-biotech", 5],
  ["BDX",  "Becton Dickinson",       "ベクトン・ディッキンソン", "health", "health-equipment-services", 5],
  ["IDXX", "IDEXX Laboratories",     "アイデックス",       "health", "health-equipment-services", 5],
  // バイオテク
  ["AMGN", "Amgen",                  "アムジェン",         "biotech", "pharma-biotech", 4],
  ["GILD", "Gilead Sciences",        "ギリアド",           "biotech", "pharma-biotech", 4],
  ["VRTX", "Vertex Pharmaceuticals", "バーテックス",       "biotech", "pharma-biotech", 4],
  ["REGN", "Regeneron",              "リジェネロン",       "biotech", "pharma-biotech", 4],
  ["BIIB", "Biogen",                 "バイオジェン",       "biotech", "pharma-biotech", 5],
  ["MRNA", "Moderna",                "モデルナ",           "biotech", "pharma-biotech", 5],
  // 資本財
  ["CAT",  "Caterpillar",            "キャタピラー",       "industrials", "capital-goods", 3],
  ["HON",  "Honeywell",              "ハネウェル",         "industrials", "capital-goods", 3],
  ["UNP",  "Union Pacific",          "ユニオン・パシフィック","industrials", "transportation", 3],
  ["UPS",  "United Parcel Service",  "UPS",                "industrials", "transportation", 4],
  ["DE",   "Deere & Co",             "ディア",             "industrials", "capital-goods", 3],
  ["ETN",  "Eaton",                  "イートン",           "industrials", "capital-goods", 4],
  ["ADP",  "Automatic Data Processing","ADP",              "industrials", "commercial-services", 4],
  ["WM",   "Waste Management",       "ウェイスト・マネジメント", "industrials", "commercial-services", 5],
  ["CTAS", "Cintas",                 "シンタス",           "industrials", "commercial-services", 5],
  ["ITW",  "Illinois Tool Works",    "イリノイ・ツール・ワークス", "industrials", "capital-goods", 5],
  ["EMR",  "Emerson Electric",       "エマソン",           "industrials", "capital-goods", 5],
  ["PH",   "Parker-Hannifin",        "パーカー・ハネフィン","industrials", "capital-goods", 5],
  ["CSX",  "CSX",                    "CSX",                "industrials", "transportation", 5],
  ["NSC",  "Norfolk Southern",       "ノーフォーク・サザン","industrials", "transportation", 5],
  ["FDX",  "FedEx",                  "フェデックス",       "industrials", "transportation", 4],
  ["MMM",  "3M",                     "3M",                 "industrials", "capital-goods", 4],
  ["PCAR", "PACCAR",                 "パッカー",           "industrials", "capital-goods", 5],
  ["JCI",  "Johnson Controls",       "ジョンソン・コントロールズ", "industrials", "capital-goods", 5],
  ["CARR", "Carrier Global",         "キヤリア",           "industrials", "capital-goods", 5],
  ["URI",  "United Rentals",         "ユナイテッド・レンタルズ", "industrials", "capital-goods", 5],
  ["GWW",  "W.W. Grainger",          "グレインジャー",     "industrials", "capital-goods", 5],
  ["CMI",  "Cummins",                "カミンズ",           "industrials", "capital-goods", 5],
  ["PWR",  "Quanta Services",        "クアンタ・サービシズ","industrials", "capital-goods", 5],
  ["DAL",  "Delta Air Lines",        "デルタ航空",         "industrials", "transportation", 5],
  ["UAL",  "United Airlines",        "ユナイテッド航空",   "industrials", "transportation", 5],
  ["ODFL", "Old Dominion Freight",   "オールド・ドミニオン","industrials", "transportation", 5],
  ["RSG",  "Republic Services",      "リパブリック・サービシズ", "industrials", "commercial-services", 5],
  ["PAYX", "Paychex",                "ペイチェックス",     "industrials", "commercial-services", 5],
  // 航空宇宙・防衛
  ["GE",   "GE Aerospace",           "GEエアロスペース",   "defense", "capital-goods", 3],
  ["RTX",  "RTX Corp",               "RTX",                "defense", "capital-goods", 4],
  ["LMT",  "Lockheed Martin",        "ロッキード・マーチン","defense", "capital-goods", 3],
  ["NOC",  "Northrop Grumman",       "ノースロップ・グラマン","defense", "capital-goods", 4],
  ["GD",   "General Dynamics",       "ゼネラル・ダイナミクス","defense", "capital-goods", 4],
  ["BA",   "Boeing",                 "ボーイング",         "defense", "capital-goods", 3],
  ["LHX",  "L3Harris Technologies",  "L3ハリス",           "defense", "capital-goods", 5],
  ["TDG",  "TransDigm",              "トランスダイム",     "defense", "capital-goods", 5],
  ["HWM",  "Howmet Aerospace",       "ハウメット",         "defense", "capital-goods", 5],
  // 素材
  ["LIN",  "Linde",                  "リンデ",             "materials", "materials", 4],
  ["FCX",  "Freeport-McMoRan",       "フリーポート",       "materials", "materials", 4],
  ["SHW",  "Sherwin-Williams",       "シャーウィン・ウィリアムズ", "materials", "materials", 4],
  ["APD",  "Air Products",           "エア・プロダクツ",   "materials", "materials", 5],
  ["ECL",  "Ecolab",                 "エコラボ",           "materials", "materials", 5],
  ["DOW",  "Dow Inc",                "ダウ",               "materials", "materials", 5],
  ["DD",   "DuPont",                 "デュポン",           "materials", "materials", 5],
  ["NUE",  "Nucor",                  "ニューコア",         "materials", "materials", 5],
  ["STLD", "Steel Dynamics",         "スチール・ダイナミクス","materials", "materials", 5],
  ["VMC",  "Vulcan Materials",       "バルカン・マテリアルズ","materials", "materials", 5],
  ["MLM",  "Martin Marietta",        "マーチン・マリエッタ","materials", "materials", 5],
  ["PPG",  "PPG Industries",         "PPG",                "materials", "materials", 5],
  ["CTVA", "Corteva",                "コルテバ",           "materials", "materials", 5],
  ["ALB",  "Albemarle",              "アルベマール",       "materials", "materials", 5],
  // 金鉱株 (GICS では素材)
  ["NEM",  "Newmont",                "ニューモント",       "gold", "materials", 3],
  ["AEM",  "Agnico Eagle Mines",     "アグニコ・イーグル", "gold", "materials", 4],
  ["WPM",  "Wheaton Precious Metals","ウィートン",         "gold", "materials", 5],
  ["FNV",  "Franco-Nevada",          "フランコ・ネバダ",   "gold", "materials", 5],
  // 公益
  ["NEE",  "NextEra Energy",         "ネクステラ",         "utilities", "utilities", 4],
  ["SO",   "Southern Company",       "サザン",             "utilities", "utilities", 4],
  ["DUK",  "Duke Energy",            "デューク・エナジー", "utilities", "utilities", 4],
  ["D",    "Dominion Energy",        "ドミニオン",         "utilities", "utilities", 5],
  ["AEP",  "American Electric Power","AEP",                "utilities", "utilities", 5],
  ["EXC",  "Exelon",                 "エクセロン",         "utilities", "utilities", 5],
  ["SRE",  "Sempra",                 "センプラ",           "utilities", "utilities", 5],
  ["XEL",  "Xcel Energy",            "エクセル・エナジー", "utilities", "utilities", 5],
  ["PEG",  "Public Service Enterprise","PSEG",             "utilities", "utilities", 5],
  ["ED",   "Consolidated Edison",    "コンエジソン",       "utilities", "utilities", 5],
  ["CEG",  "Constellation Energy",   "コンステレーション・エナジー", "utilities", "utilities", 4],
  ["VST",  "Vistra",                 "ビストラ",           "utilities", "utilities", 5],
  ["PCG",  "PG&E",                   "PG&E",               "utilities", "utilities", 5],
  // 不動産
  ["PLD",  "Prologis",               "プロロジス",         "realestate", "equity-reits", 4],
  ["AMT",  "American Tower",         "アメリカン・タワー", "realestate", "equity-reits", 4],
  ["EQIX", "Equinix",                "エクイニクス",       "realestate", "equity-reits", 4],
  ["WELL", "Welltower",              "ウェルタワー",       "realestate", "equity-reits", 5],
  ["SPG",  "Simon Property Group",   "サイモン・プロパティ","realestate", "equity-reits", 5],
  ["PSA",  "Public Storage",         "パブリック・ストレージ", "realestate", "equity-reits", 5],
  ["O",    "Realty Income",          "リアルティ・インカム","realestate", "equity-reits", 5],
  ["CCI",  "Crown Castle",           "クラウン・キャッスル","realestate", "equity-reits", 5],
  ["DLR",  "Digital Realty",         "デジタル・リアルティ","realestate", "equity-reits", 5],
  ["VICI", "VICI Properties",        "VICI",               "realestate", "equity-reits", 5],
  ["AVB",  "AvalonBay Communities",  "アバロンベイ",       "realestate", "equity-reits", 5],
  ["EQR",  "Equity Residential",     "エクイティ・レジデンシャル", "realestate", "equity-reits", 5],
  ["CBRE", "CBRE Group",             "CBRE",               "realestate", "real-estate-management", 5],
]);

/* ================================================================== */
/* 日本                                                                */
/* ================================================================== */

/**
 * NEXT FUNDS TOPIX-17 シリーズは 1617 (食品) 〜 1633 (不動産) の連番で、
 * TOPIX-17 業種の公式の並び順に対応している。
 * 以前 1628 を「不動産」としていたが、連番では 1628 は「運輸・物流」で、
 * 不動産は 1633。1628 を運輸 (資本財セル) に移し、1633 を不動産の代表にした。
 */
const JP_SECTOR_ETFS: Instrument[] = [
  inst("1306.T", "NEXT FUNDS TOPIX ETF",        "TOPIX連動",       "JP", "broad", "sector-proxy", "etf", "JPY", { priority: 1 }),
  inst("1615.T", "NEXT FUNDS TOPIX Banks",      "日本 銀行",       "JP", "banks", "sector-proxy", "etf", "JPY", { priority: 2 }),
  inst("1626.T", "NEXT FUNDS 情報通信・サービス","日本 情報通信",   "JP", "tech", "sector-proxy", "etf", "JPY", { priority: 2 }),
  inst("1622.T", "NEXT FUNDS 自動車・輸送機",   "日本 自動車",     "JP", "discretionary", "sector-proxy", "etf", "JPY", { priority: 2 }),
  inst("1625.T", "NEXT FUNDS 電機・精密",       "日本 電機・精密", "JP", "semis", "sector-proxy", "etf", "JPY", { priority: 2 }),
  inst("1617.T", "NEXT FUNDS 食品",             "日本 食品",       "JP", "staples", "sector-proxy", "etf", "JPY", { priority: 3 }),
  inst("1621.T", "NEXT FUNDS 医薬品",           "日本 医薬品",     "JP", "health", "sector-proxy", "etf", "JPY", { priority: 3 }),
  inst("1618.T", "NEXT FUNDS エネルギー資源",   "日本 エネルギー", "JP", "energy", "sector-proxy", "etf", "JPY", { priority: 3 }),
  inst("1620.T", "NEXT FUNDS 素材・化学",       "日本 素材・化学", "JP", "materials", "sector-proxy", "etf", "JPY", { priority: 3 }),
  inst("1633.T", "NEXT FUNDS 不動産",           "日本 不動産",     "JP", "realestate", "sector-proxy", "etf", "JPY", { priority: 3 }),
  inst("1627.T", "NEXT FUNDS 電力・ガス",       "日本 電力・ガス", "JP", "utilities", "sector-proxy", "etf", "JPY", { priority: 3 }),
  inst("1624.T", "NEXT FUNDS 機械",             "日本 機械",       "JP", "industrials", "sector-proxy", "etf", "JPY", { priority: 3 }),
  inst("1632.T", "NEXT FUNDS 金融(除く銀行)",   "日本 金融(除く銀行)", "JP", "financials", "sector-proxy", "etf", "JPY", { priority: 3 }),
];

const JP_ETFS: Instrument[] = etfs("JPY", [
  ["1619.T", "NEXT FUNDS 建設・資材",     "日本 建設・資材",   "JP", "industrials", "topix17:construction", 4],
  ["1623.T", "NEXT FUNDS 鉄鋼・非鉄",     "日本 鉄鋼・非鉄",   "JP", "materials", "topix17:steel-nonferrous", 4],
  ["1628.T", "NEXT FUNDS 運輸・物流",     "日本 運輸・物流",   "JP", "industrials", "topix17:transportation", 4],
  ["1629.T", "NEXT FUNDS 商社・卸売",     "日本 商社・卸売",   "JP", "industrials", "topix17:trading", 4],
  ["1630.T", "NEXT FUNDS 小売",           "日本 小売",         "JP", "discretionary", "topix17:retail", 4],
  ["1631.T", "NEXT FUNDS 銀行",           "日本 銀行 (17業種)","JP", "banks", "topix17:banks", 5],
  ["1321.T", "NEXT FUNDS 日経225連動型",  "日経225 ETF",       "JP", "broad", "index:nikkei225", 2],
  ["2516.T", "東証グロース市場250 ETF",   "グロース250 ETF",   "JP", "broad", "size:small-growth", 4],
  ["1489.T", "NEXT FUNDS 日経高配当株50", "日経高配当50",      "JP", "broad", "factor:dividend", 4],
  ["1343.T", "NEXT FUNDS 東証REIT指数",   "東証REIT ETF",      "JP", "realestate", "industry:reits", 3],
  ["1540.T", "純金上場信託",              "純金信託 (円建て)", "JP", "gold", "physical:gold", 4],
]);

const JP_EQUITIES: Instrument[] = equities("JP", "JPY", [
  // 自動車
  ["7203.T", "Toyota Motor",           "トヨタ自動車",     "discretionary", "autos", 1],
  ["7267.T", "Honda Motor",            "ホンダ",           "discretionary", "autos", 3],
  ["7201.T", "Nissan Motor",           "日産自動車",       "discretionary", "autos", 5],
  ["7269.T", "Suzuki Motor",           "スズキ",           "discretionary", "autos", 4],
  ["7270.T", "Subaru",                 "SUBARU",           "discretionary", "autos", 5],
  ["6902.T", "Denso",                  "デンソー",         "discretionary", "autos", 4],
  ["5108.T", "Bridgestone",            "ブリヂストン",     "discretionary", "autos", 5],
  // 一般消費財 (耐久財・小売・サービス)
  ["6758.T", "Sony Group",             "ソニーグループ",   "discretionary", "consumer-durables", 2],
  ["6752.T", "Panasonic Holdings",     "パナソニック",     "discretionary", "consumer-durables", 5],
  ["7832.T", "Bandai Namco Holdings",  "バンダイナムコ",   "discretionary", "consumer-durables", 5],
  ["9983.T", "Fast Retailing",         "ファーストリテイリング", "discretionary", "discretionary-retail", 2],
  ["9843.T", "Nitori Holdings",        "ニトリ",           "discretionary", "discretionary-retail", 5],
  ["4661.T", "Oriental Land",          "オリエンタルランド","discretionary", "consumer-services", 4],
  // 情報技術
  ["6861.T", "Keyence",                "キーエンス",       "tech", "tech-hardware", 2],
  ["6981.T", "Murata Manufacturing",   "村田製作所",       "tech", "tech-hardware", 3],
  ["6762.T", "TDK",                    "TDK",              "tech", "tech-hardware", 4],
  ["6971.T", "Kyocera",                "京セラ",           "tech", "tech-hardware", 5],
  ["7751.T", "Canon",                  "キヤノン",         "tech", "tech-hardware", 4],
  ["6702.T", "Fujitsu",                "富士通",           "tech", "software-services", 3],
  ["6701.T", "NEC",                    "NEC",              "tech", "software-services", 4],
  ["4307.T", "Nomura Research Institute","野村総合研究所", "software", "software-services", 4],
  ["4704.T", "Trend Micro",            "トレンドマイクロ", "software", "software-services", 5],
  // 半導体
  ["8035.T", "Tokyo Electron",         "東京エレクトロン", "semis", "semis", 2],
  ["6857.T", "Advantest",              "アドバンテスト",   "semis", "semis", 2],
  ["6146.T", "Disco",                  "ディスコ",         "semis", "semis", 3],
  ["6920.T", "Lasertec",               "レーザーテック",   "semis", "semis", 4],
  ["6723.T", "Renesas Electronics",    "ルネサス",         "semis", "semis", 3],
  ["7735.T", "Screen Holdings",        "SCREEN",           "semis", "semis", 5],
  // 通信サービス
  ["9432.T", "NTT",                    "NTT",              "communication", "telecom", 3],
  ["9433.T", "KDDI",                   "KDDI",             "communication", "telecom", 3],
  ["9434.T", "SoftBank Corp",          "ソフトバンク",     "communication", "telecom", 4],
  ["9984.T", "SoftBank Group",         "ソフトバンクG",    "communication", "telecom", 3],
  ["7974.T", "Nintendo",               "任天堂",           "communication", "media-entertainment", 3],
  ["9697.T", "Capcom",                 "カプコン",         "communication", "media-entertainment", 5],
  ["9766.T", "Konami Group",           "コナミG",          "communication", "media-entertainment", 5],
  ["4689.T", "LY Corp",                "LINEヤフー",       "communication", "media-entertainment", 5],
  // 生活必需品
  ["2914.T", "Japan Tobacco",          "JT",               "staples", "food-beverage-tobacco", 3],
  ["2802.T", "Ajinomoto",              "味の素",           "staples", "food-beverage-tobacco", 4],
  ["2502.T", "Asahi Group",            "アサヒGHD",        "staples", "food-beverage-tobacco", 4],
  ["2503.T", "Kirin Holdings",         "キリンHD",         "staples", "food-beverage-tobacco", 5],
  ["2801.T", "Kikkoman",               "キッコーマン",     "staples", "food-beverage-tobacco", 5],
  ["4452.T", "Kao",                    "花王",             "staples", "household-products", 4],
  ["4911.T", "Shiseido",               "資生堂",           "staples", "household-products", 5],
  ["3382.T", "Seven & i Holdings",     "セブン&アイ",      "staples", "staples-retail", 3],
  ["8267.T", "Aeon",                   "イオン",           "staples", "staples-retail", 5],
  // ヘルスケア
  ["4502.T", "Takeda Pharmaceutical",  "武田薬品",         "health", "pharma-biotech", 3],
  ["4568.T", "Daiichi Sankyo",         "第一三共",         "health", "pharma-biotech", 3],
  ["4519.T", "Chugai Pharmaceutical",  "中外製薬",         "health", "pharma-biotech", 3],
  ["4503.T", "Astellas Pharma",        "アステラス製薬",   "health", "pharma-biotech", 4],
  ["4578.T", "Otsuka Holdings",        "大塚HD",           "health", "pharma-biotech", 5],
  ["4523.T", "Eisai",                  "エーザイ",         "health", "pharma-biotech", 5],
  ["7741.T", "Hoya",                   "HOYA",             "health", "health-equipment-services", 4],
  ["4543.T", "Terumo",                 "テルモ",           "health", "health-equipment-services", 4],
  ["7733.T", "Olympus",                "オリンパス",       "health", "health-equipment-services", 5],
  // 銀行
  ["8306.T", "Mitsubishi UFJ",         "三菱UFJ",          "banks", "banks", 2],
  ["8316.T", "Sumitomo Mitsui Financial","三井住友FG",     "banks", "banks", 2],
  ["8411.T", "Mizuho Financial",       "みずほFG",         "banks", "banks", 3],
  ["8308.T", "Resona Holdings",        "りそなHD",         "banks", "banks", 5],
  ["7182.T", "Japan Post Bank",        "ゆうちょ銀行",     "banks", "banks", 5],
  // 金融 (銀行以外)
  ["8766.T", "Tokio Marine",           "東京海上",         "financials", "insurance", 3],
  ["8725.T", "MS&AD Insurance",        "MS&AD",            "financials", "insurance", 4],
  ["8630.T", "Sompo Holdings",         "SOMPO",            "financials", "insurance", 5],
  ["8750.T", "Dai-ichi Life",          "第一生命HD",       "financials", "insurance", 4],
  ["8591.T", "ORIX",                   "オリックス",       "financials", "financial-services", 4],
  ["8604.T", "Nomura Holdings",        "野村HD",           "financials", "financial-services", 4],
  ["8601.T", "Daiwa Securities",       "大和証券G",        "financials", "financial-services", 5],
  ["8697.T", "Japan Exchange Group",   "日本取引所G",      "financials", "financial-services", 5],
  // 資本財 (商社・機械・運輸・サービス)
  ["8058.T", "Mitsubishi Corp",        "三菱商事",         "industrials", "capital-goods", 2],
  ["8031.T", "Mitsui & Co",            "三井物産",         "industrials", "capital-goods", 3],
  ["8001.T", "Itochu",                 "伊藤忠商事",       "industrials", "capital-goods", 3],
  ["8053.T", "Sumitomo Corp",          "住友商事",         "industrials", "capital-goods", 4],
  ["8002.T", "Marubeni",               "丸紅",             "industrials", "capital-goods", 4],
  ["6501.T", "Hitachi",                "日立製作所",       "industrials", "capital-goods", 2],
  ["6503.T", "Mitsubishi Electric",    "三菱電機",         "industrials", "capital-goods", 4],
  ["6367.T", "Daikin Industries",      "ダイキン工業",     "industrials", "capital-goods", 3],
  ["6273.T", "SMC",                    "SMC",              "industrials", "capital-goods", 4],
  ["6954.T", "Fanuc",                  "ファナック",       "industrials", "capital-goods", 4],
  ["6301.T", "Komatsu",                "小松製作所",       "industrials", "capital-goods", 4],
  ["6326.T", "Kubota",                 "クボタ",           "industrials", "capital-goods", 5],
  ["6594.T", "Nidec",                  "ニデック",         "industrials", "capital-goods", 5],
  ["6098.T", "Recruit Holdings",       "リクルート",       "industrials", "commercial-services", 3],
  ["9020.T", "East Japan Railway",     "JR東日本",         "industrials", "transportation", 4],
  ["9022.T", "Central Japan Railway",  "JR東海",           "industrials", "transportation", 5],
  ["9101.T", "Nippon Yusen",           "日本郵船",         "industrials", "transportation", 4],
  ["9104.T", "Mitsui O.S.K. Lines",    "商船三井",         "industrials", "transportation", 5],
  // 防衛・重工
  ["7011.T", "Mitsubishi Heavy Industries","三菱重工業",   "defense", "capital-goods", 2],
  ["7012.T", "Kawasaki Heavy Industries","川崎重工業",     "defense", "capital-goods", 4],
  ["7013.T", "IHI",                    "IHI",              "defense", "capital-goods", 4],
  // 素材
  ["4063.T", "Shin-Etsu Chemical",     "信越化学",         "materials", "materials", 3],
  ["5401.T", "Nippon Steel",           "日本製鉄",         "materials", "materials", 4],
  ["3407.T", "Asahi Kasei",            "旭化成",           "materials", "materials", 5],
  ["4188.T", "Mitsubishi Chemical",    "三菱ケミカルG",    "materials", "materials", 5],
  ["4005.T", "Sumitomo Chemical",      "住友化学",         "materials", "materials", 5],
  ["5713.T", "Sumitomo Metal Mining",  "住友金属鉱山",     "materials", "materials", 4],
  // エネルギー
  ["1605.T", "Inpex",                  "INPEX",            "energy", "energy", 3],
  ["5020.T", "ENEOS Holdings",         "ENEOS",            "energy", "energy", 4],
  // 公益
  ["9501.T", "Tokyo Electric Power",   "東京電力HD",       "utilities", "utilities", 4],
  ["9503.T", "Kansai Electric Power",  "関西電力",         "utilities", "utilities", 4],
  ["9502.T", "Chubu Electric Power",   "中部電力",         "utilities", "utilities", 5],
  ["9531.T", "Tokyo Gas",              "東京ガス",         "utilities", "utilities", 5],
  // 不動産
  ["8801.T", "Mitsui Fudosan",         "三井不動産",       "realestate", "real-estate-management", 3],
  ["8802.T", "Mitsubishi Estate",      "三菱地所",         "realestate", "real-estate-management", 4],
  ["8830.T", "Sumitomo Realty",        "住友不動産",       "realestate", "real-estate-management", 5],
]);

/* ================================================================== */
/* 欧州・英国                                                          */
/* ================================================================== */

const EU_SECTOR_ETFS: Instrument[] = [
  inst("EXV1.DE", "iShares STOXX Europe 600 Banks",       "欧州 銀行",     "EU", "banks", "sector-proxy", "etf", "EUR", { priority: 2 }),
  inst("EXV3.DE", "iShares STOXX Europe 600 Technology",  "欧州 テクノロジー","EU", "tech", "sector-proxy", "etf", "EUR", { priority: 2 }),
  inst("EXV4.DE", "iShares STOXX Europe 600 Health Care", "欧州 ヘルスケア","EU", "health", "sector-proxy", "etf", "EUR", { priority: 2 }),
  inst("EXH1.DE", "iShares STOXX Europe 600 Oil & Gas",   "欧州 石油・ガス","EU", "energy", "sector-proxy", "etf", "EUR", { priority: 3 }),
  inst("EXV6.DE", "iShares STOXX Europe 600 Industrials", "欧州 資本財",   "EU", "industrials", "sector-proxy", "etf", "EUR", { priority: 3 }),
  inst("EXH3.DE", "iShares STOXX Europe 600 Utilities",   "欧州 公益",     "EU", "utilities", "sector-proxy", "etf", "EUR", { priority: 3 }),
];

const EU_EQUITIES: Instrument[] = [
  ...equities("EU", "EUR", [
    // 半導体・情報技術
    ["ASML.AS", "ASML Holding",          "ASML",             "semis", "semis", 2],
    ["ASM.AS",  "ASM International",     "ASMインターナショナル", "semis", "semis", 4],
    ["IFX.DE",  "Infineon Technologies", "インフィニオン",   "semis", "semis", 3],
    ["SAP.DE",  "SAP",                   "SAP",              "software", "software-services", 2],
    ["DSY.PA",  "Dassault Systemes",     "ダッソー・システムズ", "software", "software-services", 5],
    ["CAP.PA",  "Capgemini",             "キャップジェミニ", "tech", "software-services", 5],
    ["NOKIA.HE","Nokia",                 "ノキア",           "tech", "tech-hardware", 5],
    // 資本財・防衛
    ["SIE.DE",  "Siemens",               "シーメンス",       "industrials", "capital-goods", 2],
    ["SU.PA",   "Schneider Electric",    "シュナイダー",     "industrials", "capital-goods", 3],
    ["DG.PA",   "Vinci",                 "ヴァンシ",         "industrials", "capital-goods", 5],
    ["ENR.DE",  "Siemens Energy",        "シーメンス・エナジー", "industrials", "capital-goods", 4],
    ["DHL.DE",  "DHL Group",             "DHL",              "industrials", "transportation", 5],
    ["WKL.AS",  "Wolters Kluwer",        "ウォルターズ・クルワー", "industrials", "commercial-services", 5],
    ["AIR.PA",  "Airbus",                "エアバス",         "defense", "capital-goods", 3],
    ["SAF.PA",  "Safran",                "サフラン",         "defense", "capital-goods", 4],
    ["HO.PA",   "Thales",                "タレス",           "defense", "capital-goods", 4],
    ["RHM.DE",  "Rheinmetall",           "ラインメタル",     "defense", "capital-goods", 3],
    ["MTX.DE",  "MTU Aero Engines",      "MTUエアロ",        "defense", "capital-goods", 5],
    ["LDO.MI",  "Leonardo",              "レオナルド",       "defense", "capital-goods", 4],
    // 一般消費財
    ["MC.PA",   "LVMH",                  "LVMH",             "discretionary", "consumer-durables", 3],
    ["RMS.PA",  "Hermes International",  "エルメス",         "discretionary", "consumer-durables", 4],
    ["KER.PA",  "Kering",                "ケリング",         "discretionary", "consumer-durables", 5],
    ["ADS.DE",  "Adidas",                "アディダス",       "discretionary", "consumer-durables", 5],
    ["MBG.DE",  "Mercedes-Benz Group",   "メルセデス・ベンツ","discretionary", "autos", 4],
    ["BMW.DE",  "BMW",                   "BMW",              "discretionary", "autos", 4],
    ["VOW3.DE", "Volkswagen (Pref)",     "フォルクスワーゲン","discretionary", "autos", 5],
    ["RACE.MI", "Ferrari",               "フェラーリ",       "discretionary", "autos", 4],
    ["STLAM.MI","Stellantis",            "ステランティス",   "discretionary", "autos", 5],
    ["ITX.MC",  "Inditex",               "インディテックス", "discretionary", "discretionary-retail", 4],
    ["PRX.AS",  "Prosus",                "プロサス",         "discretionary", "discretionary-retail", 5],
    // 生活必需品
    ["OR.PA",   "L'Oreal",               "ロレアル",         "staples", "household-products", 4],
    ["HEN3.DE", "Henkel (Pref)",         "ヘンケル",         "staples", "household-products", 5],
    ["BN.PA",   "Danone",                "ダノン",           "staples", "food-beverage-tobacco", 5],
    ["RI.PA",   "Pernod Ricard",         "ペルノ・リカール", "staples", "food-beverage-tobacco", 5],
    ["HEIA.AS", "Heineken",              "ハイネケン",       "staples", "food-beverage-tobacco", 5],
    ["ABI.BR",  "Anheuser-Busch InBev",  "ABインベブ",       "staples", "food-beverage-tobacco", 4],
    ["AD.AS",   "Ahold Delhaize",        "アホールド・デレーズ", "staples", "staples-retail", 5],
    // ヘルスケア
    ["SAN.PA",  "Sanofi",                "サノフィ",         "health", "pharma-biotech", 3],
    ["MRK.DE",  "Merck KGaA",            "メルクKGaA",       "health", "pharma-biotech", 5],
    ["BAYN.DE", "Bayer",                 "バイエル",         "health", "pharma-biotech", 4],
    ["EL.PA",   "EssilorLuxottica",      "エシロールルックスオティカ", "health", "health-equipment-services", 5],
    ["PHIA.AS", "Philips",               "フィリップス",     "health", "health-equipment-services", 5],
    // エネルギー・素材
    ["TTE.PA",  "TotalEnergies",         "トタルエナジーズ", "energy", "energy", 3],
    ["ENI.MI",  "Eni",                   "エニ",             "energy", "energy", 4],
    ["BAS.DE",  "BASF",                  "BASF",             "materials", "materials", 4],
    ["AI.PA",   "Air Liquide",           "エア・リキード",   "materials", "materials", 4],
    // 銀行・金融
    ["BNP.PA",  "BNP Paribas",           "BNPパリバ",        "banks", "banks", 3],
    ["ACA.PA",  "Credit Agricole",       "クレディ・アグリコル", "banks", "banks", 5],
    ["GLE.PA",  "Societe Generale",      "ソシエテ・ジェネラル", "banks", "banks", 5],
    ["DBK.DE",  "Deutsche Bank",         "ドイツ銀行",       "banks", "banks", 4],
    ["INGA.AS", "ING Groep",             "ING",              "banks", "banks", 4],
    ["ISP.MI",  "Intesa Sanpaolo",       "インテーザ・サンパオロ", "banks", "banks", 4],
    ["UCG.MI",  "UniCredit",             "ウニクレディト",   "banks", "banks", 4],
    ["SAN.MC",  "Banco Santander",       "サンタンデール",   "banks", "banks", 4],
    ["BBVA.MC", "BBVA",                  "BBVA",             "banks", "banks", 5],
    ["NDA-FI.HE","Nordea Bank",          "ノルデア",         "banks", "banks", 5],
    ["ALV.DE",  "Allianz",               "アリアンツ",       "financials", "insurance", 3],
    ["MUV2.DE", "Munich Re",             "ミュンヘン再保険", "financials", "insurance", 4],
    ["CS.PA",   "AXA",                   "アクサ",           "financials", "insurance", 4],
    ["G.MI",    "Generali",              "ゼネラリ",         "financials", "insurance", 5],
    ["DB1.DE",  "Deutsche Boerse",       "ドイツ取引所",     "financials", "financial-services", 5],
    ["ADYEN.AS","Adyen",                 "アディエン",       "financials", "financial-services", 5],
    // 通信・公益・不動産
    ["DTE.DE",  "Deutsche Telekom",      "ドイツテレコム",   "communication", "telecom", 3],
    ["ORA.PA",  "Orange",                "オレンジ",         "communication", "telecom", 5],
    ["TEF.MC",  "Telefonica",            "テレフォニカ",     "communication", "telecom", 5],
    ["ENEL.MI", "Enel",                  "エネル",           "utilities", "utilities", 4],
    ["IBE.MC",  "Iberdrola",             "イベルドローラ",   "utilities", "utilities", 4],
    ["EOAN.DE", "E.ON",                  "エーオン",         "utilities", "utilities", 5],
    ["RWE.DE",  "RWE",                   "RWE",              "utilities", "utilities", 5],
    ["VNA.DE",  "Vonovia",               "ボノビア",         "realestate", "real-estate-management", 5],
  ]),
  ...equities("EU", "CHF", [
    ["NESN.SW", "Nestle",                "ネスレ",           "staples", "food-beverage-tobacco", 3],
    ["NOVN.SW", "Novartis",              "ノバルティス",     "health", "pharma-biotech", 3],
    ["ROG.SW",  "Roche Holding",         "ロシュ",           "health", "pharma-biotech", 3],
    ["LONN.SW", "Lonza Group",           "ロンザ",           "health", "pharma-biotech", 5],
    ["UBSG.SW", "UBS Group",             "UBS",              "financials", "financial-services", 4],
    ["ZURN.SW", "Zurich Insurance",      "チューリッヒ保険", "financials", "insurance", 5],
    ["ABBN.SW", "ABB",                   "ABB",              "industrials", "capital-goods", 4],
    ["CFR.SW",  "Richemont",             "リシュモン",       "discretionary", "consumer-durables", 5],
    ["SIKA.SW", "Sika",                  "シーカ",           "materials", "materials", 5],
    ["HOLN.SW", "Holcim",                "ホルシム",         "materials", "materials", 5],
  ]),
  ...equities("EU", "DKK", [
    ["NOVO-B.CO",  "Novo Nordisk",       "ノボノルディスク", "health", "pharma-biotech", 2],
    ["DSV.CO",     "DSV",                "DSV",              "industrials", "transportation", 5],
    ["MAERSK-B.CO","A.P. Moller-Maersk", "マースク",         "industrials", "transportation", 5],
    ["VWS.CO",     "Vestas Wind Systems","ヴェスタス",       "industrials", "capital-goods", 5],
  ]),
  ...equities("EU", "SEK", [
    ["ATCO-A.ST", "Atlas Copco",         "アトラスコプコ",   "industrials", "capital-goods", 4],
    ["VOLV-B.ST", "Volvo",               "ボルボ",           "industrials", "capital-goods", 5],
    ["INVE-B.ST", "Investor AB",         "インベストール",   "financials", "financial-services", 5],
    ["ERIC-B.ST", "Ericsson",            "エリクソン",       "tech", "tech-hardware", 5],
    ["SAAB-B.ST", "Saab",                "サーブ",           "defense", "capital-goods", 4],
  ]),
];

const UK_EQUITIES: Instrument[] = equities("UK", "GBP", [
  ["AZN.L",   "AstraZeneca",           "アストラゼネカ",   "health", "pharma-biotech", 3],
  ["GSK.L",   "GSK",                   "GSK",              "health", "pharma-biotech", 4],
  ["SHEL.L",  "Shell",                 "シェル",           "energy", "energy", 3],
  ["BP.L",    "BP",                    "BP",               "energy", "energy", 4],
  ["HSBA.L",  "HSBC Holdings",         "HSBC",             "banks", "banks", 4],
  ["BARC.L",  "Barclays",              "バークレイズ",     "banks", "banks", 4],
  ["LLOY.L",  "Lloyds Banking Group",  "ロイズ",           "banks", "banks", 5],
  ["NWG.L",   "NatWest Group",         "ナットウエスト",   "banks", "banks", 5],
  ["STAN.L",  "Standard Chartered",    "スタンダード・チャータード", "banks", "banks", 5],
  ["ULVR.L",  "Unilever",              "ユニリーバ",       "staples", "household-products", 4],
  ["DGE.L",   "Diageo",                "ディアジオ",       "staples", "food-beverage-tobacco", 5],
  ["BATS.L",  "British American Tobacco","BAT",            "staples", "food-beverage-tobacco", 5],
  ["IMB.L",   "Imperial Brands",       "インペリアル・ブランズ", "staples", "food-beverage-tobacco", 5],
  ["TSCO.L",  "Tesco",                 "テスコ",           "staples", "staples-retail", 5],
  ["RIO.L",   "Rio Tinto",             "リオ・ティント",   "materials", "materials", 3],
  ["GLEN.L",  "Glencore",              "グレンコア",       "materials", "materials", 4],
  ["AAL.L",   "Anglo American",        "アングロ・アメリカン", "materials", "materials", 5],
  ["LSEG.L",  "London Stock Exchange Group","LSEG",        "financials", "financial-services", 4],
  ["III.L",   "3i Group",              "3i",               "financials", "financial-services", 5],
  ["PRU.L",   "Prudential plc",        "プルーデンシャル (英)", "financials", "insurance", 5],
  ["LGEN.L",  "Legal & General",       "リーガル&ジェネラル", "financials", "insurance", 5],
  ["REL.L",   "RELX",                  "RELX",             "industrials", "commercial-services", 4],
  ["EXPN.L",  "Experian",              "エクスペリアン",   "industrials", "commercial-services", 5],
  ["RR.L",    "Rolls-Royce Holdings",  "ロールス・ロイス", "defense", "capital-goods", 3],
  ["BA.L",    "BAE Systems",           "BAEシステムズ",    "defense", "capital-goods", 3],
  ["CPG.L",   "Compass Group",         "コンパス",         "discretionary", "consumer-services", 5],
  ["NG.L",    "National Grid",         "ナショナル・グリッド", "utilities", "utilities", 4],
  ["SSE.L",   "SSE",                   "SSE",              "utilities", "utilities", 5],
  ["VOD.L",   "Vodafone Group",        "ボーダフォン",     "communication", "telecom", 5],
]);

/* ================================================================== */
/* 中華圏・アジア                                                      */
/* ================================================================== */

const HK_EQUITIES: Instrument[] = equities("HK", "HKD", [
  ["0700.HK", "Tencent Holdings",      "テンセント",       "communication", "media-entertainment", 2],
  ["9988.HK", "Alibaba Group",         "アリババ",         "discretionary", "discretionary-retail", 3],
  ["3690.HK", "Meituan",               "美団",             "discretionary", "consumer-services", 4],
  ["9618.HK", "JD.com",                "京東",             "discretionary", "discretionary-retail", 5],
  ["2020.HK", "Anta Sports",           "安踏体育",         "discretionary", "consumer-durables", 5],
  ["0027.HK", "Galaxy Entertainment",  "ギャラクシー",     "discretionary", "consumer-services", 5],
  ["1211.HK", "BYD Company",           "BYD",              "discretionary", "autos", 3],
  ["0175.HK", "Geely Automobile",      "吉利汽車",         "discretionary", "autos", 5],
  ["2015.HK", "Li Auto",               "理想汽車",         "discretionary", "autos", 5],
  ["9868.HK", "XPeng",                 "小鵬汽車",         "discretionary", "autos", 5],
  ["1810.HK", "Xiaomi",                "シャオミ",         "tech", "tech-hardware", 3],
  ["0981.HK", "SMIC",                  "SMIC",             "semis", "semis", 4],
  ["9999.HK", "NetEase",               "網易",             "communication", "media-entertainment", 4],
  ["9888.HK", "Baidu",                 "百度",             "communication", "media-entertainment", 4],
  ["1024.HK", "Kuaishou Technology",   "快手",             "communication", "media-entertainment", 5],
  ["0941.HK", "China Mobile",          "中国移動",         "communication", "telecom", 3],
  ["1299.HK", "AIA Group",             "AIA",              "financials", "insurance", 3],
  ["2318.HK", "Ping An Insurance (H)", "中国平安 (H)",     "financials", "insurance", 4],
  ["0388.HK", "Hong Kong Exchanges",   "香港取引所",       "financials", "financial-services", 4],
  ["0939.HK", "China Construction Bank (H)","中国建設銀行 (H)", "banks", "banks", 3],
  ["1398.HK", "ICBC (H)",              "中国工商銀行 (H)", "banks", "banks", 4],
  ["3988.HK", "Bank of China (H)",     "中国銀行 (H)",     "banks", "banks", 5],
  ["0883.HK", "CNOOC",                 "中国海洋石油",     "energy", "energy", 4],
  ["0857.HK", "PetroChina (H)",        "ペトロチャイナ (H)","energy", "energy", 5],
  ["9633.HK", "Nongfu Spring",         "農夫山泉",         "staples", "food-beverage-tobacco", 5],
  ["2269.HK", "WuXi Biologics",        "薬明生物",         "health", "pharma-biotech", 5],
  ["0016.HK", "Sun Hung Kai Properties","新鴻基地産",      "realestate", "real-estate-management", 4],
  ["1113.HK", "CK Asset Holdings",     "長江実業",         "realestate", "real-estate-management", 5],
  ["0002.HK", "CLP Holdings",          "中電控股",         "utilities", "utilities", 5],
  ["0003.HK", "Hong Kong & China Gas", "香港中華煤気",     "utilities", "utilities", 5],
]);

const CN_EQUITIES: Instrument[] = equities("CN", "CNY", [
  ["600519.SS", "Kweichow Moutai",     "貴州茅台",         "staples", "food-beverage-tobacco", 2],
  ["000858.SZ", "Wuliangye Yibin",     "五糧液",           "staples", "food-beverage-tobacco", 4],
  ["300750.SZ", "CATL",                "寧徳時代 (CATL)",  "industrials", "capital-goods", 2],
  ["601318.SS", "Ping An Insurance (A)","中国平安 (A)",    "financials", "insurance", 3],
  ["600036.SS", "China Merchants Bank","招商銀行",         "banks", "banks", 3],
  ["601398.SS", "ICBC (A)",            "中国工商銀行 (A)", "banks", "banks", 4],
  ["000333.SZ", "Midea Group",         "美的集団",         "discretionary", "consumer-durables", 3],
  ["000651.SZ", "Gree Electric",       "格力電器",         "discretionary", "consumer-durables", 5],
  ["002594.SZ", "BYD (A)",             "BYD (A)",          "discretionary", "autos", 4],
  ["601899.SS", "Zijin Mining",        "紫金鉱業",         "materials", "materials", 4],
  ["600900.SS", "China Yangtze Power", "長江電力",         "utilities", "utilities", 4],
  ["600276.SS", "Jiangsu Hengrui Pharma","恒瑞医薬",       "health", "pharma-biotech", 5],
  ["601857.SS", "PetroChina (A)",      "ペトロチャイナ (A)","energy", "energy", 5],
  ["688981.SS", "SMIC (A)",            "SMIC (A)",         "semis", "semis", 5],
]);

const IN_EQUITIES: Instrument[] = equities("IN", "INR", [
  ["RELIANCE.NS",  "Reliance Industries", "リライアンス",   "energy", "energy", 2],
  ["ONGC.NS",      "Oil & Natural Gas Corp","ONGC",          "energy", "energy", 5],
  ["TCS.NS",       "Tata Consultancy Services","TCS",        "software", "software-services", 3],
  ["INFY.NS",      "Infosys",             "インフォシス",   "software", "software-services", 3],
  ["HCLTECH.NS",   "HCL Technologies",    "HCLテクノロジーズ","software", "software-services", 5],
  ["WIPRO.NS",     "Wipro",               "ウィプロ",       "software", "software-services", 5],
  ["HDFCBANK.NS",  "HDFC Bank",           "HDFC銀行",       "banks", "banks", 2],
  ["ICICIBANK.NS", "ICICI Bank",          "ICICI銀行",      "banks", "banks", 3],
  ["SBIN.NS",      "State Bank of India", "インドステイト銀行", "banks", "banks", 4],
  ["KOTAKBANK.NS", "Kotak Mahindra Bank", "コタック・マヒンドラ銀行", "banks", "banks", 5],
  ["AXISBANK.NS",  "Axis Bank",           "アクシス銀行",   "banks", "banks", 5],
  ["BAJFINANCE.NS","Bajaj Finance",       "バジャジ・ファイナンス", "financials", "financial-services", 5],
  ["BHARTIARTL.NS","Bharti Airtel",       "バーティ・エアテル", "communication", "telecom", 4],
  ["HINDUNILVR.NS","Hindustan Unilever",  "ヒンドゥスタン・ユニリーバ", "staples", "household-products", 4],
  ["ITC.NS",       "ITC",                 "ITC",            "staples", "food-beverage-tobacco", 4],
  ["LT.NS",        "Larsen & Toubro",     "ラーセン&トゥブロ", "industrials", "capital-goods", 4],
  ["MARUTI.NS",    "Maruti Suzuki",       "マルチ・スズキ", "discretionary", "autos", 4],
  ["M&M.NS",       "Mahindra & Mahindra", "マヒンドラ&マヒンドラ", "discretionary", "autos", 5],
  ["TITAN.NS",     "Titan Company",       "タイタン",       "discretionary", "consumer-durables", 5],
  ["SUNPHARMA.NS", "Sun Pharmaceutical",  "サン・ファーマ", "health", "pharma-biotech", 5],
  ["ASIANPAINT.NS","Asian Paints",        "アジアン・ペインツ", "materials", "materials", 5],
  ["ULTRACEMCO.NS","UltraTech Cement",    "ウルトラテック・セメント", "materials", "materials", 5],
  ["NTPC.NS",      "NTPC",                "NTPC",           "utilities", "utilities", 5],
  ["POWERGRID.NS", "Power Grid Corp",     "パワーグリッド", "utilities", "utilities", 5],
]);

const KR_EQUITIES: Instrument[] = equities("KR", "KRW", [
  ["005930.KS", "Samsung Electronics", "サムスン電子",     "semis", "tech-hardware", 2],
  ["000660.KS", "SK hynix",            "SKハイニックス",   "semis", "semis", 2],
  ["006400.KS", "Samsung SDI",         "サムスンSDI",      "tech", "tech-hardware", 5],
  ["005380.KS", "Hyundai Motor",       "現代自動車",       "discretionary", "autos", 3],
  ["000270.KS", "Kia",                 "起亜",             "discretionary", "autos", 4],
  ["012330.KS", "Hyundai Mobis",       "現代モービス",     "discretionary", "autos", 5],
  ["035420.KS", "NAVER",               "NAVER",            "communication", "media-entertainment", 4],
  ["035720.KS", "Kakao",               "カカオ",           "communication", "media-entertainment", 5],
  ["051910.KS", "LG Chem",             "LG化学",           "materials", "materials", 4],
  ["005490.KS", "POSCO Holdings",      "POSCOホールディングス", "materials", "materials", 5],
  ["105560.KS", "KB Financial Group",  "KB金融",           "banks", "banks", 4],
  ["055550.KS", "Shinhan Financial",   "新韓金融",         "banks", "banks", 5],
  ["207940.KS", "Samsung Biologics",   "サムスンバイオロジクス", "health", "pharma-biotech", 4],
  ["068270.KS", "Celltrion",           "セルトリオン",     "health", "pharma-biotech", 5],
  ["012450.KS", "Hanwha Aerospace",    "ハンファ・エアロスペース", "defense", "capital-goods", 4],
]);

const TW_EQUITIES: Instrument[] = equities("TW", "TWD", [
  ["2330.TW", "TSMC",                  "TSMC",             "semis", "semis", 1],
  ["2454.TW", "MediaTek",              "メディアテック",   "semis", "semis", 3],
  ["2303.TW", "United Microelectronics","UMC",             "semis", "semis", 5],
  ["3711.TW", "ASE Technology",        "ASEテクノロジー",  "semis", "semis", 5],
  ["2317.TW", "Hon Hai Precision",     "鴻海精密 (フォックスコン)", "tech", "tech-hardware", 2],
  ["2308.TW", "Delta Electronics",     "台達電子",         "tech", "tech-hardware", 4],
  ["2382.TW", "Quanta Computer",       "広達電脳",         "tech", "tech-hardware", 4],
  ["2357.TW", "Asustek Computer",      "ASUS",             "tech", "tech-hardware", 5],
  ["3008.TW", "Largan Precision",      "大立光電",         "tech", "tech-hardware", 5],
  ["2412.TW", "Chunghwa Telecom",      "中華電信",         "communication", "telecom", 5],
  ["2891.TW", "CTBC Financial",        "中国信託金控",     "banks", "banks", 5],
  ["1301.TW", "Formosa Plastics",      "台湾プラスチック", "materials", "materials", 5],
  ["2002.TW", "China Steel",           "中国鋼鉄",         "materials", "materials", 5],
]);

/* ================================================================== */
/* 豪州・カナダ・ブラジル                                              */
/* ================================================================== */

const AU_EQUITIES: Instrument[] = equities("AU", "AUD", [
  ["BHP.AX", "BHP Group",              "BHP",              "materials", "materials", 2],
  ["RIO.AX", "Rio Tinto (AU)",         "リオ・ティント (豪)", "materials", "materials", 4],
  ["FMG.AX", "Fortescue",              "フォーテスキュー", "materials", "materials", 4],
  ["NST.AX", "Northern Star Resources","ノーザンスター",   "gold", "materials", 5],
  ["CBA.AX", "Commonwealth Bank",      "コモンウェルス銀行", "banks", "banks", 3],
  ["NAB.AX", "National Australia Bank","ナショナルオーストラリア銀行", "banks", "banks", 4],
  ["WBC.AX", "Westpac Banking",        "ウエストパック",   "banks", "banks", 4],
  ["ANZ.AX", "ANZ Group",              "ANZ",              "banks", "banks", 5],
  ["MQG.AX", "Macquarie Group",        "マッコーリー",     "financials", "financial-services", 4],
  ["CSL.AX", "CSL",                    "CSL",              "health", "pharma-biotech", 3],
  ["WDS.AX", "Woodside Energy",        "ウッドサイド",     "energy", "energy", 4],
  ["WES.AX", "Wesfarmers",             "ウェスファーマーズ", "discretionary", "discretionary-retail", 4],
  ["ALL.AX", "Aristocrat Leisure",     "アリストクラト",   "discretionary", "consumer-services", 5],
  ["WOW.AX", "Woolworths Group",       "ウールワース",     "staples", "staples-retail", 5],
  ["TLS.AX", "Telstra",                "テルストラ",       "communication", "telecom", 5],
  ["TCL.AX", "Transurban",             "トランスアーバン", "industrials", "transportation", 5],
  ["GMG.AX", "Goodman Group",          "グッドマン",       "realestate", "equity-reits", 5],
  ["XRO.AX", "Xero",                   "ゼロ",             "software", "software-services", 5],
]);

const CA_EQUITIES: Instrument[] = equities("CA", "CAD", [
  ["RY.TO",   "Royal Bank of Canada",  "ロイヤル・バンク・オブ・カナダ", "banks", "banks", 3],
  ["TD.TO",   "Toronto-Dominion Bank", "TD銀行",           "banks", "banks", 3],
  ["BNS.TO",  "Bank of Nova Scotia",   "ノバスコシア銀行", "banks", "banks", 5],
  ["BMO.TO",  "Bank of Montreal",      "モントリオール銀行", "banks", "banks", 5],
  ["CM.TO",   "CIBC",                  "CIBC",             "banks", "banks", 5],
  ["BN.TO",   "Brookfield Corp",       "ブルックフィールド", "financials", "financial-services", 4],
  ["MFC.TO",  "Manulife Financial",    "マニュライフ",     "financials", "insurance", 5],
  ["ENB.TO",  "Enbridge",              "エンブリッジ",     "energy", "energy", 3],
  ["CNQ.TO",  "Canadian Natural Resources","カナディアン・ナチュラル", "energy", "energy", 4],
  ["SU.TO",   "Suncor Energy",         "サンコア",         "energy", "energy", 5],
  ["TRP.TO",  "TC Energy",             "TCエナジー",       "energy", "energy", 5],
  ["CNR.TO",  "Canadian National Railway","カナディアン・ナショナル鉄道", "industrials", "transportation", 4],
  ["CP.TO",   "Canadian Pacific Kansas City","CPKC",       "industrials", "transportation", 5],
  ["SHOP.TO", "Shopify",               "ショッピファイ",   "software", "software-services", 3],
  ["CSU.TO",  "Constellation Software","コンステレーション・ソフトウェア", "software", "software-services", 5],
  ["ATD.TO",  "Alimentation Couche-Tard","クシュタール",   "staples", "staples-retail", 5],
  ["L.TO",    "Loblaw Companies",      "ロブロー",         "staples", "staples-retail", 5],
  ["NTR.TO",  "Nutrien",               "ニュートリエン",   "materials", "materials", 5],
  ["FTS.TO",  "Fortis",                "フォーティス",     "utilities", "utilities", 5],
]);

const BR_EQUITIES: Instrument[] = equities("BR", "BRL", [
  ["PETR4.SA", "Petrobras (Pref)",     "ペトロブラス",     "energy", "energy", 3],
  ["VALE3.SA", "Vale",                 "ヴァーレ",         "materials", "materials", 3],
  ["SUZB3.SA", "Suzano",               "スザノ",           "materials", "materials", 5],
  ["ITUB4.SA", "Itau Unibanco (Pref)", "イタウ・ウニバンコ", "banks", "banks", 4],
  ["BBDC4.SA", "Bradesco (Pref)",      "ブラデスコ",       "banks", "banks", 5],
  ["BBAS3.SA", "Banco do Brasil",      "ブラジル銀行",     "banks", "banks", 5],
  ["B3SA3.SA", "B3",                   "B3 (ブラジル取引所)", "financials", "financial-services", 5],
  ["BPAC11.SA","BTG Pactual",          "BTGパクチュアル",  "financials", "financial-services", 5],
  ["ABEV3.SA", "Ambev",                "アンベブ",         "staples", "food-beverage-tobacco", 4],
  ["WEGE3.SA", "WEG",                  "WEG",              "industrials", "capital-goods", 4],
  ["RENT3.SA", "Localiza",             "ローカリーザ",     "industrials", "transportation", 5],
  ["ELET3.SA", "Eletrobras",           "エレトロブラス",   "utilities", "utilities", 5],
]);

/* ================================================================== */
/* 国・地域 ETF (米国上場、USD 建て)                                   */
/* ================================================================== */

const COUNTRY_PROXIES: Instrument[] = [
  inst("EEM",  "iShares MSCI Emerging Markets","新興国株","EM","broad","sector-proxy","etf","USD", { stooq: "eem.us", priority: 3 }),
  inst("EWZ",  "iShares MSCI Brazil",     "ブラジル株", "BR", "broad", "sector-proxy", "etf", "USD", { stooq: "ewz.us", priority: 4 }),
  inst("EWA",  "iShares MSCI Australia",  "豪州株",     "AU", "broad", "sector-proxy", "etf", "USD", { stooq: "ewa.us", priority: 4 }),
  inst("EWC",  "iShares MSCI Canada",     "カナダ株",   "CA", "broad", "sector-proxy", "etf", "USD", { stooq: "ewc.us", priority: 4 }),
  inst("INDA", "iShares MSCI India",      "インド株",   "IN", "broad", "sector-proxy", "etf", "USD", { priority: 3 }),
  inst("EWY",  "iShares MSCI South Korea","韓国株",     "KR", "broad", "sector-proxy", "etf", "USD", { priority: 3 }),
  inst("EWT",  "iShares MSCI Taiwan",     "台湾株",     "TW", "broad", "sector-proxy", "etf", "USD", { priority: 3 }),
  inst("MCHI", "iShares MSCI China",      "中国株",     "CN", "broad", "sector-proxy", "etf", "USD", { priority: 3 }),
  inst("EWH",  "iShares MSCI Hong Kong",  "香港株",     "HK", "broad", "sector-proxy", "etf", "USD", { priority: 3 }),
  inst("EWU",  "iShares MSCI United Kingdom","英国株",  "UK", "broad", "sector-proxy", "etf", "USD", { priority: 3 }),
  inst("VGK",  "Vanguard FTSE Europe",    "欧州株",     "EU", "broad", "sector-proxy", "etf", "USD", { priority: 3 }),
];

const COUNTRY_ETFS: Instrument[] = etfs("USD", [
  ["EWJ",  "iShares MSCI Japan",          "日本株 (ドル建て)", "JP", "broad", "country:japan", 3],
  ["DXJ",  "WisdomTree Japan Hedged Equity","日本株 為替ヘッジ", "JP", "broad", "country:japan-hedged", 5],
  ["EWG",  "iShares MSCI Germany",        "ドイツ株",   "EU", "broad", "country:germany", 4],
  ["EWQ",  "iShares MSCI France",         "フランス株", "EU", "broad", "country:france", 4],
  ["EWI",  "iShares MSCI Italy",          "イタリア株", "EU", "broad", "country:italy", 5],
  ["EWP",  "iShares MSCI Spain",          "スペイン株", "EU", "broad", "country:spain", 5],
  ["EWN",  "iShares MSCI Netherlands",    "オランダ株", "EU", "broad", "country:netherlands", 5],
  ["EWL",  "iShares MSCI Switzerland",    "スイス株",   "EU", "broad", "country:switzerland", 4],
  ["EWD",  "iShares MSCI Sweden",         "スウェーデン株", "EU", "broad", "country:sweden", 5],
  ["EZU",  "iShares MSCI Eurozone",       "ユーロ圏株", "EU", "broad", "region:eurozone", 4],
  ["FXI",  "iShares China Large-Cap",     "中国大型株 (H株)", "HK", "broad", "country:china-h", 3],
  ["KWEB", "KraneShares CSI China Internet","中国インターネット", "CN", "broad", "theme:china-internet", 4],
  ["ASHR", "Xtrackers Harvest CSI 300",   "中国A株 (CSI300)", "CN", "broad", "country:china-a", 4],
  ["EWW",  "iShares MSCI Mexico",         "メキシコ株", "EM", "broad", "country:mexico", 4],
  ["EZA",  "iShares MSCI South Africa",   "南アフリカ株", "EM", "broad", "country:south-africa", 5],
  ["TUR",  "iShares MSCI Turkey",         "トルコ株",   "EM", "broad", "country:turkey", 5],
  ["EIDO", "iShares MSCI Indonesia",      "インドネシア株", "EM", "broad", "country:indonesia", 5],
  ["THD",  "iShares MSCI Thailand",       "タイ株",     "EM", "broad", "country:thailand", 5],
  ["EWM",  "iShares MSCI Malaysia",       "マレーシア株", "EM", "broad", "country:malaysia", 5],
  ["EPHE", "iShares MSCI Philippines",    "フィリピン株", "EM", "broad", "country:philippines", 5],
  ["VNM",  "VanEck Vietnam",              "ベトナム株", "EM", "broad", "country:vietnam", 5],
  ["ECH",  "iShares MSCI Chile",          "チリ株",     "EM", "broad", "country:chile", 5],
  ["EPU",  "iShares MSCI Peru",           "ペルー株",   "EM", "broad", "country:peru", 5],
  ["ARGT", "Global X MSCI Argentina",     "アルゼンチン株", "EM", "broad", "country:argentina", 5],
  ["EPOL", "iShares MSCI Poland",         "ポーランド株", "EM", "broad", "country:poland", 5],
  ["KSA",  "iShares MSCI Saudi Arabia",   "サウジ株",   "EM", "broad", "country:saudi-arabia", 5],
  ["VWO",  "Vanguard FTSE Emerging Markets","新興国株 (VWO)", "EM", "broad", "region:emerging", 4],
  ["EMB",  "iShares JP Morgan USD EM Bond","新興国ドル建て債", "EM", "bonds", "credit:em-sovereign", 4],
  ["EWS",  "iShares MSCI Singapore",      "シンガポール株", "GLOBAL", "broad", "country:singapore", 5],
  ["EIS",  "iShares MSCI Israel",         "イスラエル株", "GLOBAL", "broad", "country:israel", 5],
  ["EFA",  "iShares MSCI EAFE",           "先進国株 (除く北米)", "GLOBAL", "broad", "region:eafe", 3],
  ["VEA",  "Vanguard FTSE Developed Markets","先進国株 (VEA)", "GLOBAL", "broad", "region:developed", 5],
  ["VT",   "Vanguard Total World Stock",  "全世界株 (VT)", "GLOBAL", "broad", "region:world", 4],
  ["AAXJ", "iShares MSCI All Country Asia ex Japan","アジア株 (除く日本)", "GLOBAL", "broad", "region:asia-ex-japan", 5],
  ["VNQI", "Vanguard Global ex-US Real Estate","海外 REIT", "GLOBAL", "realestate", "industry:reits", 5],
  ["BNDX", "Vanguard Total International Bond","海外債券 (ヘッジ)", "GLOBAL", "bonds", "duration:total", 5],
]);

/* ---------------- 現地上場の地域代表 ETF ---------------- */
const LOCAL_ETFS: Instrument[] = [
  ...etfs("HKD", [
    ["2800.HK", "Tracker Fund of Hong Kong", "盈富基金 (ハンセン)", "HK", "broad", "index:hang-seng", 4],
    ["3033.HK", "CSOP Hang Seng TECH Index ETF", "ハンセンテック ETF", "HK", "tech", "index:hang-seng-tech", 4],
  ]),
  ...etfs("CAD", [
    ["XIU.TO", "iShares S&P/TSX 60", "TSX60 ETF", "CA", "broad", "index:tsx60", 5],
  ]),
];

/* ---------------- コモディティ ETF ---------------- */
const COMMODITY_ETFS: Instrument[] = [
  inst("DBC", "Invesco DB Commodity Index", "コモディティ総合", "GLOBAL", "commodities", "sector-proxy", "etf", "USD", { priority: 2 }),
  ...etfs("USD", [
    ["USO",  "United States Oil Fund",      "原油 ETF",     "GLOBAL", "commodities", "energy:crude", 3],
    ["UNG",  "United States Natural Gas",   "天然ガス ETF", "GLOBAL", "commodities", "energy:natgas", 4],
    ["DBA",  "Invesco DB Agriculture",      "農産物 ETF",   "GLOBAL", "commodities", "agriculture", 4],
    ["CPER", "United States Copper Index",  "銅 ETF",       "GLOBAL", "commodities", "metals:copper", 4],
  ]),
];

/* ================================================================== */
/* 暗号資産                                                            */
/* ================================================================== */

/** 暗号資産の現物 (ビットコインが代表、他はセルの構成要素) */
const CRYPTO: Instrument[] = [
  inst("BTC-USD", "Bitcoin",  "ビットコイン",   "GLOBAL", "crypto", "sector-proxy", "crypto", "USD", { priority: 2 }),
  inst("ETH-USD", "Ethereum", "イーサリアム",   "GLOBAL", "crypto", "constituent", "crypto", "USD", { priority: 3 }),
  inst("SOL-USD", "Solana",   "ソラナ",         "GLOBAL", "crypto", "constituent", "crypto", "USD", { priority: 4 }),
  inst("XRP-USD", "XRP",      "XRP",            "GLOBAL", "crypto", "constituent", "crypto", "USD", { priority: 4 }),
  inst("ADA-USD", "Cardano",  "カルダノ",       "GLOBAL", "crypto", "constituent", "crypto", "USD", { priority: 5 }),
  inst("DOGE-USD","Dogecoin", "ドージコイン",   "GLOBAL", "crypto", "constituent", "crypto", "USD", { priority: 5 }),
];

/* ================================================================== */
/* ベンチマーク・マクロ                                                */
/* ================================================================== */

/* ---------------- ベンチマーク指数 ---------------- */
const BENCHMARKS: Instrument[] = [
  inst("^GSPC",     "S&P 500",        "S&P 500",        "US", "broad", "benchmark", "index", "USD", { priority: 0 }),
  inst("^IXIC",     "NASDAQ Composite","NASDAQ総合",     "US", "broad", "benchmark", "index", "USD", { priority: 1 }),
  inst("^RUT",      "Russell 2000",   "ラッセル2000",   "US", "broad", "benchmark", "index", "USD", { priority: 2 }),
  inst("^N225",     "Nikkei 225",     "日経平均",       "JP", "broad", "benchmark", "index", "JPY", { priority: 0 }),
  inst("^TOPX",     "TOPIX",          "TOPIX",          "JP", "broad", "benchmark", "index", "JPY", { priority: 2 }),
  inst("^STOXX50E", "EURO STOXX 50",  "ユーロ・ストックス50", "EU", "broad", "benchmark", "index", "EUR", { priority: 1 }),
  inst("^GDAXI",    "DAX",            "DAX",            "EU", "broad", "benchmark", "index", "EUR", { priority: 2 }),
  inst("^FTSE",     "FTSE 100",       "FTSE 100",       "UK", "broad", "benchmark", "index", "GBP", { priority: 2 }),
  inst("^HSI",      "Hang Seng",      "ハンセン",       "HK", "broad", "benchmark", "index", "HKD", { priority: 2 }),
  inst("000001.SS", "Shanghai Composite","上海総合",     "CN", "broad", "benchmark", "index", "CNY", { priority: 2 }),
  inst("^BSESN",    "SENSEX",         "SENSEX",         "IN", "broad", "benchmark", "index", "INR", { priority: 3 }),
  inst("^KS11",     "KOSPI",          "KOSPI",          "KR", "broad", "benchmark", "index", "KRW", { priority: 3 }),
  inst("^TWII",     "TAIEX",          "台湾加権",       "TW", "broad", "benchmark", "index", "TWD", { priority: 3 }),
  inst("^AXJO",     "S&P/ASX 200",    "ASX 200",        "AU", "broad", "benchmark", "index", "AUD", { priority: 4 }),
  inst("^GSPTSE",   "S&P/TSX",        "TSX総合",        "CA", "broad", "benchmark", "index", "CAD", { priority: 4 }),
  inst("^BVSP",     "Bovespa",        "ボベスパ",       "BR", "broad", "benchmark", "index", "BRL", { priority: 4 }),
  inst("ACWI",      "MSCI ACWI ETF",  "全世界株",       "GLOBAL", "broad", "benchmark", "etf", "USD", { stooq: "acwi.us", priority: 3 }),
];

/* ---------------- マクロ (レジーム判定の入力) ---------------- */
const MACRO: Instrument[] = [
  inst("^VIX",       "CBOE Volatility Index", "VIX恐怖指数",   "US", "macro", "macro", "index", "USD", { priority: 0 }),
  inst("^TNX",       "US 10Y Treasury Yield", "米10年金利",    "US", "macro", "macro", "rate", "USD", { priority: 0 }),
  inst("^FVX",       "US 5Y Treasury Yield",  "米5年金利",     "US", "macro", "macro", "rate", "USD", { priority: 3 }),
  inst("^IRX",       "US 13W Treasury Bill",  "米3ヶ月金利",   "US", "macro", "macro", "rate", "USD", { priority: 3 }),
  inst("^TYX",       "US 30Y Treasury Yield", "米30年金利",    "US", "macro", "macro", "rate", "USD", { priority: 3 }),
  inst("DX-Y.NYB",   "US Dollar Index",       "ドル指数",      "US", "macro", "macro", "fx", "USD", { priority: 1 }),
  inst("CL=F",       "WTI Crude Oil",         "WTI原油",       "GLOBAL", "macro", "macro", "commodity", "USD", { priority: 1 }),
  inst("BZ=F",       "Brent Crude Oil",       "ブレント原油",  "GLOBAL", "macro", "macro", "commodity", "USD", { priority: 3 }),
  inst("NG=F",       "Natural Gas Futures",   "天然ガス先物",  "GLOBAL", "macro", "macro", "commodity", "USD", { priority: 3 }),
  inst("GC=F",       "Gold Futures",          "金先物",        "GLOBAL", "macro", "macro", "commodity", "USD", { priority: 1 }),
  inst("SI=F",       "Silver Futures",        "銀先物",        "GLOBAL", "macro", "macro", "commodity", "USD", { priority: 3 }),
  inst("PL=F",       "Platinum Futures",      "プラチナ先物",  "GLOBAL", "macro", "macro", "commodity", "USD", { priority: 4 }),
  inst("HG=F",       "Copper Futures",        "銅先物",        "GLOBAL", "macro", "macro", "commodity", "USD", { priority: 2 }),
  inst("ZC=F",       "Corn Futures",          "トウモロコシ先物", "GLOBAL", "macro", "macro", "commodity", "USD", { priority: 4 }),
  inst("ZW=F",       "Wheat Futures",         "小麦先物",      "GLOBAL", "macro", "macro", "commodity", "USD", { priority: 4 }),
  inst("ZS=F",       "Soybean Futures",       "大豆先物",      "GLOBAL", "macro", "macro", "commodity", "USD", { priority: 4 }),
  inst("TLT",        "iShares 20+ Yr Treasury","米長期国債ETF", "US", "macro", "macro", "etf", "USD", { stooq: "tlt.us", priority: 2 }),
  inst("HYG",        "iShares High Yield Corp","ハイイールド債","US", "macro", "macro", "etf", "USD", { stooq: "hyg.us", priority: 2 }),
  inst("LQD",        "iShares Investment Grade","投資適格社債", "US", "macro", "macro", "etf", "USD", { stooq: "lqd.us", priority: 3 }),
  inst("USDJPY=X",   "USD/JPY",               "ドル円",        "JP", "macro", "macro", "fx", "JPY", { priority: 1 }),
  inst("EURJPY=X",   "EUR/JPY",               "ユーロ円",      "JP", "macro", "macro", "fx", "JPY", { priority: 4 }),
  inst("EURUSD=X",   "EUR/USD",               "ユーロドル",    "EU", "macro", "macro", "fx", "USD", { priority: 3 }),
  inst("USDCHF=X",   "USD/CHF",               "ドルスイスフラン", "EU", "macro", "macro", "fx", "CHF", { priority: 5 }),
  inst("GBPUSD=X",   "GBP/USD",               "ポンドドル",    "UK", "macro", "macro", "fx", "USD", { priority: 4 }),
  inst("USDCNY=X",   "USD/CNY",               "ドル人民元",    "CN", "macro", "macro", "fx", "CNY", { priority: 4 }),
  inst("USDINR=X",   "USD/INR",               "ドルルピー",    "IN", "macro", "macro", "fx", "INR", { priority: 5 }),
  inst("USDKRW=X",   "USD/KRW",               "ドルウォン",    "KR", "macro", "macro", "fx", "KRW", { priority: 5 }),
  inst("AUDUSD=X",   "AUD/USD",               "豪ドル米ドル",  "AU", "macro", "macro", "fx", "USD", { priority: 5 }),
  inst("USDCAD=X",   "USD/CAD",               "ドルカナダドル", "CA", "macro", "macro", "fx", "CAD", { priority: 5 }),
  inst("USDBRL=X",   "USD/BRL",               "ドルレアル",    "BR", "macro", "macro", "fx", "BRL", { priority: 5 }),
];

/** 拡張ユニバース (universe-extended.ts)。中核より後に取りに行く */
const EXTENDED: Instrument[] = EXTENDED_EQUITIES.flatMap((g) =>
  equities(
    g.region,
    g.currency,
    g.rows.map(([symbol, name, nameJa, sector, industry]): EqRow => [
      symbol, name, nameJa, sector, industry, EXTENDED_PRIORITY,
    ])
  )
);

export const UNIVERSE: Instrument[] = [
  ...BENCHMARKS,
  ...MACRO,
  ...US_SECTOR_ETFS,
  ...US_ETFS,
  ...US_EQUITIES,
  ...JP_SECTOR_ETFS,
  ...JP_ETFS,
  ...JP_EQUITIES,
  ...EU_SECTOR_ETFS,
  ...EU_EQUITIES,
  ...UK_EQUITIES,
  ...HK_EQUITIES,
  ...CN_EQUITIES,
  ...IN_EQUITIES,
  ...KR_EQUITIES,
  ...TW_EQUITIES,
  ...AU_EQUITIES,
  ...CA_EQUITIES,
  ...BR_EQUITIES,
  ...COUNTRY_PROXIES,
  ...COUNTRY_ETFS,
  ...LOCAL_ETFS,
  ...COMMODITY_ETFS,
  ...CRYPTO,
  ...EXTENDED,
];

const BY_SYMBOL = new Map(UNIVERSE.map((i) => [i.symbol, i]));

export function getInstrument(symbol: string): Instrument | undefined {
  return BY_SYMBOL.get(symbol);
}

export function instrumentsByRole(role: Instrument["role"]): Instrument[] {
  return UNIVERSE.filter((i) => i.role === role);
}

export function instrumentsInRegion(region: RegionId): Instrument[] {
  return UNIVERSE.filter((i) => i.region === region);
}

/**
 * 地域 × セクターの組み合わせのうち、実際にユニバースに存在するものを返す。
 * ダッシュボードのグリッド生成はここを唯一の真実として使う。
 */
export function sectorCells(): { region: RegionId; sector: SectorId; members: Instrument[] }[] {
  const map = new Map<string, { region: RegionId; sector: SectorId; members: Instrument[] }>();
  for (const i of UNIVERSE) {
    if (i.role === "benchmark" || i.role === "macro") continue;
    const key = `${i.region}/${i.sector}`;
    let cell = map.get(key);
    if (!cell) {
      cell = { region: i.region, sector: i.sector, members: [] };
      map.set(key, cell);
    }
    cell.members.push(i);
  }
  return [...map.values()];
}

/* ------------------------------------------------------------------ */
/* シャード分割                                                        */
/* ------------------------------------------------------------------ */

/**
 * 1 銘柄を 1 回更新するのに使う外部フェッチ数の見積もり。
 * 価格 1 本 + 個別株ならファンダメンタルズ 1 本。Stooq へのフォールバックは
 * Yahoo が落ちたときだけなので見積もりには入れない (予算切れは budget-skip で記録される)。
 */
export function fetchCost(i: Instrument): number {
  return i.assetClass === "equity" ? 2 : 1;
}

/**
 * ユニバースを shard 個に分割した割り当て (index → 銘柄列)。
 *
 * Workers 無料プランは 1 実行あたりのサブリクエストが 50 本までなので、
 * 全銘柄を毎回取りに行くことはできない。priority 順に安定ソートしてから、
 * **その時点で見積もりフェッチ数が最も少ないシャード**に順に入れていく。
 *  - 最初の shard 個はすべて別のシャードに入る (空のシャードはコスト 0) ので、
 *    どのシャードにも重要銘柄が混ざる。
 *  - 個別株 (コスト 2) と ETF (コスト 1) が混ざっても、シャード間の
 *    フェッチ数の差は最大 1 銘柄分に収まる。単純なラウンドロビンだと
 *    個別株が偏ったシャードだけ予算を超えうる。
 */
function shardAssignment(shards: number, universe: Instrument[]): Instrument[][] {
  const n = Math.max(1, Math.floor(shards));
  const sorted = [...universe].sort(
    (a, b) => (a.priority ?? 5) - (b.priority ?? 5) || a.symbol.localeCompare(b.symbol)
  );
  const buckets: Instrument[][] = Array.from({ length: n }, () => []);
  const cost = new Array<number>(n).fill(0);
  for (const inst of sorted) {
    let best = 0;
    for (let k = 1; k < n; k++) if (cost[k] < cost[best]) best = k;
    buckets[best].push(inst);
    cost[best] += fetchCost(inst);
  }
  return buckets;
}

const assignmentCache = new Map<number, Instrument[][]>();

/** ユニバースを shards 個に分割し、そのうち index 番目を返す */
export function shardUniverse(index: number, shards: number): Instrument[] {
  const n = Math.max(1, Math.floor(shards));
  let a = assignmentCache.get(n);
  if (!a) {
    a = shardAssignment(n, UNIVERSE);
    assignmentCache.set(n, a);
  }
  const i = ((index % n) + n) % n;
  return a[i];
}

/** 1 シャードあたりの見積もりフェッチ数の最大値 */
export function maxShardCost(shards: number, universe: Instrument[] = UNIVERSE): number {
  return Math.max(
    ...shardAssignment(shards, universe).map((b) => b.reduce((s, i) => s + fetchCost(i), 0))
  );
}

/**
 * 1 実行あたり価格・ファンダ取得に使えるフェッチ数 (perRun) に収まる最小のシャード数。
 * ユニバースを増やしてもここが自動で追随するので、wrangler.toml の SHARDS を
 * 手で合わせ直す必要が無い。
 */
export function autoShardCount(perRun: number, universe: Instrument[] = UNIVERSE): number {
  const total = universe.reduce((s, i) => s + fetchCost(i), 0);
  let n = Math.max(1, Math.ceil(total / Math.max(1, perRun)));
  while (maxShardCost(n, universe) > perRun) n++;
  return n;
}
