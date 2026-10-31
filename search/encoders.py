"""The embedding and reranking models, each loaded once on first use."""
from functools import lru_cache

import numpy as np
from fastembed import SparseTextEmbedding, TextEmbedding
from fastembed.rerank.cross_encoder import TextCrossEncoder
from qdrant_client import models

from .config import DENSE_MODEL, RERANK_MODEL, SPARSE_MODEL


def passage_text(passage):
    """What the models see for a passage: the lecture title carries its topic even when the speaker never names it."""
    return passage["title"] + ". " + passage["text"]


@lru_cache(maxsize=1)
def dense_model():
    return TextEmbedding(DENSE_MODEL)


@lru_cache(maxsize=1)
def sparse_model():
    # BM25's avg_len only affects document vectors, so the query side can keep the default.
    return SparseTextEmbedding(SPARSE_MODEL)


@lru_cache(maxsize=1)
def cross_encoder():
    return TextCrossEncoder(RERANK_MODEL)


def embed_texts(texts):
    """Dense vectors for documents or keywords, as one (n, dim) array. bge vectors are unit length."""
    return np.array(list(dense_model().embed(list(texts))))


@lru_cache(maxsize=256)
def embed_query(query):
    return next(dense_model().query_embed(query))


def embed_sparse_query(query):
    return models.SparseVector(**next(sparse_model().query_embed(query)).as_object())
