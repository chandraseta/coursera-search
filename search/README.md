# Search engine

Hybrid search over the scraped lecture transcripts in `../data/`, using a local Qdrant index (no server or Docker).

```
            ┌─ keyword_search (BM25) ──┐
query ──────┤                          ├─ rrf → cross_encoder_rerank → drop_overlaps → mmr → results
            └─ semantic_search (dense) ┘                                                     └─ related_keywords
```

## Layout

| Path | Role |
|---|---|
| `config.py` | Paths, collection and model names shared by indexing and search |
| `encoders.py` | Loads each model once; embeds queries, passages and keywords |
| `indexing/prepare.py` | Loads `lectures.jsonl` and `cues.jsonl` |
| `indexing/chunking.py` | Cues → ~120-word passages with a 2-cue overlap, each keeping its start time |
| `indexing/index.py` | Writes dense + BM25 vectors to `search/.index/`, plus corpus statistics |
| `retrieval.py` | `keyword_search` (BM25) and `semantic_search` (dense): one ranked list each |
| `rerank.py` | `rrf`, `cross_encoder_rerank`, `mmr`, `drop_overlaps` |
| `keywords.py` | `related_keywords`: tf·idf candidates from the top results, ordered by similarity to the query |
| `engine.py` | `SearchEngine.search()`: runs the stages above in order |

## How BM25 works here

Qdrant has no built-in keyword ranking; its full-text payload index only filters. BM25 is split across two places:
fastembed's `Qdrant/bm25` model stores each passage's term-frequency part, with `k1=1.2`, `b=0.75` and document-length
normalization, as a sparse vector. Qdrant then multiplies in IDF at query time (`Modifier.IDF`). The indexer measures
the real average passage length (`bm25_avg_len` in `.index/index_info.json`), because fastembed's default of 256 tokens
is far longer than our passages.

## Setup

```bash
python3 -m venv .venv
.venv/bin/pip install "qdrant-client[fastembed]"
.venv/bin/python -m search.indexing      # ~3 min on CPU; models download on first run
```

### Optional: Qdrant server with dashboard

Local mode has no UI. To browse the collection, run the native Qdrant server (no Docker) and point the code at it.
One-time download into `tools/qdrant/` (git-ignored; use `aarch64` instead of `x86_64` on Apple silicon):

```bash
mkdir -p tools/qdrant && cd tools/qdrant
curl -L https://github.com/qdrant/qdrant/releases/download/v1.19.2/qdrant-x86_64-apple-darwin.tar.gz | tar xz
curl -LO https://github.com/qdrant/qdrant-web-ui/releases/download/v0.2.19/dist-qdrant.zip
unzip -q dist-qdrant.zip && mv dist static && rm dist-qdrant.zip   # the server serves ./static as the dashboard
```

Each session:

```bash
(cd tools/qdrant && ./qdrant)              # data persists in tools/qdrant/storage/
export QDRANT_URL=http://localhost:6333    # in the terminal you search from
.venv/bin/python -m search.indexing        # only when the data or chunking changed
```

Then open http://localhost:6333/dashboard. Searches use the server whenever `QDRANT_URL` is set; without it they use
the local files, so re-run the indexer without `QDRANT_URL` before switching back.

## Usage

```bash
.venv/bin/python -m search "query likelihood smoothing"
.venv/bin/python -m search "topic model" --course text-mining -k 10 --mmr 0.3
.venv/bin/python -m search "BM25" --mode bm25 --no-rerank     # baselines for evaluation
```

Demo page (`server.py` + `web/index.html`, standard library only):

```bash
.venv/bin/python -m search.server        # http://localhost:8000
```

It exposes `GET /api/search?q=...&mode=hybrid|bm25|dense&rerank=1|0&mmr=0.3&course=...&k=10`,
which returns `{results, keywords, took_ms}` and is the same call the Chrome extension could make.
