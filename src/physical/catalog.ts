import type { RegionId, SectorId } from "../types.ts";

/**
 * 何を観測するか (地点・海峡・港) と、それがどの産業に関係しうるかの対応表。
 *
 * ## ID と名前はすべて実測
 *
 * 海峡・港の ID は IMF PortWatch の応答から取ったもの (2026-11-13 実測)。
 * 手で考えた ID は 1 つも無い。港は PortWatch の年間寄港隻数の上位から選んだ。
 *
 * ## 対応表 (LINKS) は「仮説」であって、検証済みの因果ではない
 *
 * 「ホルムズ海峡のタンカー通航が減る → エネルギー株に影響する」は筋の通った仮説だが、
 * このリポジトリではまだ 1 本も検証していない。しかも向きが一意でないものが多い
 * (通航の減少は、供給不安なら原油高、需要減なら原油安)。だから:
 *   - 対応は「関係しうる」という紐付けだけを持ち、**符号 (上がる/下がる) は持たない**
 *   - ambiguity に、同じ観測が逆の意味になる場合を必ず書く
 *   - 画面でも「仮説・未検証」と出す。見通しの 13 本の柱には混ぜない
 */

export interface Chokepoint {
  id: string;
  name: string;
  nameJa: string;
}

/** PortWatch が配っている 28 の海峡・運河 (実測の ID と名前) */
export const CHOKEPOINTS: Chokepoint[] = [
  { id: "chokepoint1", name: "Suez Canal", nameJa: "スエズ運河" },
  { id: "chokepoint2", name: "Panama Canal", nameJa: "パナマ運河" },
  { id: "chokepoint3", name: "Bosporus Strait", nameJa: "ボスポラス海峡" },
  { id: "chokepoint4", name: "Bab el-Mandeb Strait", nameJa: "バブ・エル・マンデブ海峡" },
  { id: "chokepoint5", name: "Malacca Strait", nameJa: "マラッカ海峡" },
  { id: "chokepoint6", name: "Strait of Hormuz", nameJa: "ホルムズ海峡" },
  { id: "chokepoint7", name: "Cape of Good Hope", nameJa: "喜望峰" },
  { id: "chokepoint8", name: "Gibraltar Strait", nameJa: "ジブラルタル海峡" },
  { id: "chokepoint9", name: "Dover Strait", nameJa: "ドーバー海峡" },
  { id: "chokepoint10", name: "Oresund Strait", nameJa: "エーレスンド海峡" },
  { id: "chokepoint11", name: "Taiwan Strait", nameJa: "台湾海峡" },
  { id: "chokepoint12", name: "Korea Strait", nameJa: "対馬海峡" },
  { id: "chokepoint13", name: "Tsugaru Strait", nameJa: "津軽海峡" },
  { id: "chokepoint14", name: "Luzon Strait", nameJa: "ルソン海峡" },
  { id: "chokepoint15", name: "Lombok Strait", nameJa: "ロンボク海峡" },
  { id: "chokepoint16", name: "Ombai Strait", nameJa: "オンバイ海峡" },
  { id: "chokepoint17", name: "Bohai Strait", nameJa: "渤海海峡" },
  { id: "chokepoint18", name: "Torres Strait", nameJa: "トレス海峡" },
  { id: "chokepoint19", name: "Sunda Strait", nameJa: "スンダ海峡" },
  { id: "chokepoint20", name: "Makassar Strait", nameJa: "マカッサル海峡" },
  { id: "chokepoint21", name: "Magellan Strait", nameJa: "マゼラン海峡" },
  { id: "chokepoint22", name: "Yucatan Channel", nameJa: "ユカタン海峡" },
  { id: "chokepoint23", name: "Windward Passage", nameJa: "ウィンドワード海峡" },
  { id: "chokepoint24", name: "Mona Passage", nameJa: "モナ海峡" },
  { id: "chokepoint25", name: "Balabac Strait", nameJa: "バラバク海峡" },
  { id: "chokepoint26", name: "Bering Strait", nameJa: "ベーリング海峡" },
  { id: "chokepoint27", name: "Mindoro Strait", nameJa: "ミンドロ海峡" },
  { id: "chokepoint28", name: "Kerch Strait", nameJa: "ケルチ海峡" },
];

export interface Port {
  id: string;
  name: string;
  nameJa: string;
  iso3: string;
  region: RegionId;
}

