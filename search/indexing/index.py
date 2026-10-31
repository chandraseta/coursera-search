"""Embed passages into a local Qdrant collection: one dense vector and one BM25 sparse vector per passage."""
import json
import shutil
import statistics

from fastembed import SparseTextEmbedding
from fastembed.common.utils import remove_non_alphanumeric
from qdrant_client import models

from ..config import (COLLECTION, DENSE_MODEL, DENSE_VECTOR, INDEX_DIR, INDEX_INFO_PATH, SPARSE_MODEL,
                      SPARSE_VECTOR, VOCAB_PATH)
from ..encoders import dense_model, embed_texts, passage_text
from ..keywords import document_frequencies
from ..retrieval import open_index

BATCH_SIZE = 64


def bm25_average_length(texts):
    """Mean passage length in BM25 tokens (stop words removed, stemmed).

    fastembed assumes 256; our ~120-word passages are far shorter, which would weaken length normalization.
    """
    bm25 = SparseTextEmbedding(SPARSE_MODEL).model
    # _stem is private, but it is exactly the tokenization BM25 counts |d| with.
    return statistics.mean(len(bm25._stem(bm25.tokenizer.tokenize(remove_non_alphanumeric(t)))) for t in texts)


def build_index(passages):
    # Rebuild from scratch so chunking changes never mix with old points.
    shutil.rmtree(INDEX_DIR, ignore_errors=True)
    INDEX_DIR.mkdir(parents=True)
    client = open_index()
    if client.collection_exists(COLLECTION):
        client.delete_collection(COLLECTION)
    client.create_collection(
        COLLECTION,
        vectors_config={DENSE_VECTOR: models.VectorParams(size=dense_model().embedding_size, distance=models.Distance.COSINE)},
        # The sparse vectors hold BM25's term-frequency part; Qdrant multiplies in IDF at query time.
        sparse_vectors_config={SPARSE_VECTOR: models.SparseVectorParams(modifier=models.Modifier.IDF)},
    )

    texts = [passage_text(p) for p in passages]
    avg_len = bm25_average_length(texts)
    bm25 = SparseTextEmbedding(SPARSE_MODEL, avg_len=avg_len)
    print(f"BM25 average passage length: {avg_len:.1f} tokens")

    for offset in range(0, len(passages), BATCH_SIZE):
        batch, batch_texts = passages[offset:offset + BATCH_SIZE], texts[offset:offset + BATCH_SIZE]
        points = []
        for i, (passage, dense, sparse) in enumerate(zip(batch, embed_texts(batch_texts), bm25.embed(batch_texts))):
            points.append(models.PointStruct(
                id=offset + i,
                vector={DENSE_VECTOR: dense.tolist(), SPARSE_VECTOR: models.SparseVector(**sparse.as_object())},
                payload=passage,
            ))
        client.upsert(COLLECTION, points)
        print(f"  indexed {offset + len(batch)}/{len(passages)}")
    client.close()

    with open(VOCAB_PATH, "w") as f:
        json.dump(document_frequencies(passages), f)
    with open(INDEX_INFO_PATH, "w") as f:
        json.dump({"passages": len(passages), "dense_model": DENSE_MODEL, "sparse_model": SPARSE_MODEL,
                   "bm25_avg_len": avg_len}, f, indent=2)
