"""Search from the terminal.

Usage: python -m search "query likelihood" [--course text-retrieval] [--mode bm25] [--no-rerank] [--mmr 0.3]
"""
import argparse

from .engine import SearchEngine


def format_time(seconds):
    minutes, secs = divmod(int(seconds), 60)
    return f"{minutes}:{secs:02d}"


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("query")
    parser.add_argument("--course")
    parser.add_argument("--mode", choices=["hybrid", "bm25", "dense"], default="hybrid")
    parser.add_argument("--no-rerank", action="store_true", help="skip the cross-encoder")
    parser.add_argument("--mmr", type=float, metavar="DIVERSITY", help="diversify results with MMR (0..1)")
    parser.add_argument("-k", type=int, default=5)
    args = parser.parse_args()

    results, keywords = SearchEngine().search(args.query, args.k, args.course, args.mode, not args.no_rerank, args.mmr)
    for rank, r in enumerate(results, 1):
        print(f"{rank}. [{r['score']:.3f}] {r['title']} @ {format_time(r['start'])}  ({r['course']} · {r['module']})")
        print(f"   {r['text'][:200]}…")
        print(f"   {r['url']}")
    print("\nRelated keywords:", ", ".join(keywords))


if __name__ == "__main__":
    main()
