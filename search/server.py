"""A demo web page for the search engine, standard library only.

Usage: python -m search.server [--port 8000], then open http://localhost:8000
"""
import argparse
import json
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from .config import DATA_DIR
from .engine import SearchEngine
from .indexing.prepare import load_lectures

PAGE = Path(__file__).resolve().parent / "web" / "index.html"
MODES = ("hybrid", "bm25", "dense")


def make_handler(engine, courses, indexed_items):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            url = urlparse(self.path)
            if url.path == "/":
                return self.send(200, PAGE.read_bytes(), "text/html; charset=utf-8")
            if url.path == "/api/courses":
                return self.send_json(courses)
            if url.path == "/api/search":
                return self.search(parse_qs(url.query))
            self.send(404, b"Not found", "text/plain")

        def search(self, params):
            def param(name, default=""):
                return params.get(name, [default])[0]

            query = param("q").strip()
            # items=a,b,c limits the search to those lecture item ids; "covered" says how many are indexed,
            # so a caller (the extension) can fall back to its own search for courses this index lacks.
            item_ids = None
            if "items" in params:
                item_ids = [item for item in param("items").split(",") if item]
            covered = len(indexed_items) if item_ids is None else len(indexed_items.intersection(item_ids))
            if not query or covered == 0:
                return self.send_json({"results": [], "keywords": [], "covered": covered, "took_ms": 0})
            mode = param("mode", "hybrid")
            if mode not in MODES:
                mode = "hybrid"
            mmr = param("mmr")
            started = time.perf_counter()
            results, keywords = engine.search(
                query,
                limit=min(int(param("k", "10")), 50),
                course=param("course") or None,
                mode=mode,
                cross_encoder=param("rerank", "1") == "1",
                diversity=float(mmr) if mmr else None,
                item_ids=item_ids,
            )
            took_ms = round((time.perf_counter() - started) * 1000)
            self.send_json({"results": results, "keywords": keywords, "covered": covered, "took_ms": took_ms})

        def send_json(self, value):
            self.send(200, json.dumps(value).encode(), "application/json")

        def send(self, status, body, content_type):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()

    engine = SearchEngine()
    # Warm the models so the first search from the page is not the slow one.
    engine.search("warm up", limit=1)
    lectures = load_lectures(DATA_DIR)
    courses = sorted({lecture["course_slug"] for lecture in lectures})
    indexed_items = {lecture["item_id"] for lecture in lectures}
    try:
        server = HTTPServer(("localhost", args.port), make_handler(engine, courses, indexed_items))
    except OSError as error:
        raise SystemExit(f"Port {args.port} is busy ({error.strerror}). Stop the other server or pass --port 8001.")
    print(f"Search demo on http://localhost:{args.port}")
    server.serve_forever()


if __name__ == "__main__":
    main()
