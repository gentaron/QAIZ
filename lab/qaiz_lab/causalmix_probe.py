"""CausalMix の数値ベースライン検証用プローブ (合成データのみ)。

遅れ付きの既知因果を持つ合成時系列を作り、遅れ相関の最大値から辺を選ぶ
単純な数値ベースラインの辺復元率 (F1) を出力する。LLM や外部サービスは
使わず、固定シードだけで再現できる。ここで得る指標は市場に関する発見では
なく、パイプライン検証用の合成データ指標である。
"""

from __future__ import annotations

import json

import numpy as np

SCHEMA = "qaiz.causalmix-probe/1"
DEFAULT_SEED = 20270101
N_VARIABLES = 6
N_STEPS = 400
MAX_LAG = 2
THRESHOLD = 0.35
EFFECT_COEF = 0.8
NOISE_SD = 1.0

#: 既知の遅れ付き因果 (cause, effect, lag)。cause は互いに独立な白色雑音。
TRUE_EDGES: tuple[tuple[int, int, int], ...] = (
    (0, 1, 1),
    (2, 3, 2),
    (4, 5, 1),
)


def make_series(n_steps: int = N_STEPS, seed: int = DEFAULT_SEED) -> np.ndarray:
    """既知の遅れ付き因果を埋め込んだ合成時系列 (変数 x 時刻)。"""
    rng = np.random.default_rng(seed)
    x = rng.standard_normal((N_VARIABLES, n_steps))
    for cause, effect, lag in TRUE_EDGES:
        shifted = np.zeros(n_steps)
        shifted[lag:] = EFFECT_COEF * x[cause, :-lag]
        x[effect] = shifted + NOISE_SD * rng.standard_normal(n_steps)
    return x


def lag_corr(x: np.ndarray, cause: int, effect: int, lag: int) -> float:
    """cause(t-lag) と effect(t) の相関。分散ゼロなら 0.0。"""
    a = x[cause, :-lag]
    b = x[effect, lag:]
    if a.size < 3 or a.std() < 1e-12 or b.std() < 1e-12:
        return 0.0
    return float(np.corrcoef(a, b)[0, 1])


def lag_baseline(
    x: np.ndarray, max_lag: int = MAX_LAG, threshold: float = THRESHOLD
) -> set[tuple[int, int, int]]:
    """各順序対で最大の絶対遅れ相関を取り、閾値以上なら辺とみなす。"""
    predicted: set[tuple[int, int, int]] = set()
    n_vars = x.shape[0]
    for cause in range(n_vars):
        for effect in range(n_vars):
            if cause == effect:
                continue
            best_lag, best_score = max(
                ((lag, abs(lag_corr(x, cause, effect, lag))) for lag in range(1, max_lag + 1)),
                key=lambda item: item[1],
            )
            if best_score >= threshold:
                predicted.add((cause, effect, best_lag))
    return predicted


def edge_recovery(
    predicted: set[tuple[int, int, int]],
    truth: set[tuple[int, int, int]] = set(TRUE_EDGES),
) -> dict[str, float]:
    """辺集合の precision / recall / F1 を返す。F1 を主要指標とする。"""
    tp = len(predicted & truth)
    precision = tp / len(predicted) if predicted else 0.0
    recall = tp / len(truth) if truth else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "edge_recovery_f1": round(f1, 4),
    }


def run(
    seed: int = DEFAULT_SEED,
    n_steps: int = N_STEPS,
    max_lag: int = MAX_LAG,
    threshold: float = THRESHOLD,
) -> dict:
    """合成時系列を作り、数値ベースラインの辺復元指標を返す。"""
    x = make_series(n_steps=n_steps, seed=seed)
    predicted = lag_baseline(x, max_lag=max_lag, threshold=threshold)
    metrics = edge_recovery(predicted)
    return {
        "schema": SCHEMA,
        "synthetic": True,
        "seed": seed,
        "n_steps": n_steps,
        "max_lag": max_lag,
        "threshold": threshold,
        "true_edges": [list(edge) for edge in sorted(TRUE_EDGES)],
        "predicted_edges": [list(edge) for edge in sorted(predicted)],
        **metrics,
        "notes": [
            "合成データによる数値ベースラインの検証であり、市場や因果構造の発見ではない。",
            "LLM・外部モデル・ネットワーク・有料サービスは使用しない。",
            "固定シードで再現可能。F1 は既知の辺 (cause, effect, lag) に対する値。",
        ],
    }


if __name__ == "__main__":
    print(json.dumps(run(), ensure_ascii=False, indent=2))
