"""Regression tests for the private, local WXR index."""
import json
import subprocess
import sys
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "gv_knowledge.py"
WXR = """<rss xmlns:wp="http://wordpress.org/export/1.2/"
 xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
 <wp:wxr_version>1.2</wp:wxr_version>{posts}</channel></rss>"""
POST = """<item><title>{title}</title><link>https://note.com/gensnotes/n/{id}</link>
 <wp:post_type>post</wp:post_type><wp:status>{status}</wp:status><wp:post_id>123</wp:post_id>
 <wp:post_date_gmt>2026-11-11 01:02:03</wp:post_date_gmt>
 <wp:post_modified_gmt>2026-11-11 01:02:03</wp:post_modified_gmt>
 <content:encoded><![CDATA[<p>量子力学の本文</p><script>非表示</script>]]></content:encoded></item>"""


def run(db, *args, **kwargs):
    return subprocess.run([sys.executable, str(SCRIPT), "--db", str(db), *args],
                          encoding="utf-8", capture_output=True, **kwargs)


def test_import_search_and_failed_rebuild(tmp_path):
    xml = tmp_path / "export.xml"
    db = tmp_path / "knowledge.sqlite"
    xml.write_text(WXR.format(posts=POST.format(title="公開記事", id="n123", status="publish")
                              + POST.format(title="下書き", id="n456", status="draft")), encoding="utf-8")
    imported = run(db, "import", str(xml), check=True)
    assert json.loads(imported.stdout) == {"articles": 1, "source_files": 1, "excluded": 1}

    xml.write_text("<invalid/>", encoding="utf-8")
    assert run(db, "import", str(xml)).returncode == 1

    calls = [
        ("gv_search", {"query": "量子力学"}),
        ("gv_search", {"query": "量子"}),
        ("gv_fetch", {"id": "n123", "max_chars": 4}),
        ("gv_fetch", {"id": "n123", "offset": 4}),
        ("gv_fetch", {"id": "n456"}),
    ]
    wire = "".join(json.dumps({"jsonrpc": "2.0", "id": i, "method": "tools/call",
                               "params": {"name": name, "arguments": args}}) + "\n"
                   for i, (name, args) in enumerate(calls))
    served = run(db, "serve", input=wire, check=True)
    results = [json.loads(line)["result"] for line in served.stdout.splitlines()]
    assert results[-1]["isError"]
    hits, short_query, start, rest = (
        json.loads(item["content"][0]["text"].splitlines()[1]) for item in results[:4]
    )
    assert hits == short_query
    assert [(item["id"], item["published_at"]) for item in hits["results"]] == [("n123", "2026-11-11T01:02:03Z")]
    assert start["text"] + rest["text"] == "量子力学の本文"
    assert start["next_offset"] == rest["offset"] == 4
    assert rest["next_offset"] is None
