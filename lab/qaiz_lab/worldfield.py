"""World Field の日次観測 — 取り込み・ラベル付け・検定・検出力。

Worker (`src/worldfield/`) は 1 UTC 日 1 観測を DO に残すだけで、予測はしない。
ここで次の 4 つを担う。

1. **取り込み** (`sync`): `/api/worldfield/history` を遡って `data/point_in_time/worldfield/` に
   1 日 1 ファイルで保存する。既にあるファイルは上書きしない (先勝ち)。これは再構成できない
   観測なのでコミットする (.gitignore の例外)。
2. **ラベル付け** (`align`): 観測 → 「観測の直後に始まる米国セッション」の終値→終値リターン。
   観測が次のセッションの寄り付き (保守的に 13:00 UTC) 以降なら捨てる。見ながら建てられないため。
3. **検定** (`evaluate`): 事前登録した単変量の時系列 rank IC だけ。特徴量 5 本 → ボンフェローニ。
   相互作用・ロジスティック・ハイパーパラメータ探索はしない。N が足りるまでは判定しない。
4. **検出力** (`required_days`): ある大きさの IC を見分けるのに何取引日の観測が要るか。

PR #87 の判定ルール (`pr87_rule`) も比較用に移植してある。偽陽性率を実データのリターンで測り、
採用しなかった理由を数字で残すため。本番からは呼ばない。
"""

from __future__ import annotations

import json
import math
import urllib.request
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import pandas as pd

from .validation.ic import newey_west_t

SCHEMA = "qaiz.worldfield/1"
KEYS = ("breadth200", "upShare", "attention", "trendSurge", "physicalAnomaly")

#: 判定に必要な最小行数 (取引日)。これ未満は "insufficient evidence" で、数字を見ても判断しない
MIN_ROWS = 250
#: 有意水準 (両側) と、特徴量の本数で割ったボンフェローニの閾値
ALPHA = 0.05
#: Newey-West のラグ。特徴量の持続性とボラティリティの塊を吸収する
NW_LAGS = 5
#: 米国セッションの引けの後、とみなす時刻 (UTC)。夏 20:00 / 冬 21:00 に余裕を持たせる
CLOSE_UTC_HOUR = 22
#: 次のセッションの寄り付き前、とみなす時刻 (UTC)。夏 13:30 / 冬 14:30 より前に置く
OPEN_UTC_HOUR = 13


def _z_two_sided(alpha: float) -> float:
    """標準正規の両側分位点 (scipy を使わない。二分法で十分)。"""
    lo, hi = 0.0, 10.0
    for _ in range(100):
        mid = (lo + hi) / 2
        if math.erfc(mid / math.sqrt(2)) > alpha:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


Z_BONF = _z_two_sided(ALPHA / len(KEYS))


# ---------------------------------------------------------------- 取り込み

