"""Build the search index from the scraper's output.

Usage: python -m search.indexing [--data data]
"""
import argparse

from ..config import DATA_DIR, INDEX_DIR, QDRANT_URL
from .chunking import build_passages
from .index import build_index


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--data", default=DATA_DIR)
    args = parser.parse_args()

    passages = build_passages(args.data)
    print(f"{len(passages)} passages")
    build_index(passages)
    print(f"Vectors saved to {QDRANT_URL or INDEX_DIR}; corpus statistics to {INDEX_DIR}")


if __name__ == "__main__":
    main()
