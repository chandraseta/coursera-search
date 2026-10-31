"""Load the scraper's output (data/lectures.jsonl, data/cues.jsonl) into lectures and their cues."""
import json
from collections import defaultdict
from pathlib import Path


def load_lectures(data_dir):
    with open(Path(data_dir) / "lectures.jsonl") as f:
        return [json.loads(line) for line in f]


def load_cues(data_dir):
    """Returns {lecture_id: [cue, ...]} with cues in transcript order."""
    cues = defaultdict(list)
    with open(Path(data_dir) / "cues.jsonl") as f:
        for line in f:
            cue = json.loads(line)
            cues[cue["lecture_id"]].append(cue)
    return cues
