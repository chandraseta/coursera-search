// Client for the local search server (python -m search.server): hybrid BM25 + dense retrieval, reranking, related keywords.
// The panel uses it when the server is reachable and falls back to its built-in MiniSearch otherwise.
import { formatTime } from "./coursera.js";

// ---------- Constants ----------
const BACKEND_ORIGIN = "http://localhost:8000";
const HEALTH_TIMEOUT_MS = 1500;
const RESULT_LIMIT = 20;
const PREVIEW_LENGTH = 300;

/** True when the search server answers; never throws. */
export async function backendAvailable() {
  try {
    const response = await fetch(`${BACKEND_ORIGIN}/api/courses`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Search the server's index.
 * `itemIds` limits the search to those lectures, or searches everything when null.
 * Returns { matches, keywords, covered } with matches shaped like panel passages;
 * covered is how many of `itemIds` the server has indexed (0 means: use the local search instead).
 */
export async function searchBackend(query, itemIds, lectures, signal) {
  const params = new URLSearchParams({ q: query, k: String(RESULT_LIMIT) });
  if (itemIds) params.set("items", itemIds.join(","));
  const response = await fetch(`${BACKEND_ORIGIN}/api/search?${params}`, { signal });
  if (!response.ok) throw new Error(`Search server returned ${response.status}`);
  const data = await response.json();
  const matches = data.results.map(result => toPassage(result, lectures.get(result.item_id)));
  return { matches, keywords: data.keywords, covered: data.covered };
}

/** Map a server result onto the passage fields the result cards read, preferring the open course's own lecture link. */
function toPassage(result, lecture) {
  const seconds = Math.floor(result.start);
  let snippet = result.text;
  if (snippet.length > PREVIEW_LENGTH) snippet = snippet.slice(0, snippet.lastIndexOf(" ", PREVIEW_LENGTH)) + " …";
  return {
    id: `${result.lecture_id}@${result.start}`,
    course: lecture?.courseSlug || result.course,
    courseName: lecture?.courseName || result.course,
    lesson: lecture?.name || result.title,
    text: result.text,
    snippet,
    time: formatTime(seconds),
    seconds,
    url: lecture?.url || result.url,
    kind: "transcript",
    score: result.score
  };
}
