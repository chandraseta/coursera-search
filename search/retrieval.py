"""First-stage retrieval. Each function returns one ranked candidate list from a single signal.

A candidate is the passage payload plus "id", "score" and its dense "vector" (used by MMR).
"""
import numpy as np
from qdrant_client import QdrantClient, models

from .config import COLLECTION, DENSE_VECTOR, QDRANT_PATH, QDRANT_URL, SPARSE_VECTOR
from .encoders import embed_query, embed_sparse_query


def open_index():
    if QDRANT_URL:
        return QdrantClient(url=QDRANT_URL)
    # Local mode locks the folder, so one process holds one client.
    return QdrantClient(path=str(QDRANT_PATH))


def make_filter(course=None, item_ids=None):
    """Restrict search to one course slug and/or a set of lecture item ids; None searches everything."""
    conditions = []
    if course:
        conditions.append(models.FieldCondition(key="course", match=models.MatchValue(value=course)))
    if item_ids is not None:
        conditions.append(models.FieldCondition(key="item_id", match=models.MatchAny(any=list(item_ids))))
    return models.Filter(must=conditions) if conditions else None


def keyword_search(client, query, limit, query_filter=None):
    """BM25: the sparse document vectors hold BM25's tf part and Qdrant applies IDF, so scores are BM25 scores."""
    return _query(client, embed_sparse_query(query), SPARSE_VECTOR, limit, query_filter)


def semantic_search(client, query, limit, query_filter=None):
    """Cosine similarity between bge-small embeddings of the query and the passage."""
    return _query(client, embed_query(query).tolist(), DENSE_VECTOR, limit, query_filter)


def _query(client, vector, using, limit, query_filter):
    points = client.query_points(
        COLLECTION, query=vector, using=using, query_filter=query_filter, limit=limit, with_vectors=[DENSE_VECTOR]
    ).points
    return [{**p.payload, "id": p.id, "score": p.score, "vector": np.array(p.vector[DENSE_VECTOR])} for p in points]