/** PortWatch の年間寄港隻数の上位から、地域が偏らないように選んだ 30 港 (ID は実測) */
export const PORTS: Port[] = [
  { id: "port1201", name: "Singapore", nameJa: "シンガポール", iso3: "SGP", region: "GLOBAL" },
  { id: "port1188", name: "Shanghai", nameJa: "上海", iso3: "CHN", region: "CN" },
  { id: "port824", name: "Ningbo", nameJa: "寧波", iso3: "CHN", region: "CN" },
  { id: "port1297", name: "Tianjin Xin Gang", nameJa: "天津", iso3: "CHN", region: "CN" },
  { id: "port1069", name: "Qingdao Port", nameJa: "青島", iso3: "CHN", region: "CN" },
  { id: "port425", name: "Guangzhou (Nansha)", nameJa: "広州 (南沙)", iso3: "CHN", region: "CN" },
  { id: "port1404", name: "Xiamen", nameJa: "厦門", iso3: "CHN", region: "CN" },
  { id: "port474", name: "Hong Kong", nameJa: "香港", iso3: "HKG", region: "HK" },
  { id: "port1114", name: "Rotterdam", nameJa: "ロッテルダム", iso3: "NLD", region: "EU" },
  { id: "port57", name: "Antwerp", nameJa: "アントワープ", iso3: "BEL", region: "EU" },
  { id: "port446", name: "Hamburg", nameJa: "ハンブルク", iso3: "DEU", region: "EU" },
  { id: "port45", name: "Amsterdam", nameJa: "アムステルダム", iso3: "NLD", region: "EU" },
  { id: "port1065", name: "Busan", nameJa: "釜山", iso3: "KOR", region: "KR" },
  { id: "port1338", name: "Ulsan", nameJa: "蔚山", iso3: "KOR", region: "KR" },
  { id: "port432", name: "Gwangyang (Kwangyang)", nameJa: "光陽", iso3: "KOR", region: "KR" },
  { id: "port494", name: "Incheon", nameJa: "仁川", iso3: "KOR", region: "KR" },
  { id: "port541", name: "Kaohsiung", nameJa: "高雄", iso3: "TWN", region: "TW" },
  { id: "port786", name: "Nagoya", nameJa: "名古屋", iso3: "JPN", region: "JP" },
  { id: "port1417", name: "Yokohama", nameJa: "横浜", iso3: "JPN", region: "JP" },
  { id: "port581", name: "Kobe", nameJa: "神戸", iso3: "JPN", region: "JP" },
  { id: "port1305", name: "Tokyo", nameJa: "東京", iso3: "JPN", region: "JP" },
  { id: "port239", name: "Chiba", nameJa: "千葉", iso3: "JPN", region: "JP" },
  { id: "port481", name: "Houston (US-TX)", nameJa: "ヒューストン", iso3: "USA", region: "US" },
  { id: "port776", name: "Mumbai-Jawaharlal Nehru (Nhava Sheva)", nameJa: "ムンバイ (ナバシェバ)", iso3: "IND", region: "IN" },
  { id: "port960", name: "Port Klang", nameJa: "ポートクラン", iso3: "MYS", region: "EM" },
  { id: "port514", name: "Tanjung Priok", nameJa: "タンジュンプリオク", iso3: "IDN", region: "EM" },
  { id: "port1291", name: "Saigon", nameJa: "ホーチミン", iso3: "VNM", region: "EM" },
  { id: "port111", name: "Bangkok", nameJa: "バンコク", iso3: "THA", region: "EM" },
  { id: "port744", name: "Jebel Ali", nameJa: "ジュベル・アリ", iso3: "ARE", region: "EM" },
  { id: "port504", name: "Istanbul", nameJa: "イスタンブール", iso3: "TUR", region: "EM" },
];

export interface SolarSite {
  id: string;
  nameJa: string;
  lat: number;
  lon: number;
  region: RegionId;
}

/**
 * 日射を見る地点。大規模な太陽光発電が集まる乾燥地帯の **代表点** で、個別の発電所の
 * 位置でも出力でもない。NASA POWER の値は数十 km 格子の推定で、パネルに落ちる影は測れない。
 */
