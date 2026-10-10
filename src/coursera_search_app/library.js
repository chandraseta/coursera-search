// Prefer actual transcripts over duplicate catalog titles for the same lecture.
export function summarizeLibrary(records) {
  const pages = Object.values(records).filter(value => value && Array.isArray(value.passages) && Array.isArray(value.lectures));
  const transcriptUrls = new Set();
  const courses = new Map();
  const uniquePassages = new Map();
  for (const page of pages) {
    courses.set(page.course, page.courseName);
    if (page.type === "lecture" && page.passages.length > 0) transcriptUrls.add(page.url);
  }
  for (const page of pages) {
    for (const passage of page.passages) {
      if (passage.kind === "title" && transcriptUrls.has(passage.url)) continue;
      uniquePassages.set(passage.id, passage);
    }
  }
  const passages = Array.from(uniquePassages.values());
  return { pages, courses, passages, transcriptUrls };
}
