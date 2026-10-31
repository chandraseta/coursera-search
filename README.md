# Coursera Search

Search Coursera lecture transcripts by meaning, not just by keyword, right from a Chrome side panel.

The repo has three parts:

| Path | Role |
|---|---|
| `data/` | Scraped transcripts for *Text Retrieval* and *Text Mining and Analytics* |
| `search/` | Python search server: BM25 + embedding search in a local Qdrant index, cross-encoder reranking, related keywords ([details](search/README.md)) |
| `web_app/` | Course Compass, the Chrome extension that calls the server ([details](web_app/README.md)) |

The extension also works without the server, using its built-in keyword search (MiniSearch). The server adds
embedding search, reranking and related keywords.

## Requirements

- Python 3.10+
- Google Chrome 116+
- A Coursera account enrolled in the course you want to search

## Run it locally

### 1. Install

From the repo folder:

```bash
python3 -m venv .venv
source .venv/bin/activate           # Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

### 2. Build the index and run the server

Build the search index once (about 3 minutes on CPU; the embedding models download on the first run):

```bash
python -m search.indexing
```

Then start the server and leave the terminal open:

```bash
python -m search.server
```

Wait for `Search demo on http://localhost:8000`. You can try a search at http://localhost:8000.

### 3. Add the Chrome extension

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and select the `web_app/` folder.
3. Pin **Course Compass** from the Extensions menu.
4. Sign in to Coursera and open any page of
   [Text Retrieval](https://www.coursera.org/learn/text-retrieval) or
   [Text Mining and Analytics](https://www.coursera.org/learn/text-mining).
5. Click the Course Compass icon to open the side panel and search.

The label next to the result count shows which engine answered:

| Label | Meaning |
|---|---|
| Hybrid search · Reranked | The server answered |
| MiniSearch · Search server offline | The server isn't running; start it and search again |
| MiniSearch · Course not in search server | This course isn't indexed; only the two courses above are |

## How search works

### Hybrid search (server)

Used whenever the server is running and has indexed the course. Transcripts are split into ~120-word passages
(neighboring passages share 2 caption lines), each keeping its start time, so results link to the exact moment in the lecture.

```
        ┌─ BM25 ──┐
query ──┤         ├─ RRF → rerank → results
        └─ Dense ─┘
```

**Retrieve.** Two retrievers each return their top 50 passages from Qdrant:

- **BM25 (keyword):** fastembed's `Qdrant/bm25` stores each passage's term-frequency part (`k1=1.2`, `b=0.75`) as a
  sparse vector; Qdrant multiplies in IDF at query time. Finds exact terms like "Dirichlet prior".
- **Dense (semantic):** cosine similarity between `BAAI/bge-small-en-v1.5` embeddings of the query and the passage.
  Finds passages that mean the same thing in different words, e.g. "zero probability for unseen words" → smoothing.

**Fuse with RRF.** Reciprocal rank fusion merges the two lists: `score(d) = Σ 1 / (60 + rank of d)`. It uses ranks
only, so BM25 and cosine scores need no normalization, and passages ranked high by both rise to the top.

**Rerank.** The top 30 fused passages go to a cross-encoder (`ms-marco-MiniLM-L-6-v2`), which reads the query and
each passage together. Its score sets the final order: slower than the retrievers, but more precise. RRF decides
*which* passages the cross-encoder sees; the cross-encoder decides their order.

Baselines for comparison: `--mode bm25`, `--mode dense` and `--no-rerank` (or `mode=`/`rerank=0` in the API).

**Clean up.** By default, only overlaps are dropped: overlapping passages from the same lecture are
collapsed to the better one. MMR (maximal marginal relevance) can also trade some relevance for variety, but it is
off by default (`--mmr 0.3` or `&mmr=0.3` turns it on).

**Related keywords.** Pseudo-relevance feedback over the top 5 results: terms frequent there but rare in the corpus
(tf·idf, single words and two-word phrases, query words removed), ordered by embedding similarity to the query.
They appear as clickable chips in the panel.

### MiniSearch (extension fallback)

Used when the server is offline or the course isn't indexed. Runs entirely in the browser on transcripts the
extension downloads from Coursera for the open course and saves in Chrome storage.

- **Matching:** lexical only. Stop words are removed, and a passage must contain **all** remaining query words
  (`AND`); the last word also matches as a prefix ("smooth" → "smoothing"). Wrapping the query in quotes requires the
  exact phrase.
- **Ranking:** passages containing the query as a consecutive phrase come first, then MiniSearch's BM25+ score
  (`k=1.2`, `b=0.7`, `d=0.5`).
- **Limits:** no synonyms, embeddings or related keywords, so long natural-language questions often return nothing.
  Use a few topic words instead (e.g. `smoothing zero probability`).

## Command-line search

Stop the server first: only one process can open the local index at a time.

```bash
python -m search "query likelihood smoothing"
python -m search "topic model" --course text-mining -k 10
```

## Troubleshooting

- **Port 8000 is busy:** find what holds it with `lsof -nP -iTCP:8000 -sTCP:LISTEN`, or stop an old server with
  `pkill -f search.server`.
- **The extension doesn't change after pulling new code:** click **Reload** on the extension card in
  `chrome://extensions` and reopen the panel.
- **Errors about the index being locked:** another process (usually the server) has the index open. Stop it first.
