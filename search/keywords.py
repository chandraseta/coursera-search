"""Related keywords: pseudo-relevance feedback over the top results, ordered by meaning.

1. Candidates: terms frequent in the top passages but rare in the corpus (tf * idf).
2. Ordering: candidates closest to the query in embedding space come first.
"""
import json
import math
import re
from collections import Counter

import numpy as np

from .config import VOCAB_PATH
from .encoders import embed_query, embed_texts

STOP_WORDS = set("""
a about above after again all also am an and any are as at be because been before being below between both but by
can could did do does doing done down during each even few for from further get gets getting go goes going gonna got
had has have having he her here hers him his how i if in into is it its itself just kind know let lets like make
makes many may me might more most much must my now of off ok okay on once one only or other our out over own really
right same say says see she should so some something such than that the their them then there these they thing things
think this those through to too two under until up us use used using very want was way we well were what when where
which while who whom why will with would yeah yes you your also actually basically called example means mean say
said look looking first second next another every lecture lectures typically talk talking discuss discussed discussion here's that's it's let's we're we'll you're they're don't doesn't
""".split())

WORD = re.compile(r"[a-z][a-z0-9\-]+")
# A term must appear in this many passages to count; filters caption typos and one-off bigrams.
MIN_DF = 3
# Terms in more than this share of passages ("document", "word") are too generic to suggest.
MAX_DF_RATIO = 0.05
# ...and in this many of the feedback passages, so one long passage cannot dominate.
MIN_SUPPORT = 2


def terms(text):
    """Unigrams and bigrams without stop words, e.g. 'query likelihood' and 'likelihood'."""
    words = WORD.findall(text.lower())
    out = [w for w in words if w not in STOP_WORDS and len(w) > 2]
    for first, second in zip(words, words[1:]):
        if first not in STOP_WORDS and second not in STOP_WORDS and len(first) > 2 and len(second) > 2:
            out.append(f"{first} {second}")
    return out


def stem(word):
    """Crude plural folding so "models" counts as the query word "model"."""
    return word[:-1] if word.endswith("s") and not word.endswith("ss") else word


def document_frequencies(passages):
    df = Counter()
    for passage in passages:
        df.update(set(terms(passage["text"])))
    return {"num_docs": len(passages), "df": {t: n for t, n in df.items() if n >= MIN_DF}}


def load_vocab(path=VOCAB_PATH):
    with open(path) as f:
        return json.load(f)


def related_keywords(query, top_passages, vocab, limit=8, candidates=25):
    """Statistical candidates from the top passages, kept in order of embedding similarity to the query."""
    terms_found = feedback_terms(query, top_passages, vocab, candidates)
    if not terms_found:
        return []
    # bge vectors are unit length, so the dot product is the cosine similarity.
    similarity = embed_texts(terms_found) @ embed_query(query)
    return [terms_found[i] for i in np.argsort(-similarity)[:limit]]


def feedback_terms(query, top_passages, vocab, limit):
    """Score terms of the top passages by tf * idf, then drop the query's own words."""
    num_docs, df = vocab["num_docs"], vocab["df"]
    query_words = {stem(w) for w in WORD.findall(query.lower())}
    scores, support = Counter(), Counter()
    for passage in top_passages:
        for term, tf in Counter(terms(passage["text"])).items():
            if term not in df or df[term] > MAX_DF_RATIO * num_docs or {stem(w) for w in term.split()} <= query_words:
                continue
            scores[term] += (1 + math.log(tf)) * math.log(num_docs / df[term])
            support[term] += 1
    picked = []
    for term, _ in scores.most_common():
        if support[term] < MIN_SUPPORT:
            continue
        # Skip a unigram already covered by a chosen phrase, e.g. "smoothing" after "dirichlet smoothing".
        if any(term in chosen.split() or chosen in term.split() for chosen in picked):
            continue
        picked.append(term)
        if len(picked) == limit:
            break
    return picked
