import argparse
import json
import re
import time
import urllib.error
import urllib.request
from pathlib import Path

BASE = "https://www.coursera.org"
LANG = "en"
DELAY_SEC = 1.0

TIMESTAMP = re.compile(r"((?:\d+:)?\d{2}:\d{2}\.\d{3})\s+-->\s+((?:\d+:)?\d{2}:\d{2}\.\d{3})")
SOUND_TAG = re.compile(r"\[[^\]]*\]")  # e.g. [SOUND], [MUSIC]


class LoginRequired(Exception):
    pass


def fetch(path):
    req = urllib.request.Request(BASE + path, headers={"User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise LoginRequired(path) from e
        raise


def course_lectures(slug):
    """Return (course_id, lectures) with lectures in the order shown on the course page."""
    fields = ("moduleIds,onDemandCourseMaterialModules.v1(name,lessonIds),"
              "onDemandCourseMaterialLessons.v1(name,itemIds),"
              "onDemandCourseMaterialItems.v2(name,slug,contentSummary)")
    d = json.loads(fetch(f"/api/onDemandCourseMaterials.v2/?q=slug&slug={slug}"
                         f"&includes=modules,lessons,items&fields={fields}"))
    course = d["elements"][0]
    linked = d["linked"]
    modules = {m["id"]: m for m in linked["onDemandCourseMaterialModules.v1"]}
    lessons = {l["id"]: l for l in linked["onDemandCourseMaterialLessons.v1"]}
    items = {i["id"]: i for i in linked["onDemandCourseMaterialItems.v2"]}

    lectures = []
    for module_index, module_id in enumerate(course["moduleIds"], 1):
        module = modules[module_id]
        for lesson_id in module["lessonIds"]:
            lesson = lessons[lesson_id]
            for item_id in lesson["itemIds"]:
                item = items.get(item_id)
                if not item or item["contentSummary"]["typeName"] != "lecture":
                    continue
                lectures.append({
                    "lecture_id": f"{slug}/{item_id}",
                    "course_slug": slug,
                    "item_id": item_id,
                    "position": len(lectures) + 1,
                    "module_index": module_index,
                    "module_name": module["name"],
                    "lesson_name": lesson["name"],
                    "title": item["name"],
                    "url": f"{BASE}/learn/{slug}/lecture/{item_id}/{item['slug']}",
                })
    return course["id"], lectures


def download_lecture(course_id, lecture, raw_dir):
    """Download the English VTT and TXT for one lecture. Returns False if no English transcript exists."""
    meta = json.loads(fetch(f"/api/onDemandLectureVideos.v1/{course_id}~{lecture['item_id']}"
                            f"?includes=video&fields=onDemandVideos.v1(subtitlesVtt,subtitlesTxt)"))
    videos = meta.get("linked", {}).get("onDemandVideos.v1", [])
    if not videos or LANG not in videos[0].get("subtitlesVtt", {}):
        return False
    stem = f"{lecture['lecture_id']}.{LANG}"
    (raw_dir / f"{stem}.txt").write_bytes(fetch(videos[0]["subtitlesTxt"][LANG]))
    (raw_dir / f"{stem}.vtt").write_bytes(fetch(videos[0]["subtitlesVtt"][LANG]))
    return True


def to_seconds(ts):
    seconds = 0.0
    for part in ts.split(":"):
        seconds = seconds * 60 + float(part)
    return round(seconds, 3)


def parse_vtt(text):
    """Return cues as dicts with start/end seconds and cleaned text (sound tags removed, empty cues dropped)."""
    cues = []
    for block in re.split(r"\n\s*\n", text.replace("\r", "")):
        lines = block.strip().splitlines()
        for i, line in enumerate(lines):
            m = TIMESTAMP.search(line)
            if m:
                cue_text = " ".join(SOUND_TAG.sub(" ", " ".join(lines[i + 1:])).split())
                if cue_text:
                    cues.append({"start": to_seconds(m.group(1)), "end": to_seconds(m.group(2)), "text": cue_text})
                break
    return cues


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--slug", nargs="+", default=["text-retrieval", "text-mining"])
    parser.add_argument("--out", default=Path(__file__).resolve().parent.parent / "data")
    args = parser.parse_args()

    out_dir = Path(args.out)
    raw_dir = out_dir / "raw"
    out_dir.mkdir(parents=True, exist_ok=True)

    kept, skipped = [], []
    for slug in args.slug:
        try:
            course_id, lectures = course_lectures(slug)
        except LoginRequired:
            print(f"{slug}: requires login, skipped")
            continue
        print(f"{slug}: {len(lectures)} lectures")
        (raw_dir / slug).mkdir(parents=True, exist_ok=True)

        for lecture in lectures:
            if not (raw_dir / f"{lecture['lecture_id']}.{LANG}.vtt").exists():
                print(f"  [{lecture['position']:>3}] {lecture['title']}")
                try:
                    has_transcript, reason = download_lecture(course_id, lecture, raw_dir), f"no {LANG} transcript"
                except LoginRequired:
                    has_transcript, reason = False, "requires login"
                time.sleep(DELAY_SEC)
                if not has_transcript:
                    skipped.append((lecture, reason))
                    continue
            kept.append(lecture)

    with open(out_dir / "lectures.jsonl", "w") as lectures_f, open(out_dir / "cues.jsonl", "w") as cues_f:
        for lecture in kept:
            cues = parse_vtt((raw_dir / f"{lecture['lecture_id']}.{LANG}.vtt").read_text())
            for cue_index, cue in enumerate(cues):
                cues_f.write(json.dumps({"lecture_id": lecture["lecture_id"], "cue_index": cue_index, **cue}) + "\n")
            lecture.update({
                "duration_sec": cues[-1]["end"] if cues else 0.0,
                "num_cues": len(cues),
                "num_words": sum(len(c["text"].split()) for c in cues),
                "vtt_path": f"raw/{lecture['lecture_id']}.{LANG}.vtt",
                "txt_path": f"raw/{lecture['lecture_id']}.{LANG}.txt",
            })
            lectures_f.write(json.dumps(lecture) + "\n")

    print(f"Saved {len(kept)} lectures to {out_dir}/lectures.jsonl and {out_dir}/cues.jsonl")
    for lecture, reason in skipped:
        print(f"  skipped ({reason}): {lecture['lecture_id']} {lecture['title']}")


if __name__ == "__main__":
    main()