export const SOLAR_SITES: SolarSite[] = [
  { id: "mojave", nameJa: "モハベ砂漠 (米国)", lat: 35.0, lon: -115.5, region: "US" },
  { id: "west-texas", nameJa: "西テキサス (米国)", lat: 31.9, lon: -102.2, region: "US" },
  { id: "atacama", nameJa: "アタカマ砂漠 (チリ)", lat: -22.5, lon: -69.0, region: "EM" },
  { id: "thar", nameJa: "タール砂漠 (インド)", lat: 27.5, lon: 71.9, region: "IN" },
  { id: "qinghai", nameJa: "青海 (中国)", lat: 36.1, lon: 100.6, region: "CN" },
  { id: "abu-dhabi", nameJa: "アブダビ (UAE)", lat: 24.4, lon: 55.4, region: "EM" },
  { id: "ouarzazate", nameJa: "ワルザザート (モロッコ)", lat: 31.0, lon: -6.9, region: "EM" },
  { id: "extremadura", nameJa: "エストレマドゥーラ (スペイン)", lat: 38.9, lon: -6.3, region: "EU" },
  { id: "aswan", nameJa: "アスワン (エジプト)", lat: 24.5, lon: 32.7, region: "EM" },
  { id: "nsw-west", nameJa: "ニューサウスウェールズ西部 (豪州)", lat: -31.9, lon: 141.4, region: "AU" },
];

/* ================================================================== */
/* 対応表: 観測 → 関係しうる産業                                       */
/* ================================================================== */

export interface ExposureLink {
  region: RegionId;
  sector: SectorId;
}

export interface Exposure {
  /** 経路: 現実の観測がどう経済活動・業績に届きうるか */
  mechanism: string;
  /** 同じ観測が逆の意味になる場合 (向きを決めつけないために必ず書く) */
  ambiguity: string;
  links: ExposureLink[];
}

const L = (region: RegionId, ...sectors: SectorId[]): ExposureLink[] => sectors.map((sector) => ({ region, sector }));

/** 海峡・運河ごとの対応。載せていない海峡は「対応を主張しない」(一覧には出る) */
export const CHOKEPOINT_EXPOSURE: Record<string, Exposure> = {
  chokepoint6: {
    mechanism: "ペルシャ湾岸の原油・LNG の出口。タンカー通航の変化は、原油・ガスの海上供給量の変化に直結する。",
    ambiguity: "通航減は、供給途絶なら原油高 (産油側に追い風・消費側に逆風)、需要減や減産なら原油安。隻数だけでは区別できない。",
    links: [...L("US", "energy"), ...L("EU", "energy"), ...L("JP", "energy", "utilities"), ...L("IN", "energy")],
  },
  chokepoint1: {
    mechanism: "アジア–欧州の最短航路。通航が減ると喜望峰回りになり、輸送日数と運賃が増える。",
    ambiguity: "通航減は、迂回 (運賃上昇は海運に追い風、荷主に逆風) と、貿易量そのものの減少のどちらでも起きる。喜望峰の通航と併せて見る。",
    links: [...L("EU", "industrials", "discretionary", "energy"), ...L("JP", "industrials"), ...L("CN", "industrials")],
  },
  chokepoint4: {
    mechanism: "紅海の入口。スエズ運河と対で動く。ここだけ減りスエズも減るなら、紅海を避ける迂回。",
    ambiguity: "スエズと同じ。安全上の理由による迂回か、貿易量の減少かは隻数だけでは分からない。",
    links: [...L("EU", "industrials", "energy"), ...L("IN", "industrials")],
  },
  chokepoint7: {
    mechanism: "スエズを避けた船の迂回路。ここが増えてスエズが減るなら迂回が起きている。",
    ambiguity: "増加は迂回のしるしで、貿易量の増加とは限らない。",
    links: [...L("EU", "industrials"), ...L("GLOBAL", "broad")],
  },
  chokepoint2: {
    mechanism: "米国東岸・メキシコ湾岸とアジアを結ぶ。水位 (降雨) による通航制限がかかることがある。",
    ambiguity: "通航減は、運河の水不足による制限 (供給側) と、貿易量の減少 (需要側) のどちらでも起きる。",
    links: [...L("US", "energy", "industrials", "staples"), ...L("JP", "energy")],
  },
  chokepoint5: {
    mechanism: "インド洋と東アジアを結ぶ主航路。東アジアのエネルギー輸入と製品輸出の大半が通る。",
    ambiguity: "通航量が多く、個別の出来事より貿易全体の水準を映す。季節性 (旧正月前後) が強い。",
    links: [...L("JP", "energy", "industrials"), ...L("KR", "industrials"), ...L("CN", "industrials"), ...L("TW", "semis")],
  },
  chokepoint11: {
    mechanism: "東アジアの南北航路。台湾・韓国・日本の半導体と電子部品の海上輸送が通る。",
    ambiguity: "半導体は航空輸送の比率が高く、海峡の隻数が半導体の出荷量を表すわけではない。",
    links: [...L("TW", "semis", "tech"), ...L("KR", "semis"), ...L("JP", "semis", "industrials")],
  },
  chokepoint3: {
    mechanism: "黒海の出口。穀物とロシア・カスピ海産原油が通る。",
    ambiguity: "通航減は、輸出の制限 (価格上昇要因) と、収穫・生産の減少のどちらでも起きる。",
    links: [...L("EU", "energy", "staples"), ...L("US", "staples")],
  },
  chokepoint28: {
    mechanism: "アゾフ海の出口。穀物・鉄鋼の輸出が通る。",
    ambiguity: "地域の情勢による変動が大きく、経済活動の水準としては読みにくい。",
    links: [...L("EU", "materials", "staples")],
  },
  chokepoint9: {
    mechanism: "北海と大西洋を結ぶ。北西欧州の主要港への出入り。",
    ambiguity: "欧州の輸出入の水準を映すが、天候 (冬の荒天) で日々の隻数が動く。",
    links: [...L("EU", "industrials"), ...L("UK", "industrials")],
  },
};

