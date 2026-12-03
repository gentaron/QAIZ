/**
 * 独立性の判定 (情報量を水増ししない)。
 *
 * 2 つの観測は次のどれかに当たれば「同じ根拠」として 1 つに畳む:
 *   - 同じ原典を指す (正準化した URL 鍵が 1 つでも一致。arXiv のバージョン違い・abs/pdf 違いも同一)
 *   - 片方の情報源が、もう片方の情報源から派生している (lineage)
 * QAIZ 経由の Orbital Eternity と、Orbital Eternity 直接の観測を 2 件と数えない。
 */

export function clusterObservations(observations, sourcesById) {
  const parent = observations.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (a, b) => { const x = find(a), y = find(b); if (x !== y) parent[Math.max(x, y)] = Math.min(x, y); };

  const byKey = new Map();
  observations.forEach((o, i) => {
    for (const k of o.url_keys || []) {
      if (byKey.has(k)) union(i, byKey.get(k)); else byKey.set(k, i);
    }
  });
  // 派生関係: A の lineage に B が入っていて、同じ原典を共有していれば上で畳まれる。
  // 原典が取れない派生 (要約だけ等) は、同一 source_record_id を共有するときに畳む。
  const byRecord = new Map();
  observations.forEach((o, i) => {
    const ancestors = sourcesById.get(o.source_id)?.lineage ?? [];
    for (const a of ancestors) {
      const k = `${a}|${o.source_record_id}`;
      if (byRecord.has(k)) union(i, byRecord.get(k));
    }
    byRecord.set(`${o.source_id}|${o.source_record_id}`, i);
  });
  return observations.map((_, i) => find(i));
}

export function derivedFrom(a, b, sourcesById) {
  return (sourcesById.get(a)?.lineage ?? []).includes(b) || (sourcesById.get(b)?.lineage ?? []).includes(a);
}
