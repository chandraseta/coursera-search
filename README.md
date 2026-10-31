# Coursera Search

Search Coursera lecture transcripts semantically, not just keywords, right from a Chrome side panel.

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

## 1. Install

```bash
cd coursera-search
python3 -m venv .venv
source .venv/bin/activate           # Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

## 2. Build the index and run the server

Build the search index once (about 3 minutes on CPU; the embedding models download on the first run):

```bash
python -m search.indexing
```

Then start the server and leave the terminal open:

```bash
python -m search.server
```

Wait for `Search demo on http://localhost:8000`. You can try a search at http://localhost:8000.

## 3. Add the Chrome extension

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and select the `web_app/` folder.
3. Pin **Course Compass** from the Extensions menu.
4. Sign in to Coursera and open a lecture from
   [Text Retrieval](https://www.coursera.org/learn/text-retrieval) or
   [Text Mining and Analytics](https://www.coursera.org/learn/text-mining).
5. Click the Course Compass icon to open the side panel and search.

The label next to the result count shows which engine answered:

| Label | Meaning |
|---|---|
| Hybrid search · Reranked | The server answered |
| MiniSearch · Search server offline | The server isn't running; start it and search again |
| MiniSearch · Course not in search server | This course isn't indexed; only the two courses above are |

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
