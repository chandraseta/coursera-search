"""The search pipeline: retrieval → fusion → reranking → diversification → related keywords.

Each stage lives in its own module; this file only decides which ones run and in what order.
"""
from .keywords import load_vocab, related_keywords
from .rerank import cross_encoder_rerank, drop_overlaps, mmr, rrf
from .retrieval import keyword_search, make_filter, open_index, semantic_search

# Candidates each retriever contributes, and the share of the fused list sent to the cross-encoder.
RETRIEVAL_DEPTH = 50
RERANK_POOL = 30
# Top results that feed the related-keyword suggestions.
FEEDBACK_DOCS = 5


class SearchEngine:
    def __init__(self):
        self.client = open_index()
        self.vocab = load_vocab()

    def search(self, query, limit=10, course=None, mode="hybrid", cross_encoder=True, diversity=None, item_ids=None):
        """mode: "hybrid" (BM25 + dense fused by RRF), "bm25" or "dense".
        diversity: None skips MMR; 0..1 trades relevance for variety.
        item_ids: only search these lectures (e.g. the chapter open in the extension).
        Returns (results, related_keywords).
        """
        query_filter = make_filter(course, item_ids)
        rankings = []
        if mode in ("hybrid", "bm25"):
            rankings.append(keyword_search(self.client, query, RETRIEVAL_DEPTH, query_filter))
        if mode in ("hybrid", "dense"):
            rankings.append(semantic_search(self.client, query, RETRIEVAL_DEPTH, query_filter))
        candidates = rrf(rankings) if len(rankings) > 1 else rankings[0]

        if cross_encoder:
            candidates = cross_encoder_rerank(query, candidates[:RERANK_POOL])
        candidates = drop_overlaps(candidates)
        if diversity is not None:
            candidates = mmr(candidates, limit, diversity)

        results = [{k: v for k, v in c.items() if k != "vector"} for c in candidates[:limit]]
        return results, related_keywords(query, results[:FEEDBACK_DOCS], self.vocab)
