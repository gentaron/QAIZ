/**
 * 現実世界のデータ源の台帳。
 *
 * 「何が使えて、何がなぜ使えないか」を 1 か所に書く。候補を調べた結果を捨てず、
 * 次に足すときの出発点にするため。
 *
 * status:
 *   live        … 接続済み。2026-11-13 に実物の応答で形を確かめ、パーサをテストしている
 *   candidate   … キー不要で無料に見えるが、**応答の形をまだ実測していない**。
 *                 実測するまでコードを書かない (CLAUDE.md「推測で実装しない」)
 *   needs-key   … 無料だが API キーの登録が要る。キーの契約を前提にしない原則なので未接続
 *   restricted  … 無料で取れるが、利用条件 (非商用・研究限定) の確認が先に要る
 *   paid        … 有料。明示的な承認なしに導入しない
 *   no-api      … 機械可読な入口が無い (PDF・画面のみ)、または無料枠で処理できない大きさ
 *
 * ここに書いた「遅れ」「粒度」のうち live のものは実測値。それ以外は公開元の説明に
 * 基づく目安で、確かめていない。
 */

export type SourceStatus = "live" | "candidate" | "needs-key" | "restricted" | "paid" | "no-api";

export interface PhysicalSource {
  id: string;
  name: string;
  domain:
    | "海運・港湾" | "航空" | "日射・太陽光" | "気象・大気" | "衛星・産業活動" | "電力・エネルギー"
    | "農業・水" | "陸上物流" | "建設・不動産" | "消費・人流" | "通信・計算資源" | "公衆衛生"
    | "災害・自然リスク" | "雇用・研究開発" | "財政・政府債務";
  status: SourceStatus;
  /** 何を測っているか */
  measures: string;
  /** 測っていないもの・読み違えやすい点 */
  doesNotMeasure: string;
  cadence: string;
  /** 利用条件・未接続の理由 */
  terms: string;
  url: string;
}

