"""コマンドラインインタフェース。

    python -m qaiz_lab.cli doctor              環境と設定の健全性チェック
    python -m qaiz_lab.cli probe --provider …  データが実際に取れるかを実測
    python -m qaiz_lab.cli pit-sync --url …    Worker の PIT ジャーナルを取り込む
    python -m qaiz_lab.cli pit-verify          PIT アーカイブの検査 (自動退避の関門)
    python -m qaiz_lab.cli dictionary          DATA_DICTIONARY.md の表を再生成
    python -m qaiz_lab.cli run --experiment R001   研究を再現実行する
    python -m qaiz_lab.cli log                 実験ログの要約
    python -m qaiz_lab.cli pebbles-…           石ころ層 (status/collect/manifest/import/brief/map)

`run --experiment R001` で同じ結果が再現できることを目標にしている
(README 92)。再現に必要なもの — シード・設定・git revision — は
結果 JSON の `run_context` に全部入る。
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pandas as pd

from . import rights
from .config import CONFIG_DIR, DATA_DIR, REPO_ROOT, git_revision
from .pebbles import collect as pebble_collect
from .pebbles import hypotheses, map3d, relate, store
from .pebbles.catalog import FEEDS


def cmd_doctor(args: argparse.Namespace) -> int:
    """依存・設定・データの有無を確認する。"""
    ok = True
    print("== 環境 ==")
    print(f"  python        : {sys.version.split()[0]}")
    print(f"  git revision  : {git_revision()}")

    for mod, required in [("numpy", True), ("pandas", True), ("pyarrow", False),
                          ("sklearn", False), ("lightgbm", False), ("matplotlib", False)]:
        try:
            m = __import__(mod)
            print(f"  {mod:<14}: {getattr(m, '__version__', '?')}")
        except ImportError:
            mark = "必須 — 未インストール" if required else "任意 (未インストール)"
            print(f"  {mod:<14}: {mark}")
            ok &= not required

    print("\n== 設定 ==")
    for name in ["universe.jp.json", "costs.jp.json", "research/r001_margin.json",
                 "parity_vectors.json"]:
        p = CONFIG_DIR / name
        status = "OK" if p.exists() else "見つからない"
        print(f"  {name:<28}: {status}")
        ok &= p.exists()

    print("\n== データ ==")
    for sub in ["raw", "normalized", "point_in_time", "features", "cache"]:
        p = DATA_DIR / sub
        n = len(list(p.glob("**/*"))) if p.exists() else 0
        print(f"  data/{sub:<16}: {'無し' if not p.exists() else f'{n} 件'}")

    print("\n== 無料構成の確認 ==")
    print("  有料サービスへの依存: 無し (J-Quants Free / Stooq / QAIZ Worker のみ)")
    print("  J-Quants Free の制約: データ期間約2年・約12週遅延 (二次情報。要一次確認)")
    print("  → 遅延が事実なら、この構成で作れるのは『研究用シグナル』であって")
    print("     『実運用シグナル』ではない。Paper Trading に進む前に要検討。")

    print("\n" + ("すべて OK" if ok else "不足がある (上記を参照)"))
    return 0 if ok else 1


def cmd_probe(args: argparse.Namespace) -> int:
    """データソースが実際に使えるかを実測して記録する。"""
    if args.provider == "jquants":
        from .providers.jquants import JQuantsProvider

        report = JQuantsProvider().probe(sample_date=args.date)
    elif args.provider == "qaiz":
        from .providers.qaiz_pit import QaizPitProvider

        report = QaizPitProvider(base_url=args.url, archive_path=args.archive).probe()
    else:
        print(f"未知のプロバイダ: {args.provider}", file=sys.stderr)
        return 2

    out = json.dumps(report.to_dict(), ensure_ascii=False, indent=2)
    print(out)
    if args.out:
        Path(args.out).write_text(out, encoding="utf-8")
        print(f"\n→ {args.out} に保存", file=sys.stderr)
    return 0 if report.available else 1


def cmd_pit_sync(args: argparse.Namespace) -> int:
    """Worker の PIT ジャーナルをローカルにアーカイブする。

    Worker 側の Durable Object には保持上限があるので、定期的に
    ローカルへ吸い出す。**吸い出していない期間は永久に埋まらない。**
    """
    from .providers.qaiz_pit import QaizPitProvider

    provider = QaizPitProvider(base_url=args.url)
    raw = provider.fetch_ndjson(start=args.start, end=args.end)

    records = raw.to_dict("records")
    if getattr(args, "partition", "none") == "month":
        # 月ごとのファイルに分ける。1 本のファイルに追記し続けると、毎日の差分が
        # 「巨大なファイルの書き換え」になり、退避先 (git) が重くなる。
        out_dir = Path(args.out or (DATA_DIR / "point_in_time"))
        by_month: dict[str, list[dict]] = {}
        for rec in records:
            by_month.setdefault(str(rec.get("date"))[:7], []).append(rec)
        total = 0
        for month in sorted(by_month):
            dest = out_dir / f"qaiz_journal-{month}.ndjson"
            added = _append_pit_records(dest, by_month[month])
            total += added
            print(f"  {month}: 新規追加 {added} 件 → {dest}")
        print(f"取得 {len(raw)} 件 / 新規追加 {total} 件")
    else:
        dest = Path(args.out or (DATA_DIR / "point_in_time" / "qaiz_journal.ndjson"))
        added = _append_pit_records(dest, records)
        print(f"取得 {len(raw)} 件 / 新規追加 {added} 件 → {dest}")
    print("追記のみ。既存の観測は書き換えない (PIT の履歴が壊れるため)。")
    return 0


def _append_pit_records(dest: Path, records: list[dict]) -> int:
    """既に在る (date, symbol) を除いて追記する。返り値は追記した件数。

    キーは (date, symbol)。Worker 側が 1 日 1 観測・先勝ちなので、同じキーで
    observed_at が違う行は来ないはずだが、来ても 2 行目は捨てる (先勝ちを保つ)。
    """
    dest.parent.mkdir(parents=True, exist_ok=True)
    existing: set[tuple] = set()
    if dest.exists():
        with dest.open(encoding="utf-8") as f:
            for line in f:
                try:
                    r = json.loads(line)
                    existing.add((r["date"], r["symbol"]))
                except (json.JSONDecodeError, KeyError):
                    continue
    added = 0
    with dest.open("a", encoding="utf-8") as f:
        for rec in records:
            key = (rec.get("date"), rec.get("symbol"))
            if key in existing:
                continue
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
            existing.add(key)
            added += 1
    return added


def verify_pit_archive(path: Path) -> dict:
    """PIT アーカイブを検査して要約を返す。壊れていれば ValueError。

    退避したつもりのファイルが壊れていても、Worker 側の保持期限が過ぎるまで
    誰も気付かない。気付いたときには元の観測は消えている。だから退避のたびに
    「全行が読めること・必須項目があること・(date, symbol) が重複しないこと・
    observed_at がその日付より前になっていないこと」を機械的に確かめる。
    """
    import hashlib

    from .providers.base import read_ndjson

    if not path.exists():
        raise ValueError(f"アーカイブが無い: {path}")
    try:
        df = read_ndjson(path)
    except json.JSONDecodeError as e:
        raise ValueError(f"パースできない行がある: {e}") from e
    if df.empty:
        raise ValueError("アーカイブが空")
    missing = [c for c in ("date", "symbol", "observed_at") if c not in df.columns]
    if missing:
        raise ValueError(f"必須項目が無い: {missing}")
    if df[["date", "symbol", "observed_at"]].isna().any().any():
        raise ValueError("date / symbol / observed_at に欠損のある行がある")
    dup = int(df.duplicated(subset=["date", "symbol"]).sum())
    if dup:
        raise ValueError(
            f"(date, symbol) の重複が {dup} 件。1 日 1 観測・先勝ちの規律が破れている"
        )
    # 観測時刻 (UTC) は、その JST 暦日の始まり (= 前日 15:00 UTC) より前にはならない
    observed = pd.to_datetime(df["observed_at"], utc=True, errors="coerce")
    if observed.isna().any():
        raise ValueError("observed_at が時刻として読めない行がある")
    day_start = pd.to_datetime(df["date"]).dt.tz_localize("Asia/Tokyo").dt.tz_convert("UTC")
    early = int((observed < day_start).sum())
    late = int((observed >= day_start + pd.Timedelta(days=1)).sum())
    if early or late:
        raise ValueError(
            f"observed_at が date (JST) の範囲外の行が {early + late} 件。"
            "観測時刻と日付の対応が壊れている"
        )
    return {
        "file": path.name,
        "records": int(len(df)),
        "days": int(df["date"].nunique()),
        "symbols": int(df["symbol"].nunique()),
        "oldest": str(df["date"].min()),
        "newest": str(df["date"].max()),
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
    }


def cmd_pit_verify(args: argparse.Namespace) -> int:
    """PIT アーカイブの検査。壊れていれば非 0 で終わる (自動退避の関門)。"""
    path = Path(args.path or (DATA_DIR / "point_in_time" / "qaiz_journal.ndjson"))
    try:
        summary = verify_pit_archive(path)
    except ValueError as e:
        print(f"NG: {e}", file=sys.stderr)
        return 1
    if args.manifest:
        Path(args.manifest).write_text(
            json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
    print(json.dumps(summary, ensure_ascii=False))
    return 0


def cmd_physical_baseline(args: argparse.Namespace) -> int:
    """現実世界の観測の「歴史的な正常水準」を、公開元の全履歴から作り直す。"""
    from . import physical_baseline

    raw = Path(args.raw or (DATA_DIR / "raw" / "physical"))
    try:
        res = physical_baseline.build(raw, first_year=args.first_year, last_year=args.last_year)
    except FileNotFoundError as e:
        print(f"履歴ファイルが無い: {e}", file=sys.stderr)
        return 3
    out = Path(args.out or (CONFIG_DIR / "physical_baselines.json"))
    out.write_text(json.dumps(res, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    n = len(res["series"])
    full = sum(1 for v in res["series"].values() if sum(w is not None for w in v["weeks"]) >= 50)
    print(f"{out}: {n} 系列 (うち年間を通して基準があるのは {full}) / 基準期間 {args.first_year}〜{args.last_year}")
    return 0


def cmd_correlation_report(args: argparse.Namespace) -> int:
    """市場間の相関を、時差・局面・下落時に分けて記述する (画面のリスクタブが読む)。"""
    from . import correlation_report

    raw = Path(args.raw or (DATA_DIR / "raw" / "yahoo"))
    try:
        res = correlation_report.run(raw)
    except FileNotFoundError as e:
        print(f"価格ファイルが無い: {e}", file=sys.stderr)
        return 3
    res["generated_at"] = __import__("datetime").datetime.now(__import__("datetime").UTC).isoformat()
    res["git_revision"] = git_revision()
    out = Path(args.out or (REPO_ROOT / "legacy" / "public" / "research" / "correlation.json"))
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(res, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    for p_ in res["pairs"]:
        sd, lead = p_["same_day"], p_["a_leads_1d"]
        print(f"  {p_['name']:28s} 同日 {sd['corr']} / A の前日→B {lead['corr']} / 下落時 {p_['downside']['corr']} "
              f"/ 同時に急落 {p_['tail_dependence']['p_b_down_given_a_down']}")
    print(f"→ {out}")
    return 0


def cmd_dictionary(args: argparse.Namespace) -> int:
    """DATA_DICTIONARY.md の特徴量セクションを再生成する。"""
    from .features import REGISTRY

    table = REGISTRY.build_dictionary()
    marker_start = "<!-- FEATURES:BEGIN -->"
    marker_end = "<!-- FEATURES:END -->"
    path = REPO_ROOT / "DATA_DICTIONARY.md"

    if not path.exists():
        print(f"{path} が無い", file=sys.stderr)
        return 1

    text = path.read_text(encoding="utf-8")
    if marker_start not in text or marker_end not in text:
        print(f"{path} にマーカー {marker_start} が無い", file=sys.stderr)
        return 1

    head, rest = text.split(marker_start, 1)
    _, tail = rest.split(marker_end, 1)
    new = head + marker_start + "\n\n" + table + "\n" + marker_end + tail

    if new == text:
        print("変更なし")
        return 0
    if args.check:
        print("DATA_DICTIONARY.md がコードと同期していない。"
              "`python -m qaiz_lab.cli dictionary` を実行して commit すること。",
              file=sys.stderr)
        return 1
    path.write_text(new, encoding="utf-8")
    print(f"{path} を更新した ({len(REGISTRY.names())} 特徴量)")
    return 0


def _run_r002(args: argparse.Namespace) -> int:
    """R002: セクター見通し (価格系 8 本) を実データで検証する。

    入力は `node scripts/backtest-outlook.ts` の出力 (data/raw/)。本番と同じ TypeScript の
    計算を過去の各時点で回したものなので、ここでは採点だけを行う。
    """
    from .experiments import log as experiment_log
    from .experiments import r002_outlook

    raw = DATA_DIR / "raw"
    try:
        res = r002_outlook.run(raw)
    except FileNotFoundError as e:
        print(str(e), file=sys.stderr)
        return 3

    main = res["ic"]["price8"]
    levels = {h: main[h]["evidence_level"] for h in main}
    # 主シグナルの判定のうち、最も強いもの 1 つではなく、全地平が揃って初めて上げる
    order = list(experiment_log.EVIDENCE_LEVELS)
    overall = max(levels.values(), key=order.index)
    ics = " / ".join(f"{h} IC {main[h]['mean_ic']:+.3f} (t {main[h]['t_nw']})" for h in main)
    q21 = res["quintile_price8"]["h21"]
    conclusion = (
        f"価格だけで決まる 8 本の柱の合成スコアは、その後の地域内の超過リターンを順位づけていない。{ics}。"
        f"21 営業日・上位 20% − 下位 20% のコスト控除後は年率 {q21['annual_return_net']:+.2%} "
        f"(シャープ {q21['sharpe_net']})。単純な 12-1 モメンタムとも差が無い。"
        "13 本のうち 5 本 (業績改定・バリュエーション・質/成長・ニュース・参加の幅) は過去時点の"
        "データが無く、検証していない。"
    )
    result = experiment_log.ExperimentResult(
        experiment_id="R002",
        title=res["title"],
        status="SUCCESS",
        hypothesis="セクター見通しの合成スコア (価格系 8 本) が高いセクターほど、その後 5〜126 営業日の"
                   "地域ベンチマーク対比の超過リターンが高い。",
        conclusion=conclusion,
        evidence_level=overall,
        data_is_synthetic=False,
        dataset_version=f"yahoo-chart:{res['data']['first_decision']}..{res['data']['last_decision']}",
        feature_version="outlook-pillars@src/analytics/outlook.ts",
        model_version="design-weights (最適化なし)",
        training_period="なし (ウェイトは設計値で、過去データに当てはめていない)",
        test_period=f"{res['data']['first_decision']} 〜 {res['data']['last_decision']}",
        parameters={"horizons": list(r002_outlook.HORIZONS), "step_sessions": res["data"]["step_sessions"],
                    "verified_pillars": res["verified_pillars"]},
        transaction_costs={"one_way_bps": r002_outlook.COST_BPS_ONE_WAY, "assumption": "仮定値。実測ではない"},
        metrics=res,
        failure_reason=None,
        n_tests_run=res["n_tests"],
        run_context={"git_revision": git_revision()},
    )
    path = experiment_log.save(result)

    # 画面 (予測検証ページ) が読む要約。Worker は計算せず、この静的ファイルを配るだけ
    # 公開しない (コンプライアンス: 許諾未確認のデータ由来。COMPLIANCE.md)
    public = REPO_ROOT / "legacy" / "public" / "research"
    public.mkdir(parents=True, exist_ok=True)
    summary = {
        "schema": "qaiz.validation/1",
        "experiment_id": "R002",
        "title": res["title"],
        "generated_at": result.created_at,
        "git_revision": git_revision(),
        "evidence_level": overall,
        "conclusion": conclusion,
        "hypothesis": result.hypothesis,
        **{k: res[k] for k in (
            "data", "n_tests", "verified_pillars", "unverified_pillars", "ic", "quintile_price8",
            "quintile_baseline_mom_12_1", "direction_hits", "by_trend_regime_h21",
            "by_volatility_regime_h21", "by_region_h21", "by_year_h21", "limits")},
    }
    (public / "r002.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    print(f"\n== R002: {res['title']} ==")
    print(f"  判断日      : {res['data']['decision_dates']} 回 ({res['data']['first_decision']} 〜 {res['data']['last_decision']})")
    print(f"  証拠の強さ  : {overall}")
    print(f"  試行回数    : {res['n_tests']}")
    print(f"  結論        : {conclusion}")
    print(f"  結果        : {path}")
    return 0


def _run_r003(args: argparse.Namespace) -> int:
    """R003: World Field の日次観測 (事前登録・検出力・PR #87 ルールの偽陽性率)。"""
    from .experiments import log as experiment_log
    from .experiments import r003_worldfield

    try:
        res = r003_worldfield.run(DATA_DIR / "raw", DATA_DIR / "point_in_time" / "worldfield", quick=args.quick)
    except FileNotFoundError as e:
        print(str(e), file=sys.stderr)
        return 3

    main = res["main"]
    pr87 = res["null_calibration"]["pr87_rule"]
    pre = res["null_calibration"]["preregistered_rule"]
    power = {p["ic"]: p for p in res["power"]["table"]}
    pr87_txt = " / ".join(f"{d['rows']}行 {d['pr87_candidate_rate']:.0%}" for d in pr87)
    pre_txt = " / ".join(f"{d['rows']}行 {d['preregistered_false_positive_rate']:.1%}" for d in pre)
    conclusion = (
        f"主仮説は未判定 ({main['reason']})。"
        f"PR #87 の判定ルールは、リターンと無関係な特徴量でも 'candidate' を出す (偽陽性率 {pr87_txt})。"
        f"事前登録した単変量・ボンフェローニの検定の偽陽性率は {pre_txt}。"
        f"日次 1 本の時系列で IC 0.05 を検出力 80% で見分けるには {power[0.05]['trading_days']} 取引日 "
        f"(約 {power[0.05]['years']} 年)、IC 0.10 でも {power[0.1]['trading_days']} 取引日 "
        f"(約 {power[0.1]['years']} 年) が要る。"
    )
    result = experiment_log.ExperimentResult(
        experiment_id="R003",
        title=res["title"],
        status="SUCCESS",
        hypothesis="World Field の日次観測 (5 本の比率) のいずれかが、観測直後の米国セッション (^GSPC) の"
                   "リターンと単調な関係を持つ。",
        conclusion=conclusion,
        evidence_level=main["evidence_level"],
        data_is_synthetic=False,
        dataset_version=f"yahoo-chart:^GSPC:{res['data']['first_session']}..{res['data']['last_session']}"
                        f" + worldfield-archive:{res['data']['archive_observations']}obs",
        feature_version="qaiz.worldfield/1@src/worldfield/state.ts",
        model_version="単変量 rank IC (学習なし)",
        training_period="なし (学習しない)",
        test_period=f"{main['first_session']} 〜 {main['last_session']}" if main["rows"] else "観測なし",
        parameters={"preregistration": res["preregistration"], "quick": bool(args.quick)},
        transaction_costs={"note": "リターンの方向の検定のみ。売買はしないのでコストは未適用"},
        metrics=res,
        failure_reason=None,
        n_tests_run=res["n_tests"],
        run_context={"git_revision": git_revision(), "seed": r003_worldfield.SEED},
    )
    path = experiment_log.save(result)
    print(f"\n== R003: {res['title']} ==")
    print(f"  観測        : {res['data']['archive_observations']} 日 / ラベル付き {main['rows']} 行")
    print(f"  証拠の強さ  : {main['evidence_level']}")
    print(f"  結論        : {conclusion}")
    print(f"  結果        : {path}")
    return 0


def cmd_worldfield_sync(args: argparse.Namespace) -> int:
    """World Field の日次観測を data/point_in_time/worldfield/ に取り込む (上書きしない)。"""
    from . import worldfield

    out = Path(args.out or (DATA_DIR / "point_in_time" / "worldfield"))
    res = worldfield.sync(args.url, out)
    print(f"新規 {res['written']} 日 / 既存のため不変 {res['skipped_existing']} 日 → {res['dir']}")
    print("先勝ち。既存の観測は書き換えない。消すと二度と取り直せないので commit すること。")
    return 0


def _pebble_dir(args: argparse.Namespace) -> Path:
    # data/raw は .gitignore 済み。手で取り込んだ値を誤って公開しない
    return Path(args.out) if args.out else DATA_DIR / "raw" / "pebbles"


def cmd_pebbles_status(args: argparse.Namespace) -> int:
    """石ころ層の出所ごとに、いま取得してよいかを出す。通信しない。"""
    n = 0
    for f in FEEDS:
        ok = rights.allows(rights.find(f.source), args.use)
        n += ok
        print(f"{'開' if ok else '止'}  {f.id:24} {f.source:18} {'過去も取れる' if f.backfill else '今しか取れない'}  "
              + "・".join(s.label for s in f.series))
    print(f"open={n}")
    return 0


def cmd_pebbles_collect(args: argparse.Namespace) -> int:
    rep = pebble_collect.collect(_pebble_dir(args), use=args.use)
    print(json.dumps(rep, ensure_ascii=False, indent=1))
    return 1 if rep["failed"] else 0


def cmd_pebbles_manifest(args: argparse.Namespace) -> int:
    end = date.fromisoformat(args.end) if args.end else datetime.now(UTC).date() - timedelta(days=1)
    items = pebble_collect.write_manifest(Path(args.raw), date.fromisoformat(args.start), end)
    for i in items:
        print(f"{i['file']}\t{i['url']}")
    return 0


def cmd_pebbles_import(args: argparse.Namespace) -> int:
    rep = pebble_collect.import_dir(Path(args.raw), _pebble_dir(args))
    print(json.dumps(rep, ensure_ascii=False, indent=1))
    return 1 if rep["missing"] else 0


def cmd_pebbles_brief(args: argparse.Namespace) -> int:
    panel = store.panel(_pebble_dir(args))
    print(hypotheses.brief(relate.usable(relate.add_moon(panel))))
    return 0


def cmd_pebbles_map(args: argparse.Namespace) -> int:
    """関係を検定し、仮説を判定し、3D 地図を書く。"""
    out = _pebble_dir(args)
    panel = store.panel(out)
    if panel.empty:
        print(f"{out} に観測が無い。pebbles-collect か pebbles-import を先に", file=sys.stderr)
        return 1
    rel = relate.analyse(panel, perms=args.perms, sims=args.sims)
    judged = hypotheses.judge(json.loads(Path(args.hypotheses).read_text(encoding="utf-8")), panel)
    data = map3d.payload(rel, judged, datetime.now(UTC).date().isoformat())
    (out / "relations.json").write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    (out / "map.html").write_text(map3d.render(data), encoding="utf-8")
    ok = sum(e["confirmed"] for e in rel["edges"])
    print(f"{rel['pairs']} 組 → 発見 {len(rel['edges'])} → 確認 {ok}。誤検出率 {rel['false_alarm_rate']}\n{out / 'map.html'}")
    return 0


def cmd_run(args: argparse.Namespace) -> int:
    """研究を実行する。"""
    if args.experiment.upper() == "R002":
        return _run_r002(args)
    if args.experiment.upper() == "R003":
        return _run_r003(args)
    if args.experiment.upper() != "R001":
        print(f"未実装の実験: {args.experiment} (R001 / R002 / R003)", file=sys.stderr)
        return 2

    from .experiments import r001_margin

    if args.source == "synthetic":
        from .providers.synthetic import SyntheticConfig, make_market

        print("【合成データモード】市場に関する主張は一切生成されない。配管の検証のみ。\n")
        market = make_market(SyntheticConfig(
            n_codes=args.codes, n_days=args.days, margin_effect=args.effect,
        ))
        inputs = r001_margin.R001Inputs(
            bars=market["bars"],
            margin_raw=market["margin_raw"],
            sectors=market["sectors"],
            listed=market["listed"],
            is_synthetic=True,
            provenance={"dataset_version": f"synthetic:{market['config'].seed}"},
        )
    else:
        print(
            "実データモードは、信用残データの列定義を一次情報で確認してから有効にする。\n"
            "現状 configs/research/r001_margin.json の known_blockers に記載のとおり、\n"
            "  - JPX 銘柄別信用取引週末残高のファイル仕様\n"
            "  - J-Quants Free プランでの weekly_margin_interest の可否\n"
            "が未確認。確認せずに走らせると、列の取り違えで『予測力が無い』という\n"
            "誤った結論が出る。まず `cli probe --provider jquants` を実行すること。",
            file=sys.stderr,
        )
        return 3

    out = r001_margin.run(inputs, quick=args.quick, capital_jpy=args.capital)
    res = out["result"]
    print(f"\n== {res['experiment_id']}: {res['title']} ==")
    print(f"  状態        : {res['status']}")
    print(f"  証拠の強さ  : {res['evidence_level']}")
    print(f"  試行回数    : {res['n_tests_run']}")
    print(f"  結論        : {res['conclusion']}")
    print(f"  結果        : {out['result_path']}")
    return 0


def cmd_log(args: argparse.Namespace) -> int:
    from .experiments import log as experiment_log

    entries = experiment_log.load_all()
    if not entries:
        print("実験の記録はまだ無い。")
        return 0
    print(f"記録された実験: {len(entries)} 件 / 試行回数合計: {experiment_log.count_trials()}")
    print("(この試行回数合計が、Deflated Sharpe Ratio に渡すべき n_trials の下限)\n")
    for e in entries[-args.limit:]:
        flag = "合成" if e.get("data_is_synthetic") else "実データ"
        print(f"  {e['created_at'][:10]}  {e['experiment_id']:<8} {e['status']:<12} "
              f"{e['evidence_level']:<22} [{flag}] n={e.get('n_tests_run')}")
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="qaiz_lab", description="日本株クオンツ研究ラボ")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("doctor", help="環境と設定の健全性チェック").set_defaults(fn=cmd_doctor)

    pr = sub.add_parser("probe", help="データソースの可否を実測する")
    pr.add_argument("--provider", default="jquants", choices=["jquants", "qaiz"])
    pr.add_argument("--date", default=None, help="サンプル取得に使う日付 (YYYY-MM-DD)")
    pr.add_argument("--url", default=None, help="QAIZ Worker のベースURL")
    pr.add_argument("--archive", default=None, help="ローカルの PIT アーカイブ")
    pr.add_argument("--out", default=None, help="結果 JSON の保存先")
    pr.set_defaults(fn=cmd_probe)

    ps = sub.add_parser("pit-sync", help="Worker の PIT ジャーナルを取り込む")
    ps.add_argument("--url", required=True, help="QAIZ Worker のベースURL")
    ps.add_argument("--start", default=None)
    ps.add_argument("--end", default=None)
    ps.add_argument("--out", default=None,
                    help="出力ファイル。--partition month のときは出力ディレクトリ")
    ps.add_argument("--partition", default="none", choices=["none", "month"],
                    help="month なら qaiz_journal-YYYY-MM.ndjson に分けて追記する")
    ps.set_defaults(fn=cmd_pit_sync)

    pv = sub.add_parser("pit-verify", help="PIT アーカイブを検査する (重複・欠損・時刻の整合)")
    pv.add_argument("--path", default=None)
    pv.add_argument("--manifest", default=None, help="要約 (件数・sha256) の書き出し先")
    pv.set_defaults(fn=cmd_pit_verify)

    pb = sub.add_parser("physical-baseline", help="現実世界の観測の歴史的な正常水準を作り直す")
    pb.add_argument("--raw", default=None, help="履歴の置き場 (既定: data/raw/physical)")
    pb.add_argument("--out", default=None, help="出力 (既定: configs/physical_baselines.json)")
    pb.add_argument("--first-year", type=int, default=2019)
    pb.add_argument("--last-year", type=int, default=2025)
    pb.set_defaults(fn=cmd_physical_baseline)

    cr = sub.add_parser("correlation-report", help="市場間の相関を時差・局面・下落時に分けて記述する")
    cr.add_argument("--raw", default=None, help="Yahoo の保存済み応答の置き場 (既定: data/raw/yahoo)")
    cr.add_argument("--out", default=None)
    cr.set_defaults(fn=cmd_correlation_report)

    wf = sub.add_parser("worldfield-sync", help="World Field の日次観測を取り込む (上書きしない)")
    wf.add_argument("--url", required=True, help="QAIZ Worker のベースURL")
    wf.add_argument("--out", default=None, help="既定: data/point_in_time/worldfield")
    wf.set_defaults(fn=cmd_worldfield_sync)

    def pebble(name: str, fn, text: str) -> argparse.ArgumentParser:
        q = sub.add_parser(name, help=text)
        q.add_argument("--out", default=None, help="既定: data/raw/pebbles (公開しない)")
        q.set_defaults(fn=fn)
        return q

    for name, fn, text in (("pebbles-status", cmd_pebbles_status, "石ころ層: 出所ごとの許諾 (通信しない)"),
                           ("pebbles-collect", cmd_pebbles_collect, "石ころ層: 許諾された出所を 1 巡する")):
        pebble(name, fn, text).add_argument("--use", choices=rights.USES, default="collect",
                                            help="公開リポジトリに積むなら publish")
    pm = pebble("pebbles-manifest", cmd_pebbles_manifest, "石ころ層: 手で落とす URL の一覧を書く")
    pm.add_argument("--raw", required=True)
    pm.add_argument("--start", default="2021-01-01")
    pm.add_argument("--end", default=None, help="既定: 昨日")
    pebble("pebbles-import", cmd_pebbles_import, "石ころ層: 手で落としたファイルを取り込む").add_argument("--raw", required=True)
    pebble("pebbles-brief", cmd_pebbles_brief, "石ころ層: AI に渡す仮説の依頼文")
    pp = pebble("pebbles-map", cmd_pebbles_map, "石ころ層: 関係を検定し 3D 地図を書く")
    pp.add_argument("--perms", type=int, default=400)
    pp.add_argument("--sims", type=int, default=80, help="誤検出率を測る回数 (0 で省く)")
    pp.add_argument("--hypotheses", default=str(REPO_ROOT / "research" / "pebbles" / "hypotheses.json"))

    pd_ = sub.add_parser("dictionary", help="DATA_DICTIONARY.md を再生成")
    pd_.add_argument("--check", action="store_true", help="更新せず差分の有無だけ検査 (CI用)")
    pd_.set_defaults(fn=cmd_dictionary)

    rn = sub.add_parser("run", help="研究を実行する")
    rn.add_argument("--experiment", required=True, help="実験ID (例: R001)")
    rn.add_argument("--source", default="synthetic", choices=["synthetic", "real"])
    rn.add_argument("--quick", action="store_true", help="lookback/horizon を絞って高速実行")
    rn.add_argument("--capital", type=float, default=10_000_000)
    rn.add_argument("--codes", type=int, default=60, help="合成データの銘柄数")
    rn.add_argument("--days", type=int, default=500, help="合成データの日数")
    rn.add_argument("--effect", type=float, default=0.0,
                    help="合成データに埋め込む効果の強さ (0=無効果)")
    rn.set_defaults(fn=cmd_run)

    lg = sub.add_parser("log", help="実験ログの要約")
    lg.add_argument("--limit", type=int, default=20)
    lg.set_defaults(fn=cmd_log)

    args = p.parse_args(argv)
    return int(args.fn(args))


if __name__ == "__main__":
    raise SystemExit(main())
