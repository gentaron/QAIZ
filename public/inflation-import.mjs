// Imports are local. Only the explicitly requested entries of ZIP/XLSX files are read.
const MAX_FILE = 12 * 1024 * 1024;
const MAX_ENTRY = 12 * 1024 * 1024;
const text = new TextDecoder("utf-8", { fatal: true });
const isoMonth = /^(\d{4})-(0[1-9]|1[0-2])$/;
const positiveNumber = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function dateIndex(date) {
  const [, year, month] = isoMonth.exec(date);
  return Number(year) * 12 + Number(month) - 1;
}

function observations(columns, cell) {
  const result = new Map();
  for (const [i, month] of columns) {
    const value = cell(i);
    if (value === "" || value === ":" || value === "…") continue;
    const numeric = Number(value);
    if (!positiveNumber.test(value) || !Number.isFinite(numeric) || numeric <= 0) continue;
    result.set(month, { value: numeric, flags: "" });
  }
  return result;
}

function monthlyColumns(row, normalize = value => value) {
  const cols = [];
  for (const [i, value] of row.entries()) {
    const month = normalize(value);
    if (isoMonth.test(month)) cols.push([i, dateIndex(month)]);
  }
  cols.sort((a, b) => a[1] - b[1]);
  if (cols.length < 13 || new Set(cols.map(([, date]) => date)).size !== cols.length) {
    throw new Error("13か月以上の重複しない月次列が必要です。");
  }
  const cutoff = cols.at(-1)[1] - 599;
  return cols.filter(([, month]) => month >= cutoff);
}

function readCsv(source) {
  const records = [];
  let row = [], field = "", quoted = false;
  for (let i = source.charCodeAt(0) === 0xfeff ? 1 : 0; i < source.length; i++) {
    const c = source[i];
    if (c === '"' && (quoted || field === "")) {
      if (quoted && source[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && c === ",") {
      row.push(field.trim()); field = "";
    } else if (!quoted && (c === "\n" || c === "\r")) {
      if (c === "\r" && source[i + 1] === "\n") i++;
      row.push(field.trim());
      if (row.some(Boolean)) records.push(row);
      row = []; field = "";
    } else {
      field += c;
    }
  }
  if (quoted) throw new Error("CSVの引用符が閉じていません。");
  row.push(field.trim());
  if (row.some(Boolean)) records.push(row);
  return records;
}

function addEconomy(data, names, code, name, values) {
  if (values.size < 2) return;
  if (data.has(code)) throw new Error("同じ地域の月次総合CPIが重複しています。");
  data.set(code, new Map([["CP00", values]]));
  names.set(code, name || code);
}

export function readBisCsv(source) {
  const [header, ...rows] = readCsv(source);
  const freq = header?.indexOf("FREQ") ?? -1, area = header?.indexOf("REF_AREA") ?? -1;
  const unit = header?.indexOf("UNIT_MEASURE") ?? -1, label = header?.indexOf("Reference area") ?? -1;
  if ([freq, area, unit].includes(-1)) throw new Error("BISの「Consumer prices index (CSV)」を選んでください。");
  const columns = monthlyColumns(header);
  const data = new Map(), names = new Map();
  for (const row of rows) {
    const code = row[area];
    if (row[freq] !== "M" || row[unit] !== "628" || !/^[A-Z]{2}$/.test(code ?? "")) continue;
    addEconomy(data, names, code, row[label], observations(columns, i => row[i] ?? ""));
  }
  if (!data.size) throw new Error("ファイルにBISの月次総合CPI指数がありません。");
  return { data, names, network: "bis", label: "BIS · 月次総合CPI" };
}

function zipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = offset => view.getUint16(offset, true);
  const u32 = offset => view.getUint32(offset, true);
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) {
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
  }
  if (end < Math.max(0, bytes.length - 65557) || u16(end + 4) || u16(end + 6)) {
    throw new Error("対応するZIPまたはExcelファイルを選んでください。");
  }
  const count = u16(end + 10), directory = u32(end + 16), entries = new Map();
  if (count > 256 || directory + u32(end + 12) > end || u16(end + 8) !== count) throw new Error("ZIPの構成に対応していません。");
  for (let i = 0, p = directory; i < count; i++) {
    if (p + 46 > end || u32(p) !== 0x02014b50) throw new Error("ZIPディレクトリが壊れています。");
    const length = u16(p + 28);
    if (p + 46 + length > end) throw new Error("ZIPの項目名が壊れています。");
    const name = text.decode(bytes.subarray(p + 46, p + 46 + length));
    if (entries.has(name)) throw new Error("ZIP内の名前が重複しています。");
    entries.set(name, { flags: u16(p + 8), method: u16(p + 10), compressed: u32(p + 20),
      size: u32(p + 24), offset: u32(p + 42) });
    p += 46 + length + u16(p + 30) + u16(p + 32);
  }
  async function read(name) {
    const entry = entries.get(name);
    if (!entry) throw new Error("ファイル内に " + name + " がありません。");
    const { flags, method, compressed, size, offset } = entry;
    if ((flags & 1) || ![0, 8].includes(method) || size > MAX_ENTRY || offset + 30 > directory || u32(offset) !== 0x04034b50) {
      throw new Error("ファイル内の対象データを展開できません。");
    }
    const start = offset + 30 + u16(offset + 26) + u16(offset + 28);
    if (start + compressed > directory) throw new Error("ZIPの対象データが壊れています。");
    const input = bytes.subarray(start, start + compressed);
    if (method === 0) {
      if (input.length !== size) throw new Error("ZIPのサイズが一致しません。");
      return text.decode(input);
    }
    const stream = new Blob([input]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const output = new Uint8Array(size);
    const reader = stream.getReader();
    let length = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (length + chunk.value.length > size) throw new Error("ZIPの展開サイズが上限を超えました。");
        output.set(chunk.value, length);
        length += chunk.value.length;
      }
    } finally {
      await reader.cancel();
    }
    if (length !== size) throw new Error("ZIPの展開サイズが一致しません。");
    return text.decode(output);
  }
  return { entries, read };
}

