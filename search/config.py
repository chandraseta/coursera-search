"""Paths and model choices shared by indexing and search; both sides must agree on them."""
import os
from pathlib import Path

PACKAGE_DIR = Path(__file__).resolve().parent
DATA_DIR = PACKAGE_DIR.parent / "data"
INDEX_DIR = PACKAGE_DIR / ".index"
# Set QDRANT_URL (e.g. http://localhost:6333) to use a Qdrant server and its dashboard;
# otherwise Qdrant runs in-process on the files under QDRANT_PATH.
QDRANT_URL = os.environ.get("QDRANT_URL")
QDRANT_PATH = INDEX_DIR / "qdrant"
# Corpus statistics for related keywords and a record of how the index was built.
VOCAB_PATH = INDEX_DIR / "vocab.json"
INDEX_INFO_PATH = INDEX_DIR / "index_info.json"

COLLECTION = "passages"
DENSE_VECTOR = "dense"
SPARSE_VECTOR = "bm25"

DENSE_MODEL = "BAAI/bge-small-en-v1.5"
SPARSE_MODEL = "Qdrant/bm25"
RERANK_MODEL = "Xenova/ms-marco-MiniLM-L-6-v2"
