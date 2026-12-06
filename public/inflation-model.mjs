// Monthly HICP demonstrations and arithmetic. This module performs no I/O.
const maxFileSize = 12 * 1024 * 1024;
const monthLimit = 600;
const monthPattern = /^(\d{4})-(0[1-9]|1[0-2])$/;

export const divisions = [
  "食品・非アルコール飲料", "酒類・たばこ", "衣類・履物", "住居・光熱",
  "家具・家事用品", "保健", "交通", "情報・通信", "娯楽・文化",
  "教育", "外食・宿泊", "保険・金融サービス", "身の回り品・社会保護ほか",
];

export const total = "CP00";
const groupCodes = divisions.map((_, i) => "CP" + String(i + 1).padStart(2, "0"));
const codes = [total, ...groupCodes];

function monthNumber(label) {
  const match = monthPattern.exec(label);
  if (!match) throw new Error("年月は YYYY-MM 形式で指定してください。");
  return Number(match[1]) * 12 + Number(match[2]) - 1;
}

function monthLabel(month) {
  return Math.floor(month / 12) + "-" + String(month % 12 + 1).padStart(2, "0");
}

export function readEurostatTsv(text) {
  if (text.length > maxFileSize) throw new Error("TSVは12 MB以下に絞ってください。");
  const lines = text.replace(/^\uFEFF/, "").replace(/(?:\r?\n)+$/, "").split(/\r?\n/);
  const [header, ...labels] = lines[0].split("\t").map(s => s.trim());
  if (!/\\(?:TIME_PERIOD|TIME)$/i.test(header) || labels.length < 13 || labels.length > monthLimit) {
    throw new Error("Eurostatの月次TSVを13〜600か月分選んでください。");
  }

  const dimensions = header.split("\\")[0].toLowerCase().split(",");
  const freq = dimensions.indexOf("freq"), unit = dimensions.indexOf("unit");
  const geo = dimensions.indexOf("geo"), category = dimensions.findIndex(key => /^coicop\d*$/.test(key));
  if ([freq, unit, geo, category].some(index => index < 0)) {
    throw new Error("TSVに頻度、単位、品目分類、地域が必要です。");
  }
  const months = labels.map(monthNumber);
  if (new Set(months).size !== months.length) throw new Error("年月列が重複しています。");
  if (Math.max(...months) - Math.min(...months) >= monthLimit) throw new Error("対象期間を600か月以内に絞ってください。");

  const datasets = new Map();
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const [key, ...values] = line.split("\t");
    const fields = key.split(",");
    const region = fields[geo], scale = fields[unit];
    const code = fields[category] === "TOTAL" ? total : fields[category];
    if (fields[freq] !== "M" || scale !== "I25" || !codes.includes(code)) continue;
    if (!/^[A-Z][A-Z0-9_]{1,15}$/.test(region ?? "")) throw new Error("地域コードが不正です。");
    if (fields.length !== dimensions.length || values.length !== months.length) {
      throw new Error("TSVのデータ列数がヘッダーと一致しません。");
    }
    if (!datasets.has(region)) datasets.set(region, new Map());
    const series = datasets.get(region);
    if (series.has(code)) throw new Error("同じ地域・品目の系列が重複しています。");

    const observations = new Map();
    values.forEach((cell, i) => {
      const [raw, ...flags] = cell.trim().split(/\s+/);
      if (raw === "" || raw === ":") return;
      if (!/^\d+(?:\.\d+)?$/.test(raw) || !Number.isFinite(Number(raw)) || Number(raw) <= 0) {
        throw new Error("指数値に正の数値以外が含まれています。");
      }
      observations.set(months[i], { value: Number(raw), flags: flags.join(" ") });
    });
    series.set(code, observations);
  }
  const usable = new Map([...datasets].filter(([, series]) => series.get(total)?.size >= 2));
  if (!usable.size) throw new Error("月次・2025年=100（I25）・総合（TOTAL）の系列が見つかりません。");
  return usable;
}

function quantile(values, q) {
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const low = Math.floor(pos), fraction = pos - low;
  return sorted[low] + fraction * (sorted[Math.ceil(pos)] - sorted[low]);
}

