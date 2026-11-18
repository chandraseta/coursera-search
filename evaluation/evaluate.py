from __future__ import annotations

import argparse
import csv
import json
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from search.config import DATA_DIR, INDEX_INFO_PATH
from search.indexing.chunking import build_passages

EVAL_DIR = ROOT / "evaluation"
RESULTS_DIR = EVAL_DIR / "results"
QUERIES_PATH = EVAL_DIR / "queries.json"
MINISEARCH_RUNNER = EVAL_DIR / "minisearch_runner.mjs"
METHODS = ("minisearch", "bm25", "dense", "hybrid", "hybrid_rerank")
FIELDS = (
    "query_id", "query", "query_type", "target_course", "method", "rank",
    "passage_id", "result_course", "lecture_id", "title", "start", "end", "score", "text"
)


def load_queries(path: Path) -> list[dict]:
    queries = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(queries, list) or not queries:
        raise ValueError("queries.json must contain a nonempty list")
    ids = [q["id"] for q in queries]
    if len(set(ids)) != len(ids):
        raise ValueError("Duplicate query IDs")
    for q in queries:
        if not q.get("query") or q.get("course") not in {"text-retrieval", "text-mining"}:
            raise ValueError(f"Invalid query or course: {q}")
    return queries


def canonical_passages() -> list[dict]:
    return [{**p, "id": str(i)} for i, p in enumerate(build_passages(DATA_DIR))]


def check_index(passages: list[dict]) -> None:
    if not INDEX_INFO_PATH.exists():
        raise FileNotFoundError(
            f"Index metadata missing: {INDEX_INFO_PATH}. Run python -m search.indexing first."
        )
    info = json.loads(INDEX_INFO_PATH.read_text())
    if info.get("passages") != len(passages):
        raise ValueError(
            f"Index has {info.get('passages')} passages, current data has {len(passages)}. "
            "Rebuild: python -m search.indexing"
        )


def run_minisearch(queries: list[dict], passages: list[dict], k: int) -> dict:
    payload = {"queries": queries, "passages": passages, "k": k}
    try:
        proc = subprocess.run(
            ["node", str(MINISEARCH_RUNNER)], input=json.dumps(payload),
            text=True, capture_output=True, cwd=ROOT, check=False
        )
    except FileNotFoundError as exc:
        raise RuntimeError("Node.js not found. Node 18+ is required for legacy MiniSearch.") from exc
    if proc.returncode:
        raise RuntimeError("MiniSearch runner failed:\n" + proc.stderr[-4000:])
    return json.loads(proc.stdout)


def run_backend(queries: list[dict], methods: list[str], k: int) -> dict:
    from search.engine import SearchEngine
    engine = SearchEngine()
    answers: dict[str, dict] = defaultdict(dict)
    try:
        for i, q in enumerate(queries, 1):
            print(f"[{i}/{len(queries)}] {q['id']} ({q['course']})", flush=True)
            for method in methods:
                mode = "hybrid" if method == "hybrid_rerank" else method
                hits, _ = engine.search(
                    q["query"], limit=k, course=q["course"], mode=mode,
                    cross_encoder=(method == "hybrid_rerank"), diversity=None
                )
                answers[q["id"]][method] = hits
    finally:
        engine.client.close()
    return answers


def compact_result(result: dict, rank: int) -> dict:
    return {
        "rank": rank, "id": str(result["id"]),
        "course": result.get("course"), "lecture_id": result.get("lecture_id"),
        "title": result.get("title"), "lesson": result.get("lesson"),
        "module": result.get("module"), "start": result.get("start"),
        "end": result.get("end"), "score": float(result.get("score", 0.0)),
        "text": result.get("text", ""),
    }


def save_results(queries: list[dict], responses: dict, methods: list[str], k: int) -> None:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    full = []
    flat = []
    pools = defaultdict(dict)
    for q in queries:
        record = {
            "id": q["id"], "query": q["query"], "type": q["type"],
            "course": q["course"], "topic": q.get("topic", ""), "results": {}
        }
        for method in methods:
            hits = responses[q["id"]].get(method, [])
            formatted = [compact_result(hit, rank) for rank, hit in enumerate(hits, 1)]
            record["results"][method] = formatted
            for hit in formatted:
                flat.append({
                    "query_id": q["id"], "query": q["query"], "query_type": q["type"],
                    "target_course": q["course"], "method": method, "rank": hit["rank"],
                    "passage_id": hit["id"], "result_course": hit["course"],
                    "lecture_id": hit["lecture_id"], "title": hit["title"],
                    "start": hit["start"], "end": hit["end"],
                    "score": hit["score"], "text": hit["text"]
                })
                item = pools[q["id"]].setdefault(hit["id"], {
                    "query_id": q["id"], "query": q["query"], "query_type": q["type"],
                    "target_course": q["course"], "passage_id": hit["id"],
                    "result_course": hit["course"], "lecture_id": hit["lecture_id"],
                    "title": hit["title"], "start": hit["start"], "end": hit["end"],
                    "text": hit["text"], "found_by": [], "relevance": ""
                })
                item["found_by"].append(f"{method}@{hit['rank']}")
        full.append(record)

    (RESULTS_DIR / "raw_results.json").write_text(json.dumps(full, indent=2, ensure_ascii=False), encoding="utf-8")
    with (RESULTS_DIR / "top10_results.csv").open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(flat)
    pool_fields = (
        "query_id", "query", "query_type", "target_course", "passage_id",
        "result_course", "lecture_id", "title", "start", "end", "text", "found_by", "relevance"
    )
    with (RESULTS_DIR / "judgment_pool.csv").open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=pool_fields)
        writer.writeheader()
        for q in queries:
            for item in pools[q["id"]].values():
                writer.writerow({**item, "found_by": "; ".join(item["found_by"])})
    print(f"Saved {len(flat)} rankings and {sum(map(len, pools.values()))} unique query-passage pairs")
    print(f"  {RESULTS_DIR / 'raw_results.json'}")
    print(f"  {RESULTS_DIR / 'top10_results.csv'}")
    print(f"  {RESULTS_DIR / 'judgment_pool.csv'}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--methods", nargs="+", choices=METHODS, default=list(METHODS))
    parser.add_argument("--course", choices=("text-retrieval", "text-mining"), help="Optional filter for testing")
    parser.add_argument("--k", type=int, default=10)
    args = parser.parse_args()
    if not 1 <= args.k <= 50:
        parser.error("--k must be between 1 and 50")
    queries = load_queries(QUERIES_PATH)
    if args.course:
        queries = [q for q in queries if q["course"] == args.course]
    passages = canonical_passages()
    courses = {p["course"] for p in passages}
    if any(q["course"] not in courses for q in queries):
        raise ValueError("A query references a course not found in the data directory")
    print(f"{len(queries)} queries, {len(passages)} canonical passages from {sorted(courses)}", flush=True)
    selected = list(dict.fromkeys(args.methods))
    responses: dict[str, dict] = {q["id"]: {} for q in queries}
    if "minisearch" in selected:
        print("Running legacy extension MiniSearch...", flush=True)
        mini = run_minisearch(queries, passages, args.k)
        for q in queries:
            responses[q["id"]]["minisearch"] = mini[q["id"]]
    backend_methods = [m for m in selected if m != "minisearch"]
    if backend_methods:
        check_index(passages)
        print("Running backend search...", flush=True)
        backend = run_backend(queries, backend_methods, args.k)
        for q in queries:
            responses[q["id"]].update(backend[q["id"]])
    save_results(queries, responses, selected, args.k)


if __name__ == "__main__":
    main()