export const PHYSICAL_SOURCES: PhysicalSource[] = [
  /* ---------------- 接続済み (実測) ---------------- */
  {
    id: "portwatch-chokepoints", name: "IMF PortWatch — 海峡・運河の通航", domain: "海運・港湾", status: "live",
    measures: "28 の海峡・運河を 1 日に通過した船の隻数と積載能力 (船種別)。AIS 信号からの集計",
    doesNotMeasure: "積荷の中身と量。AIS を切った船。隻数の減少が迂回か貿易減かは、これだけでは分からない",
    cadence: "日次。実測で 5 日遅れ (2026-11-13 時点で 11-08 まで)",
    terms: "IMF の利用規約 (出典の表示が要る)。キー不要",
    url: "https://portwatch.imf.org/",
  },
  {
    id: "portwatch-ports", name: "IMF PortWatch — 港の寄港と推定取扱量", domain: "海運・港湾", status: "live",
    measures: "港ごとの 1 日の寄港隻数と、船の喫水から推定した輸入・輸出量 (トン)",
    doesNotMeasure: "港外で沖待ちしている船 (混雑)。取扱量は推定で、税関統計ではない",
    cadence: "日次。実測で 7 日遅れ",
    terms: "IMF の利用規約 (出典の表示が要る)。キー不要",
    url: "https://portwatch.imf.org/",
  },
  {
    id: "nasa-power", name: "NASA POWER — 日射と気温", domain: "日射・太陽光", status: "live",
    measures: "地点ごとの全天日射量・晴天時日射量 (kWh/m²/日) と気温。衛星と再解析からの推定",
    doesNotMeasure: "個々のパネルに落ちる影。数十 km 格子の値で、発電所の出力ではない",
    cadence: "日次。日射は実測で 9 日遅れ、気温は 2 日遅れ",
    terms: "NASA のオープンデータ。キー不要",
    url: "https://power.larc.nasa.gov/",
  },
  {
    id: "usgs-earthquakes", name: "USGS — 地震", domain: "災害・自然リスク", status: "live",
    measures: "世界の地震の位置・規模・発生時刻と、被害推定の警戒度 (PAGER)",
    doesNotMeasure: "個別の工場・港の被害。震源が近いことと操業が止まることは別",
    cadence: "発生から数分〜数十分",
    terms: "米国政府のパブリックドメイン。キー不要",
    url: "https://earthquake.usgs.gov/fdsnws/event/1/",
  },
  {
    id: "gdacs", name: "GDACS — 災害アラート", domain: "災害・自然リスク", status: "live",
    measures: "熱帯低気圧・地震・洪水のうち、人道上の影響が大きいと判定されたもの (オレンジ・赤)",
    doesNotMeasure: "経済的な被害額。警戒度は人口への影響で決まり、産業への影響ではない",
    cadence: "イベントごと",
    terms: "国連・欧州委員会の公開データ。キー不要",
    url: "https://www.gdacs.org/",
  },
  {
    id: "swpc-kp", name: "NOAA SWPC — 地磁気活動 (Kp 指数)", domain: "災害・自然リスク", status: "live",
    measures: "地球全体の地磁気の乱れ (0〜9)。7 以上で衛星・短波通信・送電網に影響が出うる",
    doesNotMeasure: "実際の障害。Kp が高くても障害が出ないことのほうが多い",
    cadence: "3 時間値 (直近 7 日ぶん)",
    terms: "米国政府のパブリックドメイン。キー不要",
    url: "https://www.swpc.noaa.gov/",
  },

  { id:"neso-carbon",name:"NESO Carbon Intensity API — 英国電力炭素強度",domain:"電力・エネルギー",status:"live",measures:"実績推定炭素強度 gCO₂/kWh",doesNotMeasure:"電力需要、個別設備の排出量",cadence:"30分間隔の公開値を巡回時にサンプル",terms:"キー不要。NESO Carbon Intensity API, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)。2026-12-01 応答確認、Worker実行未確認",url:"https://carbonintensity.org.uk/"},
  { id:"neso-generation",name:"NESO Carbon Intensity API — 英国電源構成",domain:"電力・エネルギー",status:"live",measures:"9電源の構成比",doesNotMeasure:"絶対発電量・需要",cadence:"30分間隔の公開値を巡回時にサンプル",terms:"キー不要。NESO Carbon Intensity API, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)。2026-12-01 応答確認、Worker実行未確認",url:"https://carbonintensity.org.uk/"},
  { id:"swpc-wind",name:"NOAA SWPC — 太陽風",domain:"災害・自然リスク",status:"live",measures:"太陽風の陽子速度",doesNotMeasure:"地上の障害や経済被害",cadence:"速報の巡回サンプル",terms:"キー不要。NOAA SWPC。2026-12-01 応答確認、Worker実行未確認",url:"https://www.swpc.noaa.gov/products/solar-wind"},
  { id:"swpc-imf",name:"NOAA SWPC — 惑星間磁場",domain:"災害・自然リスク",status:"live",measures:"磁場強度 Bt と符号付き Bz GSM",doesNotMeasure:"地上の障害や経済被害",cadence:"速報の巡回サンプル",terms:"キー不要。NOAA SWPC。2026-12-01 応答確認、Worker実行未確認",url:"https://www.swpc.noaa.gov/products/solar-wind"},
  { id:"treasury-debt",name:"U.S. Treasury Fiscal Data — Debt to the Penny",domain:"財政・政府債務",status:"live",measures:"米国政府債務総額・民間等保有・政府内保有",doesNotMeasure:"財政赤字そのもの、債券利回り、売買方向",cadence:"営業日ごとの公表値",terms:"キー不要。米国財務省公開データ。2026-12-01 応答確認、Worker実行未確認",url:"https://fiscaldata.treasury.gov/datasets/debt-to-the-penny/"},
  { id:"wikimedia-attention",name:"Wikimedia Analytics — ページ閲覧数",domain:"消費・人流",status:"candidate",measures:"言語別・記事別の閲覧数",doesNotMeasure:"購買、世論の賛否",cadence:"日次",terms:"公式仕様確認済み、実応答は今回取得不可",url:"https://doc.wikimedia.org/generated-data-platform/aqs/analytics-api/"},
  { id:"mempool-activity",name:"Bitcoin mempool — 未承認取引・手数料",domain:"通信・計算資源",status:"candidate",measures:"ノード視点の未承認取引、手数料推定",doesNotMeasure:"全世界の取引意図や価格予測",cadence:"速報",terms:"公開API、応答形式と利用条件の追加検証待ち",url:"https://mempool.space/docs/api/rest"},

  /* ---------------- 候補: キー不要に見えるが未実測 ---------------- */
  { id: "usgs-water", name: "USGS Water Data API", domain: "農業・水", status: "candidate",
    measures: "米国の河川流量・水位・貯水池", doesNotMeasure: "米国以外。水利権や取水制限",
    cadence: "観測所により 15 分〜日次", terms: "パブリックドメイン。旧 API は 2027-02 に停止予定とされ、新 API の形を実測してから接続する",
    url: "https://api.waterdata.usgs.gov/" },
  { id: "cdc-wastewater", name: "CDC 下水サーベイランス", domain: "公衆衛生", status: "candidate",
    measures: "米国の下水中の呼吸器ウイルス活動", doesNotMeasure: "患者数・入院数そのもの",
    cadence: "週次", terms: "公開データ (Socrata)。形は未実測", url: "https://data.cdc.gov/" },
  { id: "who-flunet", name: "WHO FluNet", domain: "公衆衛生", status: "candidate",
    measures: "国別のインフルエンザ検出数", doesNotMeasure: "検査数が少ない国の実態",
    cadence: "週次", terms: "公開。形は未実測", url: "https://www.who.int/tools/flunet" },
  { id: "openfda", name: "openFDA (医薬品・食品の回収)", domain: "公衆衛生", status: "candidate",
    measures: "米国の回収・供給不足の届出", doesNotMeasure: "企業業績への影響の大きさ",
    cadence: "週次更新", terms: "キー無しは 1 日 1,000 回まで。形は未実測", url: "https://open.fda.gov/apis/" },
  { id: "census-bps", name: "米国センサス 建築許可", domain: "建設・不動産", status: "candidate",
    measures: "月次・地域別の住宅建築許可件数", doesNotMeasure: "着工・完成。月次で、速報性は低い",
    cadence: "月次", terms: "パブリックドメイン。テキストファイルの形は未実測", url: "https://www.census.gov/construction/bps/" },
  { id: "jodi-oil", name: "JODI-Oil", domain: "電力・エネルギー", status: "candidate",
    measures: "国別の原油・石油製品の生産・在庫・需要", doesNotMeasure: "リアルタイムの需給。2 か月ほど遅れる",
    cadence: "月次", terms: "公開。ダウンロードファイルの形は未実測", url: "https://www.jodidata.org/oil/" },
  { id: "gdelt", name: "GDELT", domain: "災害・自然リスク", status: "candidate",
    measures: "世界の報道から抽出した出来事 (抗議・紛争など) の件数", doesNotMeasure: "出来事そのもの。報道量に左右される",
    cadence: "15 分", terms: "公開。ファイルが大きく、無料枠の Worker で処理できる形か未確認", url: "https://www.gdeltproject.org/" },
  { id: "adsb-lol", name: "adsb.lol", domain: "航空", status: "candidate",
    measures: "航空機の現在位置 (ADS-B)", doesNotMeasure: "搭乗率・貨物の積載量。履歴は別ファイル",
    cadence: "リアルタイム", terms: "ODbL。利用上限あり。空港別の集計は自前で作る必要があり、無料枠に収まるか未確認",
    url: "https://www.adsb.lol/" },
  { id: "faa-status", name: "FAA 空港の遅延状況", domain: "航空", status: "candidate",
    measures: "米国空港の遅延・地上待機", doesNotMeasure: "過去の履歴 (現在の状況だけ)",
    cadence: "リアルタイム", terms: "パブリックドメイン。形は未実測", url: "https://www.fly.faa.gov/" },

  /* ---------------- 無料だがキーが要る ---------------- */
  { id: "eia-930", name: "EIA-930 (米国の時間別電力需要)", domain: "電力・エネルギー", status: "needs-key",
    measures: "米国の系統運用者ごとの 1 時間別の需要・発電・融通", doesNotMeasure: "需要の中身 (データセンターか気温か)",
    cadence: "1 時間 (約 1 時間遅れ)", terms: "無料だが API キーの登録が要る", url: "https://www.eia.gov/opendata/" },
  { id: "nasa-firms", name: "NASA FIRMS (火災の検出)", domain: "災害・自然リスク", status: "needs-key",
    measures: "衛星が検出した火災の位置と放射強度", doesNotMeasure: "雲の下の火災。施設の被害",
    cadence: "観測から約 3 時間", terms: "無料だが MAP_KEY の登録が要る", url: "https://firms.modaps.eosdis.nasa.gov/" },
  { id: "cloudflare-radar", name: "Cloudflare Radar", domain: "通信・計算資源", status: "needs-key",
    measures: "国別の通信量の変化とネットワーク障害", doesNotMeasure: "Cloudflare を通らない通信",
    cadence: "指標による", terms: "無料だが API トークンが要る", url: "https://developers.cloudflare.com/api/resources/radar/" },
  { id: "usda-nass", name: "USDA NASS Quick Stats", domain: "農業・水", status: "needs-key",
    measures: "米国の作付け・生育・収穫の統計", doesNotMeasure: "米国以外",
    cadence: "週次〜年次", terms: "無料だが API キーが要る", url: "https://quickstats.nass.usda.gov/api" },
  { id: "entsoe", name: "ENTSO-E Transparency", domain: "電力・エネルギー", status: "needs-key",
    measures: "欧州の電力需要・発電・国際融通", doesNotMeasure: "欧州以外",
    cadence: "15 分〜1 時間", terms: "無料だが登録とトークンが要る", url: "https://transparency.entsoe.eu/" },
  { id: "agsi", name: "GIE AGSI+ (欧州のガス貯蔵)", domain: "電力・エネルギー", status: "needs-key",
    measures: "欧州の国別・施設別のガス貯蔵率と注入・引出", doesNotMeasure: "欧州以外",
    cadence: "日次", terms: "無料だが API キーが要る", url: "https://agsi.gie.eu/" },
  { id: "openaq", name: "OpenAQ (大気汚染)", domain: "気象・大気", status: "needs-key",
    measures: "観測所の PM2.5・NO₂ など", doesNotMeasure: "観測所の無い地域。濃度は風と気象で動く",
    cadence: "1 時間", terms: "無料だが API キーが要る", url: "https://docs.openaq.org/" },
  { id: "un-comtrade", name: "UN Comtrade", domain: "海運・港湾", status: "needs-key",
    measures: "国・品目別の貿易額と数量", doesNotMeasure: "速報 (数か月遅れ)",
    cadence: "月次・年次", terms: "無料枠はあるが登録キーが要る", url: "https://comtradeplus.un.org/" },
  { id: "copernicus-cams", name: "Copernicus CAMS 日射", domain: "日射・太陽光", status: "needs-key",
    measures: "晴天時・全天候の日射量 (1 分〜月)", doesNotMeasure: "衛星の視野外の地域",
    cadence: "分〜月", terms: "無料だが登録が要り、非同期のジョブ形式 (Worker の 1 実行で完結しない)", url: "https://ads.atmosphere.copernicus.eu/" },
  { id: "era5", name: "Copernicus ERA5 (気象の再解析)", domain: "気象・大気", status: "needs-key",
    measures: "全球の気温・降水・風 (1940 年〜)", doesNotMeasure: "直近数日 (5 日ほど遅れる)",
    cadence: "1 時間", terms: "無料だが登録が要り、非同期のジョブ形式", url: "https://cds.climate.copernicus.eu/" },
  { id: "adzuna", name: "Adzuna (求人)", domain: "雇用・研究開発", status: "needs-key",
    measures: "求人の件数・職種・給与", doesNotMeasure: "実際の採用数。重複掲載を含む",
    cadence: "日次", terms: "無料枠はあるがキーが要る", url: "https://developer.adzuna.com/" },

  /* ---------------- 利用条件の確認が先 ---------------- */
  { id: "opensky", name: "OpenSky Network", domain: "航空", status: "restricted",
    measures: "航空機の位置と飛行履歴", doesNotMeasure: "搭乗率・貨物量・運航計画",
    cadence: "数秒", terms: "研究・非商用が前提。商用は別途ライセンス", url: "https://opensky-network.org/" },
  { id: "global-fishing-watch", name: "Global Fishing Watch", domain: "海運・港湾", status: "restricted",
    measures: "船舶の存在・漁業活動・寄港", doesNotMeasure: "約 4 日より新しい動き",
    cadence: "日次 (約 96 時間遅れ)", terms: "API は原則非商用。キーが要る", url: "https://globalfishingwatch.org/our-apis/" },
  { id: "climate-trace", name: "Climate TRACE", domain: "衛星・産業活動", status: "restricted",
    measures: "施設・セクター単位の排出量の推定", doesNotMeasure: "生産量そのもの (排出からの推定)",
    cadence: "月次", terms: "公開 API はベータ。条件と形を確認してから", url: "https://climatetrace.org/data" },
  { id: "google-trends", name: "Google Trends", domain: "消費・人流", status: "restricted",
    measures: "検索の相対的な関心", doesNotMeasure: "購買。相対値で、絶対量ではない",
    cadence: "日次", terms: "公式 API はアルファで申請制", url: "https://developers.google.com/search/apis/trends" },

  /* ---------------- 機械可読な入口が無い・無料枠に収まらない ---------------- */
  { id: "aar-rail", name: "AAR 北米鉄道貨物", domain: "陸上物流", status: "no-api",
    measures: "週次の貨車数 (品目別)", doesNotMeasure: "北米以外",
    cadence: "週次", terms: "公表はプレスリリースと PDF。機械可読な入口が無い", url: "https://www.aar.org/" },
  { id: "black-marble", name: "NASA Black Marble (夜間光)", domain: "衛星・産業活動", status: "no-api",
    measures: "夜間の人工光の明るさ", doesNotMeasure: "生産量。明るさと経済活動は一対一ではない。雲で欠ける",
    cadence: "日次の製品あり", terms: "無料だが画像タイル (HDF5)。Worker の無料枠では画像処理できない。ローカルの研究ラボ側の仕事",
    url: "https://viirsland.gsfc.nasa.gov/Products/NASA/BlackMarble.html" },
  { id: "sentinel-5p", name: "Sentinel-5P (NO₂・メタン)", domain: "衛星・産業活動", status: "no-api",
    measures: "大気中の NO₂・メタン・SO₂", doesNotMeasure: "地表の排出源。濃度は風で流れる",
    cadence: "衛星の通過ごと", terms: "無料だが大容量の衛星プロダクト。Worker では処理できない", url: "https://dataspace.copernicus.eu/" },
  { id: "sentinel-2", name: "Sentinel-2 (光学画像)", domain: "衛星・産業活動", status: "no-api",
    measures: "10 m 解像度の地表 (建設・農地・駐車場)", doesNotMeasure: "雲の下。駐車場の台数は解像度が足りない",
    cadence: "5 日ごと", terms: "無料だが画像処理が要る。Worker では処理できない", url: "https://dataspace.copernicus.eu/" },
  { id: "pypi-bigquery", name: "PyPI ダウンロード統計", domain: "通信・計算資源", status: "no-api",
    measures: "パッケージのダウンロード数", doesNotMeasure: "利用者数 (自動処理を含む)",
    cadence: "日次", terms: "BigQuery 経由。無料枠はあるが GCP の契約が前提", url: "https://docs.pypi.org/api/bigquery/" },

  /* ---------------- 有料 ---------------- */
  { id: "kpler", name: "Kpler / MarineTraffic", domain: "海運・港湾", status: "paid",
    measures: "船舶の位置・寄港・積荷の推定", doesNotMeasure: "—", cadence: "リアルタイム",
    terms: "商用契約。無料の代替: IMF PortWatch (集計済み・5 日遅れ)。代替の限界: 個船・積荷・沖待ちが見えない",
    url: "https://www.kpler.com/" },
  { id: "spire", name: "Spire Maritime", domain: "海運・港湾", status: "paid",
    measures: "衛星 AIS", doesNotMeasure: "—", cadence: "リアルタイム",
    terms: "商用契約。無料の代替と限界は Kpler と同じ", url: "https://spire.com/maritime/" },
  { id: "cirium", name: "Cirium / FlightAware", domain: "航空", status: "paid",
    measures: "運航計画・座席数・機材", doesNotMeasure: "—", cadence: "リアルタイム",
    terms: "商用契約。無料の代替: 未接続 (ADS-B 系は条件・処理量の確認が要る)", url: "https://www.cirium.com/" },
  { id: "tomtom-traffic", name: "TomTom Traffic Stats", domain: "陸上物流", status: "paid",
    measures: "道路の交通量・速度 (モデル推定を含む)", doesNotMeasure: "—", cadence: "日次",
    terms: "継続利用は有料。無料の代替は未調査", url: "https://docs.tomtom.com/traffic-stats/" },
  { id: "foot-traffic", name: "人流・決済データ各社", domain: "消費・人流", status: "paid",
    measures: "来店・決済の集計", doesNotMeasure: "—", cadence: "日次〜週次",
    terms: "商用契約。無料の代替は無い。個人の位置を追うデータは使わない", url: "" },
];

export function sourcesSummary() {
  const count: Record<SourceStatus, number> = { live: 0, candidate: 0, "needs-key": 0, restricted: 0, paid: 0, "no-api": 0 };
  for (const s of PHYSICAL_SOURCES) count[s.status]++;
  return count;
}