function xml(input) {
  if (/<!DOCTYPE|<!ENTITY/i.test(input)) throw new Error("外部定義付きのXMLは読み込めません。");
  const parsed = new DOMParser().parseFromString(input, "application/xml");
  if (parsed.querySelector("parsererror")) throw new Error("ExcelのXMLが壊れています。");
  return parsed;
}

function xmlRows(sheet, strings) {
  const rows = [];
  for (const row of sheet.getElementsByTagName("row")) {
    const values = [];
    for (const cell of row.children) {
      const col = /^([A-Z]{1,3})\d+$/.exec(cell.getAttribute("r") ?? "")?.[1];
      if (!col) continue;
      const index = [...col].reduce((count, c) => count * 26 + c.charCodeAt(0) - 64, 0) - 1;
      const kind = cell.getAttribute("t");
      const value = cell.getElementsByTagName("v")[0]?.textContent ?? "";
      if (kind === "s") values[index] = strings[Number(value)] ?? "";
      else if (kind === "inlineStr") values[index] = cell.getElementsByTagName("is")[0]?.textContent ?? "";
      else if (kind !== "e") values[index] = value;
    }
    rows.push(values);
  }
  return rows;
}

async function readWorldBank(archive) {
  const book = xml(await archive.read("xl/workbook.xml"));
  const sheet = [...book.getElementsByTagName("sheet")].find(entry => entry.getAttribute("name") === "hcpi_m");
  const id = sheet?.getAttribute("r:id");
  const relations = xml(await archive.read("xl/_rels/workbook.xml.rels"));
  const target = [...relations.getElementsByTagName("Relationship")].find(entry => entry.getAttribute("Id") === id)?.getAttribute("Target");
  const path = target?.replace(/^\/xl\//, "");
  if (!path || !/^worksheets\/sheet\d+\.xml$/.test(path)) throw new Error("世界銀行Excelの hcpi_m シートが見つかりません。");
  const shared = archive.entries.has("xl/sharedStrings.xml") ? xml(await archive.read("xl/sharedStrings.xml")) : null;
  const strings = shared ? [...shared.getElementsByTagName("si")].map(el => el.textContent) : [];
  const [header, ...rows] = xmlRows(xml(await archive.read("xl/" + path)), strings);
  if (header?.[0] !== "Country Code" || header[3] !== "Indicator Type") throw new Error("世界銀行Excelの列構成が一致しません。");
  const columns = monthlyColumns(header, value => String(value ?? "").replace(/^(\d{4})(\d{2})$/, "$1-$2"));
  const data = new Map(), names = new Map();
  for (const row of rows) {
    const [code, , name, kind] = row;
    if (!/^[A-Z]{3}$/.test(code ?? "") || kind?.toLowerCase() !== "index") continue;
    addEconomy(data, names, code, name, observations(columns, i => row[i] ?? ""));
  }
  if (!data.size) throw new Error("世界銀行Excelに月次総合CPI指数がありません。");
  return { data, names, network: "world-bank", label: "世界銀行 · 月次総合CPI（履歴）" };
}

export async function readGlobalInflation(file) {
  if (file.size > MAX_FILE) throw new Error("ファイルは12 MB以下にしてください。");
  if (/\.csv$/i.test(file.name)) return readBisCsv(await file.text());
  const archive = zipEntries(new Uint8Array(await file.arrayBuffer()));
  if (/\.xlsx$/i.test(file.name)) return readWorldBank(archive);
  const entry = [...archive.entries.keys()].find(name => /^WS_LONG_CPI_csv_col\.csv$/i.test(name));
  if (!entry) throw new Error("BISの月次CPI ZIP（CSV、横持ち形式）を選んでください。");
  return readBisCsv(await archive.read(entry));
}