def sync(url: str, out_dir: Path, *, max_pages: int = 60, opener=None) -> dict:
    """Worker の履歴を 30 日ずつ遡って保存する。既存ファイルは決して上書きしない。"""
    out_dir.mkdir(parents=True, exist_ok=True)
    base = url.rstrip("/")
    end = datetime.now(UTC).date().isoformat()
    written = skipped = empty_pages = 0
    fetch = opener or (lambda u: json.loads(urllib.request.urlopen(u, timeout=30).read()))
    for _ in range(max_pages):
        page = fetch(f"{base}/api/worldfield/history?end={end}&days=30")
        if page.get("schema") != "qaiz.worldfield-history/1":
            raise ValueError(f"想定外のスキーマ: {page.get('schema')!r}")
        for s in page["states"]:
            if s.get("schema") != SCHEMA:
                raise ValueError(f"想定外の観測スキーマ: {s.get('schema')!r}")
            d = s["observedAt"][:10]
            f = out_dir / f"{d}.json"
            if f.exists():
                skipped += 1
                continue
            f.write_text(json.dumps(s, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
            written += 1
        empty_pages = empty_pages + 1 if page["count"] == 0 else 0
        if empty_pages >= 2:
            break
        end = page["previousEnd"]
    return {"written": written, "skipped_existing": skipped, "dir": str(out_dir)}


def load_states(archive_dir: Path) -> pd.DataFrame:
    """保存済みの日次観測を 1 行 1 観測の表にする。欠損は NaN (0 で埋めない)。"""
    rows = []
    for f in sorted(archive_dir.glob("*.json")) if archive_dir.exists() else []:
        s = json.loads(f.read_text(encoding="utf-8"))
        if s.get("schema") != SCHEMA:
            raise ValueError(f"{f}: 想定外のスキーマ {s.get('schema')!r}")
        if s["observedAt"][:10] != f.stem:
            raise ValueError(f"{f}: ファイル名の日付と observedAt が食い違う (先勝ちの規律が崩れている)")
        row = {"observed_at": pd.Timestamp(s["observedAt"])}
        for k in KEYS:
            v = (s["features"].get(k) or {}).get("value")
            src = (s["features"].get(k) or {}).get("sourceAt")
            # 出所の時刻が観測より後なら、その値は観測時点で見えていなかった
            if v is not None and src is not None and pd.Timestamp(src) > row["observed_at"]:
                raise ValueError(f"{f}: {k} の出所時刻が観測時刻より後 (未来の情報)")
            row[k] = float(v) if v is not None else np.nan
        rows.append(row)
    cols = ["observed_at", *KEYS]
    return pd.DataFrame(rows, columns=cols).sort_values("observed_at").reset_index(drop=True)


# ---------------------------------------------------------------- ラベル付け

def align(states: pd.DataFrame, closes: pd.Series) -> pd.DataFrame:
    """各観測を「直後の米国セッション」のリターンに対応づける。

    closes: 米国のセッション日 (tz なしの日付) → 終値。
    観測 t の直前に引けたセッション D (D の 22:00 UTC <= t) と、その次のセッション N を探す。
    t が N の 13:00 UTC 以降なら捨てる (寄り付きに間に合わない)。
    同じ N に複数の観測が当たる (週末) ときは、寄り付き前で最も新しい観測を残す。
    """
    closes = closes.dropna().sort_index()
    sessions = pd.DatetimeIndex(closes.index).normalize()
    close_at = sessions + pd.Timedelta(hours=CLOSE_UTC_HOUR)
    out = []
    for _, r in states.iterrows():
        t = r["observed_at"].tz_convert("UTC").tz_localize(None)
        i = int(close_at.searchsorted(t, side="right")) - 1  # 引けが t 以前の最後のセッション
        if i < 0 or i + 1 >= len(sessions):
            continue
        d, n = sessions[i], sessions[i + 1]
        if t >= n + pd.Timedelta(hours=OPEN_UTC_HOUR):
            continue
        out.append({**{k: r[k] for k in KEYS}, "observed_at": r["observed_at"], "session": n,
                    "ret": math.log(closes.iloc[i + 1] / closes.iloc[i]), "from_close": d})
    df = pd.DataFrame(out)
    if df.empty:
        return pd.DataFrame(columns=["observed_at", "session", "from_close", "ret", *KEYS])
    return (df.sort_values("observed_at").groupby("session", as_index=False).last()
            .sort_values("session").reset_index(drop=True))


# ---------------------------------------------------------------- 検定

def _rank_z(x: np.ndarray) -> np.ndarray:
    r = pd.Series(x).rank(method="average").to_numpy()
    return (r - r.mean()) / r.std(ddof=0)


def ts_rank_ic(x: np.ndarray, y: np.ndarray) -> dict:
    """時系列の rank 相関と Newey-West t。順位に直して Pearson (= Spearman, scipy 不要)。"""
    m = ~(np.isnan(x) | np.isnan(y))
    x, y = x[m], y[m]
    n = int(len(x))
    if n < 10 or np.std(x) == 0 or np.std(y) == 0:
        return {"n": n, "ic": None, "t_nw": None}
    p = _rank_z(x) * _rank_z(y)
    t = newey_west_t(pd.Series(p), overlap=NW_LAGS + 1)
    return {"n": n, "ic": round(float(p.mean()), 4), "t_nw": None if t is None else round(t, 2)}


def evaluate(rows: pd.DataFrame, *, min_rows: int = MIN_ROWS) -> dict:
    """事前登録した検定。特徴量ごとの単変量 rank IC だけ。合成・相互作用はしない。"""
    per = {k: ts_rank_ic(rows[k].to_numpy(float), rows["ret"].to_numpy(float)) if len(rows) else
           {"n": 0, "ic": None, "t_nw": None} for k in KEYS}
    n = int(len(rows))
    if n < min_rows:
        level = "insufficient evidence"
        reason = f"ラベル付きの観測 {n} 行 < 事前登録の最小 {min_rows} 行。数字を見ても判断しない"
    else:
        sig = [k for k, v in per.items() if v["t_nw"] is not None and abs(v["t_nw"]) > Z_BONF]
        level = "weak evidence" if sig else "no evidence"
        reason = (f"|t(NW)| > {Z_BONF:.2f} (ボンフェローニ {len(KEYS)} 本): {', '.join(sig)}"
                  if sig else f"どの特徴量も |t(NW)| <= {Z_BONF:.2f}")
    return {"rows": n, "per_feature": per, "evidence_level": level, "reason": reason,
            "first_session": None if not n else str(rows["session"].iloc[0].date()),
            "last_session": None if not n else str(rows["session"].iloc[-1].date())}


# ---------------------------------------------------------------- 検出力

def required_days(ic: float, *, z_alpha: float = Z_BONF, power: float = 0.8) -> int:
    """IC = ic を両側・ボンフェローニ補正で、指定の検出力で見分けるのに要る観測数 (取引日)。

    相関の t ≈ r√n。n ≈ ((z_α + z_β) / r)^2。自己相関があれば有効 N が減るので、これは下限。
    """
    z_beta = _z_two_sided(2 * (1 - power))
    return int(math.ceil(((z_alpha + z_beta) / ic) ** 2))


# ---------------------------------------------------------------- PR #87 の判定ルール (比較用)

def _sigmoid(x: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(x, -35, 35)))


def _fit_predict(X: np.ndarray, y: np.ndarray, x_test: np.ndarray) -> float:
    """PR #87 の src/worldfield/research.ts の fit を忠実に移植 (固定 L2・160 反復・学習率 0.15)。"""
    Xb = np.hstack([np.ones((len(X), 1)), X])
    w = np.zeros(Xb.shape[1])
    reg = np.full(Xb.shape[1], 0.1)
    reg[0] = 0.0
    for _ in range(160):
        g = Xb.T @ (_sigmoid(Xb @ w) - y)
        w -= 0.15 * (g / len(X) + reg * w)
    return float(_sigmoid(np.concatenate([[1.0], x_test]) @ w))


def _pr87_design(v: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """v: (n, 5) の [0,1] 特徴量 (欠損なし)。market = 2 値 + 2 マスク、full = 5 値 + 5 マスク + 相互作用 4。"""
    z = 2 * v - 1
    market = np.hstack([z[:, :2], np.ones((len(v), 2))])
    inter = np.column_stack([z[:, 1] * z[:, 2], z[:, 1] * z[:, 4], z[:, 2] * z[:, 4], z[:, 1] * z[:, 2] * z[:, 4]])
    full = np.hstack([z, np.ones((len(v), 5)), inter])
    return market, full


def pr87_rule(v: np.ndarray, y: np.ndarray) -> str:
    """PR #87 の evaluate() と同じ判定。行は 1 日ずつ連続していると仮定 (学習 = 前日より前に解決した行)。"""
    market, full = _pr87_design(v)
    pb, pm, pf, ys = [], [], [], []
    for i in range(len(y)):
        tr = np.arange(0, max(0, i - 1))  # resolvedAt < 予測時刻 → 直前の行は未解決
        if len(tr) < 60:
            continue
        pos = int(y[tr].sum())
        if pos < 10 or len(tr) - pos < 10:
            continue
        pb.append((pos + 1) / (len(tr) + 2))
        pm.append(_fit_predict(market[tr], y[tr], market[i]))
        pf.append(_fit_predict(full[tr], y[tr], full[i]))
        ys.append(y[i])
    if len(ys) < 30:
        return "insufficient-history"
    ys_ = np.array(ys, float)

    def loss(p: list[float]) -> tuple[float, float]:
        q = np.clip(np.array(p), 1e-9, 1 - 1e-9)
        return float(np.mean((q - ys_) ** 2)), float(-np.mean(ys_ * np.log(q) + (1 - ys_) * np.log(1 - q)))

    (bb, bl), (mb, ml), (fb, fl) = loss(pb), loss(pm), loss(pf)
    return "candidate" if fb < bb and fb < mb and fl < bl and fl < ml else "no-incremental-evidence"


# ---------------------------------------------------------------- 帰無のシミュレーション

def null_features(n: int, rng: np.random.Generator) -> np.ndarray:
    """リターンと無関係な [0,1] の特徴量 5 本。

    breadth / upShare / physicalAnomaly は日次で強く持続する (AR(1) φ=0.98)。
    attention / trendSurge は持続が弱い (φ=0.5)。持続性は偽の相関を生みやすいので、
    実物に近い形で入れておかないと偽陽性率を過小評価する。
    """
    phis = (0.98, 0.98, 0.5, 0.5, 0.98)
    out = np.empty((n, 5))
    for j, phi in enumerate(phis):
        e = rng.standard_normal(n)
        x = np.empty(n)
        x[0] = e[0] / math.sqrt(1 - phi * phi)
        for t in range(1, n):
            x[t] = phi * x[t - 1] + e[t]
        out[:, j] = 1 / (1 + np.exp(-x * math.sqrt(1 - phi * phi)))
    return out


@dataclass
class NullCalibration:
    rows: int
    sims: int
    pr87_candidate_rate: float | None
    preregistered_false_positive_rate: float | None


def calibrate(returns: np.ndarray, rows: int, sims: int, seed: int, *, run_pr87: bool) -> NullCalibration:
    """実際のリターン列から長さ rows の連続区間を無作為に取り、無関係な特徴量で両ルールを回す。

    特徴量はリターンと独立なので、「候補」「有意」と出たものはすべて偽陽性。
    """
    rng = np.random.default_rng(seed)
    cand = fp = 0
    for _ in range(sims):
        s = int(rng.integers(0, len(returns) - rows))
        r = returns[s:s + rows]
        v = null_features(rows, rng)
        if run_pr87 and pr87_rule(v, (r > 0).astype(float)) == "candidate":
            cand += 1
        df = pd.DataFrame(v, columns=list(KEYS))
        df["ret"] = r
        df["session"] = pd.date_range("2000-01-03", periods=rows, freq="B")
        if evaluate(df, min_rows=0)["evidence_level"] == "weak evidence":
            fp += 1
    return NullCalibration(rows, sims, round(cand / sims, 3) if run_pr87 else None, round(fp / sims, 3))


def us_sessions_from_yahoo(raw_file: Path) -> pd.Series:
    """Yahoo chart の保存済み応答 → セッション日 → 調整後終値。"""
    r = json.loads(raw_file.read_text(encoding="utf-8"))["chart"]["result"][0]
    # Yahoo の日足のタイムスタンプは寄り付き時刻 (UTC)。日付だけ使う
    ts = pd.to_datetime(r["timestamp"], unit="s").normalize()
    close = r["indicators"]["quote"][0]["close"]
    adj = (r["indicators"].get("adjclose") or [{}])[0].get("adjclose") or close
    s = pd.Series(adj, index=ts, dtype=float).dropna()
    return s[~s.index.duplicated(keep="last")].sort_index()
