# Q04 ranking sensitivity

**Question:** How to prevent long documents from getting unfairly high scores?

The five methods searched the Text Retrieval and Search Engines course. BM25 used
`k1=1.2` at the default settings and `k1=2.0` at the adjusted settings, with
`b=0.75` in both runs. Adjusted dense retrieval used 85% of the existing
passage cosine score and 15% of the cosine score from the lecture title alone.
The fusion, cross-encoder, overlap filtering, and MiniSearch settings were the
same in both runs.

Both runs used the same pool of 30 judgments, combining the 23 original Q04
judgments with seven passages newly returned in the top 10. Precision, MRR, and
MAP count grade 2 as relevant. nDCG uses all three grades. MAP and nDCG use the
judged pool.

| Method | Precision@5 | MRR@10 | MAP@10 | nDCG@10 |
| --- | --- | --- | --- | --- |
| MiniSearch | 0.000 → 0.000 | 0.000 → 0.000 | 0.000 → 0.000 | 0.000 → 0.000 |
| BM25 | 0.200 → 0.400 | 0.500 → 0.500 | 0.166 → 0.204 | 0.400 → 0.498 |
| Dense | 0.400 → 0.600 | 0.500 → 1.000 | 0.214 → 0.402 | 0.388 → 0.563 |
| Hybrid | 0.600 → 0.800 | 1.000 → 1.000 | 0.474 → 0.571 | 0.676 → 0.707 |
| Hybrid + cross-encoder rerank | 0.800 → 0.800 | 1.000 → 1.000 | 0.507 → 0.507 | 0.689 → 0.664 |

Each cell shows **default → adjusted**. Reranked hybrid led on MAP@10 and
nDCG@10 at the default settings. Hybrid led on both metrics at the adjusted
settings and tied reranked hybrid on Precision@5 and MRR@10. This is a
single-query follow-up to the [20-query benchmark](../results/metrics/summary_metrics.csv).

## Reproduce

From the repository root, with the dependencies and Node.js installed, build
the index with `python -m search.indexing` if needed. Stop the search server
before opening the local index. The runner writes rankings to the specified
output directory and uses the adjusted settings in
[q04_default_vs_tuned/settings.json](q04_default_vs_tuned/settings.json).

```bash
python evaluation/ranking_sensitivity/evaluate_q04.py --output-dir q04-run
python evaluation/metrics.py --results q04-run/default/raw_results.json --judgments evaluation/ranking_sensitivity/q04_default_vs_tuned/relevance_judgments.csv --output-dir q04-run/default/metrics
python evaluation/metrics.py --results q04-run/tuned/raw_results.json --judgments evaluation/ranking_sensitivity/q04_default_vs_tuned/relevance_judgments.csv --output-dir q04-run/tuned/metrics
```

The [saved default results](q04_default_vs_tuned/default) and
[saved adjusted results](q04_default_vs_tuned/tuned) include rankings and metric
summaries.