/** 港の寄港は、その地域の貿易活動に関係しうる (向きは持たない) */
export const PORT_EXPOSURE: Exposure = {
  mechanism: "港への寄港隻数と推定取扱量は、その地域の輸出入の物量に近い観測。",
  ambiguity:
    "寄港の減少は、需要減のほか、荒天・祝日・ストライキ・港の混雑 (沖待ち) でも起きる。" +
    "寄港隻数は港が処理できた量で、港外で待っている船は数えていない。",
  links: [],
};

export function portLinks(region: RegionId): ExposureLink[] {
  return region === "GLOBAL" || region === "EM"
    ? L(region, "broad")
    : L(region, "industrials", "discretionary", "materials");
}

export const SOLAR_EXPOSURE: Exposure = {
  mechanism: "地表に届く日射量は、その地域の太陽光発電の発電条件。平年より低ければ雲・砂塵・煙で日射が減っている。",
  ambiguity:
    "発電条件であって発電量ではない。実際の収益は設備容量・出力抑制・売電契約 (固定価格か市場連動か)・電力価格で決まり、" +
    "日射が減っても固定価格契約なら単価は変わらず、市場連動なら価格が上がって打ち消すこともある。",
  links: [],
};

export function solarLinks(region: RegionId): ExposureLink[] {
  return L(region === "EM" ? "EM" : region, "utilities");
}

/** 産業の集積地。地震・災害がこの近くで起きたときだけ、産業との対応を出す */
export interface Hub {
  nameJa: string;
  lat: number;
  lon: number;
  links: ExposureLink[];
}

export const HUBS: Hub[] = [
  { nameJa: "新竹 (台湾の半導体)", lat: 24.8, lon: 121.0, links: L("TW", "semis") },
  { nameJa: "台南 (台湾の半導体)", lat: 23.0, lon: 120.2, links: L("TW", "semis") },
  { nameJa: "熊本 (日本の半導体)", lat: 32.8, lon: 130.7, links: L("JP", "semis") },
  { nameJa: "東京・京浜 (日本の産業・金融)", lat: 35.6, lon: 139.7, links: L("JP", "industrials", "financials") },
  { nameJa: "中京 (日本の自動車)", lat: 35.1, lon: 137.0, links: L("JP", "discretionary") },
  { nameJa: "京畿 (韓国の半導体)", lat: 37.2, lon: 127.1, links: L("KR", "semis") },
  { nameJa: "シリコンバレー (米国の技術)", lat: 37.4, lon: -122.0, links: L("US", "tech", "semis") },
  { nameJa: "ロサンゼルス港湾 (米国の物流)", lat: 33.7, lon: -118.2, links: L("US", "industrials") },
  { nameJa: "メキシコ湾岸 (米国の精製)", lat: 29.7, lon: -95.0, links: L("US", "energy") },
  { nameJa: "珠江デルタ (中国の電子)", lat: 22.7, lon: 113.8, links: L("CN", "tech") },
  { nameJa: "長江デルタ (中国の製造)", lat: 31.2, lon: 121.0, links: L("CN", "industrials") },
  { nameJa: "アントファガスタ (チリの銅)", lat: -23.6, lon: -70.4, links: L("EM", "materials") },
];

export const EVENT_EXPOSURE: Exposure = {
  mechanism: "産業の集積地の近くで起きた大きな地震・災害は、工場・港・電力の停止を通じて生産に届きうる。",
  ambiguity:
    "距離が近いだけで、被害があったとは限らない。震源の深さ・地盤・耐震で被害は桁違いに変わる。" +
    "ここで言えるのは「近くで起きた」までで、操業が止まったかどうかは別に確かめる必要がある。",
  links: [],
};

/** 2 点間の距離 (km)。球面の大円距離 */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}
