"""クロスセクショナル・ロングショートのバックテスト。

## 時間軸の約束

    シグナル日 D    … その日の判断締め切り時点の情報だけでスコアを作る
    約定日 E = D+L  … L = ExecutionConvention.execution_lag_sessions
    保有            … 次のリバランスの約定日 E' まで
    期間リターン     … P(E') / P(E) - 1

「D の終値でスコアを作り、D の終値で建てる」は実行不能なので実装していない
(`execution_lag_sessions=0` は `leakage.assert_label_alignment` で弾かれる)。

## コスト

回転率に比例させるのではなく、**銘柄ごとの発注代金**から計算する。
回転率×一定 bps だと、同じ回転率でも「大型株 10 銘柄」と「小型株 200 銘柄」で
コストが同じになってしまう。実際には後者のほうがインパクトで数倍高い。

## ドリフト

前回のウェイトは保有期間中に価格変動でずれる。ずれた後のウェイトと新しい
目標ウェイトの差が実際の発注量。これを無視して「毎回グロス 100% を建て直す」
と、回転率を最大 2 倍過大評価し、コストを過大に見積もる (保守側だが、
キャパシティ分析の結論が変わるので正しく計算する)。

ドリフト後のウェイトは **純資産 (NAV) を分母** に取る。グロス (絶対値合計) で
割り直すと、ロング 20% / ショート 20% / 現金 60% が価格変化ゼロでも
50% / -50% に化け、同じ目標を維持するだけで売買が発生したことになる。

## 注文時点で知り得ないものを使わない

    流動性 (ADV)   … 約定日の **前営業日まで** の売買代金だけで計算する。
                     約定日当日の代金は、寄り付きで発注する時点では未確定。
    売買可能性      … 約定日の価格が付いているかだけで決める。**出口の価格が
                     将来欠けるか** は見ない (見ると、上場廃止・売買停止に
                     なる銘柄をバックテストだけが事前に避けてしまう)。

出口の価格が無い銘柄は「保有中に起きたイベント」として処理する:
    - 保有期間中に最後に付いた価格があれば、それで評価する (stale exit)
    - 約定後に一度も価格が付かなければ、ロングは `missing_exit_long_return`
      (既定 -100%)、ショートは利益 0 とする。どちらの側にも有利にしない。

## コスト不明はコスト 0 ではない

発注があるのに ADV が無い銘柄は、インパクトが計算できない。0 円にすると
流動性の分からない銘柄ほど無料で売買できたことになる。`unknown_cost_policy`:
    "conservative" … `unknown_cost_bps` (片道。既定 100bp) を明示的な仮定として課す
    "raise"        … その場で止める
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from .calendar import ExecutionConvention
from .costs import CostModel
from .leakage import assert_label_alignment
from .metrics import summary
from .portfolio import PortfolioConstraints
from .prices import PricePanel


@dataclass
class BacktestConfig:
    rebalance_days: int = 20
    capital_jpy: float = 10_000_000.0
    conv: ExecutionConvention = field(default_factory=ExecutionConvention)
    constraints: PortfolioConstraints = field(default_factory=PortfolioConstraints)
    #: シグナルを追加で何営業日遅らせるか (ストレステスト用。0 が既定)
    signal_delay_days: int = 0
    seed: int = 20260910
    #: 約定後に一度も価格が付かなかったロングの期間リターン (上場廃止の保守的な扱い)
    missing_exit_long_return: float = -1.0
    #: 発注があるのにコストが計算できない (ADV 欠損) ときの扱い: "conservative" | "raise"
    unknown_cost_policy: str = "conservative"
    #: "conservative" のときに課す片道コスト (bps)。実測ではなく明示的な仮定
    unknown_cost_bps: float = 100.0


@dataclass
class BacktestResult:
    returns: pd.Series
    gross_returns: pd.Series
    turnover: pd.Series
    costs: pd.Series
    weights: pd.DataFrame
    stats: dict
    meta: dict

    def to_dict(self) -> dict:
        return {"stats": self.stats, "meta": self.meta}


def run_backtest(
    scores: pd.DataFrame,
    panel: PricePanel,
    cost_model: CostModel,
    config: BacktestConfig,
    *,
    weight_fn: Callable[..., pd.Series],
    sectors: pd.Series | None = None,
    adv_window: int = 20,
    label: str = "strategy",
) -> BacktestResult:
    """スコア行列からロングショートのリターン系列を作る。

    Parameters
    ----------
    scores:
        index=シグナル日, columns=code。その日のクロスセクションスコア。
        欠損は「その銘柄はその日評価できない」であり、0 ではない。
    weight_fn:
        `(scores_row, sectors=, adv=, capital_jpy=, constraints=) -> weights` な関数。
        `portfolio.quantile_weights` などを部分適用して渡す。
    """
    cal = panel.calendar
    assert_label_alignment(pd.DatetimeIndex(scores.index), cal, config.conv.execution_lag_sessions)

    if config.unknown_cost_policy not in ("conservative", "raise"):
        raise ValueError(f"未知の unknown_cost_policy: {config.unknown_cost_policy}")

    px = panel.price_for(config.conv.execution_price)
    # 約定日の前営業日までで確定した ADV。shift(1) を外すと、約定日当日の
    # 売買代金 (発注時点では未確定) が建玉の大きさとコストに入り込む。
    adv_known = panel.adv(adv_window).shift(1)

    # リバランス日: シグナルのある営業日を rebalance_days おきに拾う
    signal_dates = [d for d in scores.index if cal.position(d) is not None]
    if len(signal_dates) < 2:
        raise ValueError("シグナル日がカレンダー上に 2 日以上必要")
    rebal_dates = signal_dates[:: max(1, config.rebalance_days)]

    total_lag = config.conv.execution_lag_sessions + config.signal_delay_days
    rows: list[dict] = []
    weight_rows: dict[pd.Timestamp, pd.Series] = {}
    prev_w = pd.Series(0.0, index=scores.columns, dtype=float)
    skipped: list[str] = []
    nav = 1.0
    events = {"stale_exit": 0, "missing_exit": 0, "unknown_cost_trades": 0}
    ruined = False

    for i, d in enumerate(rebal_dates[:-1]):
        entry = cal.shift(d, total_lag)
        nxt = rebal_dates[i + 1]
        exit_ = cal.shift(nxt, total_lag)
        if entry is None or exit_ is None or entry not in px.index or exit_ not in px.index:
            skipped.append(str(pd.Timestamp(d).date()))
            continue

        capital = config.capital_jpy * nav
        adv_row = (
            adv_known.loc[entry].reindex(scores.columns)
            if entry in adv_known.index
            else pd.Series(np.nan, index=scores.columns)
        )

        row = scores.loc[d]
        w = weight_fn(
            row,
            sectors=sectors,
            adv=adv_row,
            capital_jpy=capital,
            constraints=config.constraints,
        ).reindex(scores.columns).fillna(0.0)

        p0 = px.loc[entry].reindex(scores.columns)
        # 売買可能性は約定日の価格だけで決める。出口の価格は見ない。
        tradable = p0.notna() & (p0 > 0)
        w = w.where(tradable, 0.0)
        gross = w.abs().sum()
        if gross <= 1e-12:
            skipped.append(str(pd.Timestamp(d).date()))
            continue
        # 1 を超えたときだけ縮める。1 未満へ引き上げ直すと、
        # 建てられない銘柄を外したぶんが残りの銘柄に集中し、
        # portfolio 側で当てた 1 銘柄上限・ADV 上限が解ける。
        if gross > 1.0 + 1e-12:
            w = w / gross

        # 出口価格: 約定日より後、出口日までに最後に付いた価格
        window = px.loc[entry:exit_].reindex(columns=scores.columns)
        p1_exact = window.iloc[-1]
        after_entry = window.iloc[1:]
        p1_last = after_entry.ffill().iloc[-1] if len(after_entry) else p1_exact
        held = w.abs() > 1e-12
        stale = held & p1_exact.isna() & p1_last.notna()
        missing = held & p1_last.isna()
        with np.errstate(divide="ignore", invalid="ignore"):
            period_ret = (p1_last / p0 - 1.0).replace([np.inf, -np.inf], np.nan)
        if missing.any():
            period_ret = period_ret.where(
                ~missing, np.where(w > 0, config.missing_exit_long_return, 0.0)
            )
        # 建てていない銘柄の NaN は寄与 0 (ウェイトが 0)。建てた銘柄に NaN は残らない。
        period_ret = period_ret.where(held, 0.0)
        events["stale_exit"] += int(stale.sum())
        events["missing_exit"] += int(missing.sum())

        # 発注量 = 目標ウェイト - ドリフト後の前回ウェイト
        delta = (w - prev_w).abs()
        trade_value = delta * capital
        raw_cost = np.asarray(
            cost_model.trade_cost_jpy(trade_value.to_numpy(), adv_row.to_numpy()), dtype=float
        )
        traded = trade_value.to_numpy() > 1e-9
        unknown = traded & ~np.isfinite(raw_cost)
        if unknown.any():
            if config.unknown_cost_policy == "raise":
                names = list(scores.columns[unknown][:5])
                raise ValueError(
                    f"{pd.Timestamp(entry).date()} の発注 {int(unknown.sum())} 件でコストが"
                    f"計算できない (ADV 欠損)。例: {names}"
                )
            raw_cost = np.where(
                unknown, trade_value.to_numpy() * config.unknown_cost_bps / 1e4, raw_cost
            )
            events["unknown_cost_trades"] += int(unknown.sum())
        # 発注が無い銘柄のコストは 0 (これは「不明」ではなく本当の 0)
        cost_jpy = float(np.where(traded, raw_cost, 0.0).sum())

        holding_days = float(cal.position(exit_) - cal.position(entry))
        short_value = float(w[w < 0].abs().sum() * capital)
        borrow = float(np.nan_to_num(cost_model.borrow_cost_jpy(short_value, holding_days)))

        gross_ret = float((w * period_ret).sum())
        cost_ret = (cost_jpy + borrow) / capital
        net_ret = gross_ret - cost_ret

        rows.append({
            "date": pd.Timestamp(nxt),
            "entry": entry,
            "exit": exit_,
            "gross_return": gross_ret,
            "cost": cost_ret,
            "net_return": net_ret,
            "turnover": float(delta.sum() / 2.0),
            "n_long": int((w > 0).sum()),
            "n_short": int((w < 0).sum()),
            "gross": float(w.abs().sum()),
            "holding_days": holding_days,
            "nav_start": nav,
        })
        weight_rows[pd.Timestamp(d)] = w

        # 次の期の開始ウェイト = 価格変動後の建玉評価額 / 期末の純資産。
        # 分母は NAV。グロスで割ると現金とグロスエクスポージャーが消える。
        nav_factor = 1.0 + net_ret
        if nav_factor <= 1e-9:
            ruined = True
            nav = 0.0
            break
        prev_w = (w * (1.0 + period_ret)) / nav_factor
        nav *= nav_factor

    if not rows:
        raise ValueError(
            "有効なリバランス期間が 1 つも無い。価格系列とシグナルの日付が"
            "噛み合っていない可能性が高い。"
        )

    df = pd.DataFrame(rows).set_index("date")
    periods_per_year = 252.0 / max(1, config.rebalance_days)
    stats = summary(df["net_return"], turnover=df["turnover"], periods_per_year=int(round(periods_per_year)))
    stats_gross = summary(df["gross_return"], periods_per_year=int(round(periods_per_year)))

    meta = {
        "label": label,
        "n_rebalances": int(len(df)),
        "skipped_rebalances": len(skipped),
        "skipped_sample": skipped[:5],
        "rebalance_days": config.rebalance_days,
        "capital_jpy": config.capital_jpy,
        "execution": config.conv.describe(),
        "signal_delay_days": config.signal_delay_days,
        "adv_basis": f"rolling({adv_window}).shift(1) — 約定日の前営業日まで",
        "accounting": "NAV 分母のドリフト。現金は利回り 0。資本は複利で更新",
        "final_nav": float(nav),
        "ruined": ruined,
        "holding_events": dict(events),
        "missing_exit_long_return": config.missing_exit_long_return,
        "unknown_cost": {"policy": config.unknown_cost_policy, "bps": config.unknown_cost_bps},
        "cost_model": cost_model.describe(),
        "price_adjustment_mode": panel.adjustment_mode,
        "turnover_source": panel.turnover.attrs.get("mode", "unknown"),
        "gross_stats": stats_gross,
        "cost_drag_annual": float(df["cost"].mean() * periods_per_year),
        "gross_mean": float(df["gross"].mean()),
        # 片道回転率 1 (=資本と同額の売買) あたりのコスト。規模を上げたときに
        # 建玉が縮んでコスト率が下がって見えるのを、こちらで見破る。
        "cost_per_turnover_bps": (
            float(df["cost"].sum() / (2.0 * df["turnover"].sum()) * 1e4)
            if df["turnover"].sum() > 1e-12 else None
        ),
        "constraints": {
            "max_position": config.constraints.max_position,
            "max_sector_net": config.constraints.max_sector_net,
            "max_adv_participation": config.constraints.max_adv_participation,
            "dollar_neutral": config.constraints.dollar_neutral,
        },
        "seed": config.seed,
    }

    return BacktestResult(
        returns=df["net_return"],
        gross_returns=df["gross_return"],
        turnover=df["turnover"],
        costs=df["cost"],
        weights=pd.DataFrame(weight_rows).T if weight_rows else pd.DataFrame(),
        stats=stats,
        meta=meta,
    )


def capacity_curve(
    scores: pd.DataFrame,
    panel: PricePanel,
    cost_model: CostModel,
    config: BacktestConfig,
    *,
    weight_fn: Callable[..., pd.Series],
    capitals: list[float],
    sectors: pd.Series | None = None,
) -> pd.DataFrame:
    """資産規模ごとに回してキャパシティ曲線を作る。

    小口では効かなかった流動性制約とインパクトが、規模を上げると効き始める。
    シャープが落ち始める点がその戦略のキャパシティ。無限に儲かる戦略は無い、
    という当たり前のことを数字で確認する工程。
    """
    rows = []
    for cap in capitals:
        cfg = BacktestConfig(
            rebalance_days=config.rebalance_days,
            capital_jpy=cap,
            conv=config.conv,
            constraints=config.constraints,
            signal_delay_days=config.signal_delay_days,
            seed=config.seed,
            missing_exit_long_return=config.missing_exit_long_return,
            unknown_cost_policy=config.unknown_cost_policy,
            unknown_cost_bps=config.unknown_cost_bps,
        )
        try:
            res = run_backtest(scores, panel, cost_model, cfg, weight_fn=weight_fn,
                               sectors=sectors, label=f"capital={cap:,.0f}")
            rows.append({
                "capital_jpy": cap,
                "sharpe": res.stats["sharpe"],
                "annual_return": res.stats["annual_return"],
                "cost_drag_annual": res.meta["cost_drag_annual"],
                "cost_per_turnover_bps": res.meta["cost_per_turnover_bps"],
                "gross_mean": res.meta["gross_mean"],
                "turnover_mean": res.stats.get("turnover_mean"),
                "max_drawdown": res.stats["max_drawdown"],
            })
        except ValueError as e:
            rows.append({"capital_jpy": cap, "sharpe": None, "error": str(e)[:120]})
    return pd.DataFrame(rows)
