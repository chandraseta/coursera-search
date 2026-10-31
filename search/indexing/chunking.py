"""Turn caption cues into overlapping, timestamped passages for indexing."""
from .prepare import load_cues, load_lectures

# Close a passage once it has this many words...
TARGET_WORDS = 120
# ...and start the next one this many cues back, so a sentence cut at a boundary is still findable.
OVERLAP_CUES = 2


def chunk_lecture(lecture, cues):
    """Yield passages of ~TARGET_WORDS words; each keeps the start time of its first cue."""
    start = 0
    while start < len(cues):
        end, words = start, 0
        while end < len(cues) and words < TARGET_WORDS:
            words += len(cues[end]["text"].split())
            end += 1
        window = cues[start:end]
        yield {
            "source_type": "video",
            "lecture_id": lecture["lecture_id"],
            # Coursera's item id; the same lecture keeps it across course slugs (e.g. text-retrieval and cs-410).
            "item_id": lecture["item_id"],
            "course": lecture["course_slug"],
            "module": lecture["module_name"],
            "lesson": lecture["lesson_name"],
            "title": lecture["title"],
            "url": lecture["url"],
            "start": window[0]["start"],
            "end": window[-1]["end"],
            "text": " ".join(cue["text"] for cue in window),
        }
        if end >= len(cues):
            break
        start = max(start + 1, end - OVERLAP_CUES)


def build_passages(data_dir):
    cues = load_cues(data_dir)
    passages = []
    for lecture in load_lectures(data_dir):
        passages.extend(chunk_lecture(lecture, cues[lecture["lecture_id"]]))
    return passages
