import argparse
import csv
import json
import math
from collections import defaultdict
from pathlib import Path

METHOD_ORDER = ("minisearch", "bm25", "dense", "hybrid", "hybrid_rerank")
METRIC_NAMES = ("Precision@5", "Success@5", "MRR@10", "MAP@10_pooled", "nDCG@10_pooled")


def load_judgments(path):
    qrels = defaultdict(dict)
    query_texts = {}
    with open(path, newline="", encoding="utf-8-sig") as f:
        required = {"query_id", "query", "passage_id", "text", "found_by", "relevance"}
        reader = csv.DictReader(f)
        if not required.issubset(reader.fieldnames or []):
            raise ValueError(f"Missing judgment CSV columns: {sorted(required - set(reader.fieldnames or []))}")
        for row in reader:
            qid, pid = row["query_id"].strip(), str(row["passage_id"]).strip()
            grade = row["relevance"].strip()
            if not qid or not pid or not row["text"].strip() or grade not in ("0", "1", "2"):
                raise ValueError(f"Invalid or empty judgment for {qid}/{pid}")
            if pid in qrels[qid]:
                raise ValueError(f"Duplicate judgment for {qid}/{pid}")
            query = row["query"].strip()
            if qid in query_texts and query_texts[qid] != query:
                raise ValueError(f"Conflicting query text for {qid}")
            query_texts[qid] = query
            qrels[qid][pid] = int(grade)
    return qrels, query_texts


def dcg(grades):
    return sum((2 ** grade - 1) / math.log2(rank + 1)
               for rank, grade in enumerate(grades, start=1))


def score_query(ids, judgments):
    grades = [judgments[pid] for pid in ids[:10]]
    hits = [int(g == 2) for g in grades]
    top5_relevant = sum(hits[:5])
    first = next((rank for rank, hit in enumerate(hits, start=1) if hit), None)

    relevant_total = sum(g == 2 for g in judgments.values())
    hit_count = 0
    precision_sum = 0.0
    for rank, hit in enumerate(hits, start=1):
        if hit:
            hit_count += 1
            precision_sum += hit_count / rank

    ideal = sorted(judgments.values(), reverse=True)[:10]
    ideal_dcg = dcg(ideal)
    return {
        "First Relevant Rank": first or "",
        "Relevant@5": top5_relevant,
        "Returned@10": len(ids),
        "Precision@5": top5_relevant / 5,
        "Success@5": int(top5_relevant > 0),
        "MRR@10": 1 / first if first else 0.0,
        "MAP@10_pooled": precision_sum / relevant_total if relevant_total else 0.0,
        "nDCG@10_pooled": dcg(grades) / ideal_dcg if ideal_dcg else 0.0,
    }


def write_csv(path, rows):
    if not rows:
        raise ValueError(f"No rows to write: {path}")
    with open(path, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def aggregate(rows, keys):
    groups = defaultdict(list)
    for row in rows:
        groups[tuple(row[key] for key in keys)].append(row)
    output = []
    for key, group in sorted(groups.items()):
        summary = dict(zip(keys, key))
        summary["Queries"] = len(group)
        for metric in METRIC_NAMES:
            summary[metric] = round(sum(float(r[metric]) for r in group) / len(group), 4)
        output.append(summary)
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results", default="evaluation/results/raw_results.json")
    parser.add_argument("--judgments", default="evaluation/relevance_judgments.csv")
    parser.add_argument("--output-dir", default="evaluation/results/metrics")
    args = parser.parse_args()

    queries = json.loads(Path(args.results).read_text(encoding="utf-8"))
    qrels, query_texts = load_judgments(args.judgments)
    if not isinstance(queries, list) or not queries:
        raise ValueError("raw_results.json must contain a nonempty list of queries")
    qids = [q["id"] for q in queries]
    if len(qids) != len(set(qids)):
        raise ValueError("Duplicate query IDs in raw results")
    if set(qids) != set(qrels):
        raise ValueError(f"Query ID mismatch: results={set(qids)-set(qrels)} labels={set(qrels)-set(qids)}")

    per_query = []
    for q in queries:
        qid = q["id"]
        if q["query"].strip() != query_texts[qid]:
            raise ValueError(f"Query text mismatch for {qid}")
        found = set(q.get("results", {}))
        if found != set(METHOD_ORDER):
            raise ValueError(f"Method mismatch for {qid}: missing={set(METHOD_ORDER)-found}, extra={found-set(METHOD_ORDER)}")
        for method in METHOD_ORDER:
            entries = q["results"][method][:10]
            ids = [str(x["id"]) for x in entries]
            if len(ids) != len(set(ids)):
                raise ValueError(f"Duplicate results for {qid} / {method}")
            missing = [pid for pid in ids if pid not in qrels[qid]]
            if missing:
                raise ValueError(f"Unjudged results for {qid} / {method}: {missing}")
            per_query.append({
                "Query ID": qid,
                "Query": q["query"],
                "Course": q.get("course", ""),
                "Query Type": q.get("type", ""),
                "Method": method,
                **score_query(ids, qrels[qid]),
            })

    summary = aggregate(per_query, ["Method"])
    summary.sort(key=lambda row: METHOD_ORDER.index(row["Method"]))
    per_course = aggregate(per_query, ["Course", "Method"])
    by_type = aggregate(per_query, ["Query Type", "Method"])

    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    write_csv(output_dir / "per_query_metrics.csv", per_query)
    write_csv(output_dir / "summary_metrics.csv", summary)
    write_csv(output_dir / "by_course_metrics.csv", per_course)
    write_csv(output_dir / "by_query_type_metrics.csv", by_type)

    print(f"Evaluated {len(queries)} queries, {len(METHOD_ORDER)} methods, "
          f"{sum(map(len, qrels.values()))} judged query-passage pairs")
    for row in summary:
        print(f"{row['Method']:16s} P@5={row['Precision@5']:.3f} "
              f"Success@5={row['Success@5']:.3f} MRR@10={row['MRR@10']:.3f} "
              f"MAP@10={row['MAP@10_pooled']:.3f} nDCG@10={row['nDCG@10_pooled']:.3f}")
    print(f"Outputs: {output_dir}")


if __name__ == "__main__":
    main()