export function calculateDynamics(series) {
  const headline = series.get(total);
  const headlineMonths = [...headline.keys()];
  const from = Math.min(...headlineMonths), to = Math.max(...headlineMonths);
  const rows = [];
  const yearlyLogChange = (basket, month) => {
    const current = basket?.get(month), previous = basket?.get(month - 12);
    if (!current || !previous || [current, previous].some(row => row.flags.includes("b"))) return null;
    // A break between the endpoints also invalidates their comparison.
    for (let m = month - 11; m < month; m++) {
      if (basket.get(m)?.flags.includes("b")) return null;
    }
    return 100 * (Math.log(current.value) - Math.log(previous.value));
  };
  for (let month = from; month <= to; month++) {
    const growth = yearlyLogChange(headline, month);
    const velocity = growth === null ? null : growth / 12;
    const last = rows.at(-1)?.velocity ?? null;
    const beforeLast = rows.at(-2)?.velocity ?? null;
    const acceleration = [velocity, last, beforeLast].includes(null)
      ? null : (3 * velocity - 4 * last + beforeLast) / 2;
    const components = groupCodes.flatMap((code, i) => {
      const value = yearlyLogChange(series.get(code), month);
      return value === null ? [] : [{ label: divisions[i], value }];
    });
    const changes = components.map(component => component.value);
    const sample = rows.slice(-36).map(row => row.acceleration).filter(value => value !== null);
    const median = sample.length >= 12 ? quantile(sample, 0.5) : null;
    const mad = median === null ? null : quantile(sample.map(value => Math.abs(value - median)), 0.5);

    rows.push({
      month: monthLabel(month),
      annual: growth === null ? null : 100 * Math.expm1(growth / 100),
      velocity,
      acceleration,
      breadth: changes.length >= 11 ? 100 * changes.filter(value => value > 0).length / changes.length : null,
      dispersion: changes.length >= 11 ? quantile(changes, 0.75) - quantile(changes, 0.25) : null,
      divisions: changes.length,
      components,
      accelerationZ: acceleration === null || mad === null || mad <= 1e-10
        ? null : 0.67448975 * (acceleration - median) / mad,
      flags: headline.get(month)?.flags ?? "",
    });
  }
  return rows;
}

export function demoInflation() {
  const series = new Map(codes.map(code => [code, new Map()]));
  const first = monthNumber("2018-01");
  for (let t = 0; t < 84; t++) {
    codes.forEach((code, i) => {
      const cycle = 0.018 * Math.sin(t / 10 + i / 6) + 0.009 * Math.cos(t / 3 + i);
      const shift = 0.09 * Math.exp(-(((t - 50 - i / 2) / 13) ** 2));
      const value = 100 * Math.exp((0.0016 + i * 0.00004) * t + cycle + shift);
      series.get(code).set(first + t, { value, flags: "" });
    });
  }
  return new Map([["DEMO", series]]);
}

export function summarizeWorld(regions) {
  const byMonth = new Map();
  for (const rows of regions) {
    for (const row of rows) {
      if (row.annual === null) continue;
      if (!byMonth.has(row.month)) byMonth.set(row.month, []);
      byMonth.get(row.month).push(row);
    }
  }
  if (!byMonth.size) return [];
  const dates = [...byMonth.keys()].sort();
  const from = monthNumber(dates[0]), to = monthNumber(dates.at(-1));
  const rows = [];
  for (let month = from; month <= to; month++) {
    const date = monthLabel(month), economies = byMonth.get(date) ?? [];
    const stat = (key, q = 0.5) => {
      const values = economies.map(row => row[key]).filter(value => value !== null);
      return values.length >= 10 ? quantile(values, q) : null;
    };
    const velocity = stat("velocity");
    const low = stat("velocity", 0.25), high = stat("velocity", 0.75);
    rows.push({
      month: date, annual: stat("annual"), velocity, acceleration: stat("acceleration"),
      breadth: economies.length >= 10 ? 100 * economies.filter(row => row.annual > 0).length / economies.length : null,
      dispersion: low === null ? null : 12 * (high - low),
      divisions: economies.length,
      accelerationZ: null, components: [], flags: "",
    });
  }
  return rows;
}
