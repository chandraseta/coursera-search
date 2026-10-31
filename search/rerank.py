"""Fusion and reranking stages. Each takes candidate lists from retrieval.py and returns a new ranked list."""
import numpy as np

from .encoders import cross_encoder, passage_text

# Standard RRF constant (Cormack et al., 2009): damps the weight of the very top ranks.
RRF_K = 60


def rrf(rankings, k=RRF_K):
    """Reciprocal rank fusion: score(d) = sum over rankings of 1 / (k + rank of d).

    Uses ranks only, so BM25 and cosine scores need no normalization to be combined.
    """
    fused = {}
    for ranking in rankings:
        for rank, candidate in enumerate(ranking, 1):
            entry = fused.setdefault(candidate["id"], {**candidate, "score": 0.0})
            entry["score"] += 1 / (k + rank)
    return sorted(fused.values(), key=lambda c: c["score"], reverse=True)


def cross_encoder_rerank(query, candidates):
    """Score each (query, passage) pair jointly with a cross-encoder; slower but more precise than either retriever."""
    if not candidates:
        return []
    scores = cross_encoder().rerank(query, [passage_text(c) for c in candidates])
    reranked = [{**c, "score": float(s)} for c, s in zip(candidates, scores)]
    return sorted(reranked, key=lambda c: c["score"], reverse=True)


def mmr(candidates, limit, diversity=0.3):
    """Maximal marginal relevance: repeatedly pick argmax (1 - diversity) * rel(d) - diversity * max sim(d, picked).

    rel is the candidates' current score min-max scaled to [0, 1], so MMR can follow any earlier stage;
    sim is cosine similarity of the dense vectors. diversity=0 keeps the input order.
    """
    if not candidates:
        return []
    scores = np.array([c["score"] for c in candidates])
    relevance = (scores - scores.min()) / (scores.max() - scores.min() or 1)
    vectors = np.stack([c["vector"] for c in candidates])
    similarity = vectors @ vectors.T

    picked, remaining = [], list(range(len(candidates)))
    while remaining and len(picked) < limit:
        redundancy = similarity[np.ix_(remaining, picked)].max(axis=1) if picked else np.zeros(len(remaining))
        values = (1 - diversity) * relevance[remaining] - diversity * redundancy
        picked.append(remaining.pop(int(np.argmax(values))))
    return [candidates[i] for i in picked]


def drop_overlaps(candidates):
    """Overlapping passages of one lecture often both match; keep the better-ranked one."""
    kept = []
    for c in candidates:
        if any(k["lecture_id"] == c["lecture_id"] and k["start"] < c["end"] and c["start"] < k["end"] for k in kept):
            continue
        kept.append(c)
    return kept
