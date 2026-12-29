"""固定シードのパラメータ探索。

候補パラメータを決定的に探索し、時刻で分割した保留データのスコアで
最良を選ぶ。乱数は関数内で完結するため、同じ入力と同じシードなら
何度呼んでも同じ結果になる。`cutoff` より後の行は一切読まない。

注意: ここで選んだ最良値は探索の副産物を含む。試行回数を過少申告せず
`n_trials` を過適合評価 (DSR / PBO) に渡すこと。
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from itertools import product
from typing import Any

import numpy as np
import pandas as pd

DEFAULT_SEED = 20260910


def select_best_params(
    series: pd.Series,
    param_space: Mapping[str, Sequence[Any]],
    score: Callable[[dict[str, Any], pd.Series, pd.Series], float],
    *,
    cutoff: Any | None = None,
    holdout_fraction: float = 0.25,
    n_trials: int | None = None,
    seed: int = DEFAULT_SEED,
) -> dict:
    """候補パラメータを固定シードで探索し、保留データの最良値を返す。

    Parameters
    ----------
    series:
        時系列 (index は時刻順に並べ替える)。`cutoff` があればそれ以前だけを使う。
    param_space:
        パラメータ名 → 候補値の列。直積で候補を作る。
    score:
        `(params, train, holdout) -> score`。大きいほど良い。NaN/inf は無視する。
    cutoff:
        評価に使う最終時刻 (含む)。これより未来の行は分割にも探索にも使わない。
    holdout_fraction:
        先頭から時系列順に分割し、末尾のこの割合を保留データにする。
    n_trials:
        評価する候補数の上限。省略時は全候補。上限より多い場合は
        固定シードで重複なしに抽出する。
    seed:
        候補抽出に使うシード。関数外の乱数状態には触れない。
    """
    if not 0.0 < holdout_fraction < 1.0:
        raise ValueError(f"holdout_fraction は (0,1): {holdout_fraction}")
    if n_trials is not None and n_trials < 1:
        raise ValueError(f"n_trials は 1 以上: {n_trials}")

    s = pd.Series(series).astype(float).sort_index()
    if cutoff is not None:
        s = s.loc[s.index <= cutoff]
    s = s.dropna()
    if len(s) < 2:
        raise ValueError("時系列が 2 点未満で分割できない")

    split = int(len(s) * (1.0 - holdout_fraction))
    split = min(max(split, 1), len(s) - 1)
    train, holdout = s.iloc[:split], s.iloc[split:]

    keys = sorted(param_space)
    if not keys or any(len(param_space[k]) == 0 for k in keys):
        raise ValueError("param_space に候補がない")
    candidates = [
        dict(zip(keys, values, strict=True))
        for values in product(*(param_space[k] for k in keys))
    ]

    if n_trials is not None and n_trials < len(candidates):
        rng = np.random.default_rng(seed)
        chosen = np.sort(rng.choice(len(candidates), size=n_trials, replace=False))
        candidates = [candidates[int(i)] for i in chosen]

    best_params: dict[str, Any] | None = None
    best_score = float("-inf")
    for params in candidates:
        value = float(score(dict(params), train.copy(), holdout.copy()))
        if not np.isfinite(value):
            continue
        if best_params is None or value > best_score:
            best_params, best_score = params, value
    if best_params is None:
        raise ValueError("有限のスコアを得た候補がない")

    return {
        "best_params": best_params,
        "best_score": best_score,
        "n_trials": len(candidates),
        "seed": int(seed),
        "train_start": str(train.index[0]),
        "train_end": str(train.index[-1]),
        "holdout_start": str(holdout.index[0]),
        "holdout_end": str(holdout.index[-1]),
    }
