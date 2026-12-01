"""Rerun Q04 with the default and alternate retriever settings."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))

import numpy as np
from fastembed import SparseTextEmbedding
from qdrant_client import QdrantClient, models

from evaluation.evaluate import canonical_passages, check_index, load_queries, run_minisearch
from search.config import COLLECTION, DENSE_VECTOR, INDEX_INFO_PATH, SPARSE_MODEL, SPARSE_VECTOR
from search.encoders import embed_query, embed_sparse_query, embed_texts, passage_text
from search.engine import RERANK_POOL, RETRIEVAL_DEPTH
from search.rerank import cross_encoder_rerank, drop_overlaps, rrf
from search.retrieval import keyword_search, make_filter, open_index, semantic_search


def run_alternate_bm25(passages, query, restriction, k1, b):
    """Build alternate sparse weights in memory. Qdrant computes corpus-wide IDF."""
    metadata = json.loads(INDEX_INFO_PATH.read_text(encoding="utf-8"))
    bm25 = SparseTextEmbedding(SPARSE_MODEL, k=k1, b=b, avg_len=metadata["bm25_avg_len"])
    weights = bm25.embed([passage_text(p) for p in passages])
    points = [
        models.PointStruct(
            id=i,
            payload={"course": passage["course"]},
            vector={SPARSE_VECTOR: models.SparseVector(**vector.as_object())},
        )
        for i, (passage, vector) in enumerate(zip(passages, weights, strict=True))
    ]
    client = QdrantClient(":memory:")
    try:
        client.create_collection(
            "alternate_bm25",
            vectors_config={},
            sparse_vectors_config={SPARSE_VECTOR: models.SparseVectorParams(modifier=models.Modifier.IDF)},
        )
        client.upsert("alternate_bm25", points)
        hits = client.query_points(
            "alternate_bm25", query=embed_sparse_query(query), using=SPARSE_VECTOR,
            query_filter=restriction, limit=RETRIEVAL_DEPTH, with_payload=False,
        ).points
        return [{**passages[int(p.id)], "id": p.id, "score": p.score} for p in hits]
    finally:
        client.close()


def normalize(vectors):
    lengths = np.linalg.norm(vectors, axis=-1, keepdims=True)
    return vectors / np.maximum(lengths, 1e-12)


def run_alternate_dense(client, passages, query, restriction, title_weight):
    """Blend the original passage cosine with cosine to the lecture title alone."""
    indexed_vectors = {}
    offset = None
    while True:
        points, offset = client.scroll(
            COLLECTION, scroll_filter=restriction, limit=256, offset=offset,
            with_vectors=[DENSE_VECTOR], with_payload=False,
        )
        for point in points:
            indexed_vectors[int(point.id)] = point.vector[DENSE_VECTOR]
        if offset is None:
            break

    ids = sorted(indexed_vectors)
    if not ids:
        raise ValueError("Q04's course has no indexed passages")
    titles = list(dict.fromkeys(passages[i]["title"] for i in ids))
    title_vectors = dict(zip(titles, embed_texts(titles), strict=True))
    title_matrix = np.asarray([title_vectors[passages[i]["title"]] for i in ids])
    passage_matrix = np.asarray([indexed_vectors[i] for i in ids])
    q = normalize(np.asarray(embed_query(query)))
    scores = ((1 - title_weight) * (normalize(passage_matrix) @ q)
              + title_weight * (normalize(title_matrix) @ q))
    order = np.argsort(-scores, kind="stable")[:RETRIEVAL_DEPTH]
    return [{**passages[ids[j]], "id": ids[j], "score": float(scores[j])} for j in order]


def results(query, mini, bm25, dense):
    fused = rrf([bm25, dense])
    reranked = cross_encoder_rerank(query, fused[:RERANK_POOL])
    rankings = {"minisearch": mini}
    for method, hits in (("bm25", bm25), ("dense", dense), ("hybrid", fused), ("hybrid_rerank", reranked)):
        rankings[method] = [{"id": str(p["id"])} for p in drop_overlaps(hits)[:10]]
    return rankings


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", required=True, type=Path)
    args = parser.parse_args()

    q = next(q for q in load_queries(ROOT / "evaluation" / "queries.json") if q["id"] == "Q04")
    settings = json.loads((HERE / "q04_default_vs_tuned" / "settings.json").read_text(encoding="utf-8"))
    tuned = settings["tuned"]
    passages = canonical_passages()
    check_index(passages)
    mini = [{"id": str(p["id"])} for p in run_minisearch([q], passages, 10)[q["id"]]]
    query = q["query"]
    restriction = make_filter(q["course"])

    client = open_index()
    try:
        default_bm25 = keyword_search(client, query, RETRIEVAL_DEPTH, restriction)
        default_dense = semantic_search(client, query, RETRIEVAL_DEPTH, restriction)
        tuned_bm25 = run_alternate_bm25(passages, query, restriction, tuned["k1"], tuned["b"])
        tuned_dense = run_alternate_dense(client, passages, query, restriction, tuned["dense_title_weight"])
        runs = {
            "default": results(query, mini, default_bm25, default_dense),
            "tuned": results(query, mini, tuned_bm25, tuned_dense),
        }
    finally:
        client.close()

    for name, ranked in runs.items():
        path = args.output_dir / name / "raw_results.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        record = {**q, "results": ranked}
        path.write_text(json.dumps([record], ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"Saved {path}")


if __name__ == "__main__":
    main()
