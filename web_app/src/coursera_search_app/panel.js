import { createPassageSearch, tokenize } from "./search.js";
import { COURSE_KEY_PREFIX, lectureKey, summarizeLibrary } from "./library.js";
import { currentModuleId, lectureDirectory, missingLectures, parseCourseUrl, scopedPassages, scopeLectureIds, scopeOptions } from "./context.js";
import { fetchCourse, fetchTranscript, seekToPassage } from "./coursera.js";
import { backendAvailable, searchBackend } from "./backend.js";

// ---------- Constants ----------
// Parallel transcript downloads; enough to finish a course in seconds without hammering Coursera.
const LOAD_CONCURRENCY = 4;
// Batch the burst of storage writes during loading into one index rebuild.
const LIBRARY_RELOAD_DELAY_MS = 400;
const TAB_LOAD_TIMEOUT_MS = 25000;
const MAX_RESULTS = 80;
// The search server reranks with a cross-encoder (~1 s), so wait for a typing pause before asking it.
const BACKEND_DEBOUNCE_MS = 350;
const LOCAL_ENGINE_LABEL = "MiniSearch · Phrase first";
const OFFLINE_ENGINE_LABEL = "MiniSearch · Search server offline";
const UNINDEXED_ENGINE_LABEL = "MiniSearch · Course not in search server";
const BACKEND_ENGINE_LABEL = "Hybrid search · Reranked";

const query = document.querySelector("#query");
const scope = document.querySelector("#scope");
const results = document.querySelector("#results");
const status = document.querySelector("#operation-status");
const extensionAvailable = Boolean(globalThis.chrome?.runtime?.id);
let library = summarizeLibrary({});
let searchIndex = createPassageSearch([]);
let corpusSignature = "";
let windowId;
// Where the active tab is: null, { type: "dashboard" } or { type: "course", slug, ... }.
let pageContext = null;
let course = null;
let moduleId = "";
let connecting = true;
let contextError = "";
// Bumped on every page change so a slow, outdated refresh cannot overwrite a newer one.
let contextVersion = 0;
// { slug, done, total } while transcripts download, otherwise null.
let loading = null;
const failedLectures = new Map();
const courseRequests = new Map();
let reloadTimer;
// Whether the local search server answered; checked on start and on every page change.
let backendReady = false;
let backendTimer;
let backendRequest = null;

function setStatus(text, error = false) {
  status.textContent = text;
  status.dataset.error = String(error);
}

function highlight(element, text, terms) {
  for (const part of text.split(/([a-z0-9]+(?:['’][a-z]+)?)/gi)) {
    if (terms.has(tokenize(part)[0])) {
      const mark = document.createElement("mark");
      mark.textContent = part;
      element.append(mark);
    } else element.append(document.createTextNode(part));
  }
}

async function waitForTabComplete(tabId) {
  const deadline = Date.now() + TAB_LOAD_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete") return;
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw new Error("The lecture tab took too long to load.");
}

/** Open the source lecture in a new tab and, for transcripts, move the player to the passage. */
async function openPassage(passage) {
  const tab = await chrome.tabs.create({ url: passage.url, active: true });
  if (!Number.isFinite(passage.seconds)) return false;
  await waitForTabComplete(tab.id);
  const [injection] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: seekToPassage, args: [passage.seconds] });
  return injection.result.positioned;
}

function localMatches(queryText) {
  // An empty query is the start state, not a request to list the library.
  if (!queryText) return [];
  const available = scopedPassages(library.passages, pageContext, moduleId, scope.value);
  return searchIndex.search(queryText, "all", new Set(available.map(passage => passage.id)));
}

/** Search with the server when it runs, otherwise (or for courses it has not indexed) with MiniSearch. */
function renderResults() {
  const queryText = query.value.trim();
  clearTimeout(backendTimer);
  backendRequest?.abort();
  if (queryText) {
    document.querySelector("#result-count").textContent = "Searching…";
    backendTimer = setTimeout(() => runBackendSearch(queryText), BACKEND_DEBOUNCE_MS);
    return;
  }
  renderMatches(localMatches(queryText), [], LOCAL_ENGINE_LABEL);
}

async function runBackendSearch(queryText) {
  const request = new AbortController();
  backendRequest = request;
  const courses = new Map(library.courses);
  if (course) courses.set(course.slug, course);
  const itemIds = scopeLectureIds(pageContext, course, moduleId, scope.value, courses);
  // Re-check a server that was offline, so starting it later needs no panel reload.
  if (!backendReady) backendReady = await backendAvailable();
  if (request.signal.aborted) return;
  if (!backendReady) {
    renderMatches(localMatches(queryText), [], OFFLINE_ENGINE_LABEL);
    return;
  }
  try {
    const found = await searchBackend(queryText, itemIds, lectureDirectory(courses), request.signal);
    if (found.covered === 0) renderMatches(localMatches(queryText), [], UNINDEXED_ENGINE_LABEL);
    else renderMatches(found.matches, found.keywords, BACKEND_ENGINE_LABEL);
  } catch (error) {
    if (request.signal.aborted) return;
    backendReady = false;
    console.warn("Search server failed; using local search", { error: error.message });
    renderMatches(localMatches(queryText), [], OFFLINE_ENGINE_LABEL);
  }
}

function renderRelatedKeywords(keywords) {
  const related = document.querySelector("#related");
  related.replaceChildren();
  related.hidden = keywords.length === 0;
  if (keywords.length === 0) return;
  const label = document.createElement("span");
  label.textContent = "Related";
  related.append(label);
  for (const keyword of keywords) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "related-chip";
    chip.textContent = keyword;
    chip.addEventListener("click", () => { query.value = keyword; renderResults(); });
    related.append(chip);
  }
}

function renderMatches(matches, keywords, engineLabel) {
  results.replaceChildren();
  const queryText = query.value.trim();
  let resultLabel = `${matches.length} results`;
  if (matches.length === 1) resultLabel = "1 result";
  if (!queryText) resultLabel = "Ready to search";
  document.querySelector("#result-count").textContent = resultLabel;
  const resultContext = document.querySelector("#result-context");
  resultContext.textContent = engineLabel;
  resultContext.hidden = !queryText;
  renderRelatedKeywords(keywords);
  const terms = new Set(tokenize(queryText));
  if (matches.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const heading = document.createElement("h3");
    const explanation = document.createElement("p");
    heading.textContent = "No matching passages";
    explanation.textContent = "No loaded passage in this scope contains all your keywords. Try fewer keywords or switch to Entire course.";
    if (queryText && terms.size === 0) {
      heading.textContent = "Add a topic keyword";
      explanation.textContent = "Common words alone are too broad. Try a term such as BM25 or query likelihood.";
    }
    if (!queryText) {
      heading.textContent = "Search your course material";
      explanation.textContent = "Enter a keyword above to find matching passages in your indexed course material.";
    }
    if (queryText && (connecting || loading)) {
      heading.textContent = "Searching while material loads";
      explanation.textContent = "Results will appear automatically as course text becomes available.";
    }
    if (!pageContext) {
      heading.textContent = "Open your course on Coursera";
      explanation.textContent = "The panel follows your active Coursera page and reads its course material automatically.";
      if (connecting) heading.textContent = "Connecting to your course…";
    }
    empty.append(heading, explanation);
    results.append(empty);
  }
  for (const passage of matches.slice(0, MAX_RESULTS)) {
    const card = document.createElement("article");
    card.className = "result-card";
    const meta = document.createElement("div");
    meta.className = "result-meta";
    meta.textContent = passage.courseName;
    if (passage.time) meta.textContent += " · " + passage.time;
    const matchedTerms = new Set(passage.matchedTerms || terms);
    const heading = document.createElement("h3");
    highlight(heading, passage.lesson, terms);
    const excerpt = document.createElement("p");
    excerpt.className = "excerpt";
    highlight(excerpt, passage.snippet || passage.text, matchedTerms);
    const tags = document.createElement("div");
    tags.className = "result-tags";
    const label = document.createElement("span");
    label.textContent = "Transcript";
    if (passage.kind === "overview") label.textContent = "Module overview";
    tags.append(label);
    const actions = document.createElement("div");
    actions.className = "passage-actions";
    const open = document.createElement("a");
    open.className = "source-link";
    open.href = passage.url;
    open.target = "_blank";
    open.rel = "noopener";
    open.textContent = "Open lecture ↗";
    if (passage.kind === "overview") open.textContent = "Open module ↗";
    if (Number.isFinite(passage.seconds)) open.textContent = "Open at " + passage.time + " ↗";
    open.addEventListener("click", async event => {
      if (!extensionAvailable) return;
      event.preventDefault();
      setStatus("Opening the source page…");
      try {
        const positioned = await openPassage(passage);
        let message = "Source page opened.";
        if (Number.isFinite(passage.seconds)) {
          message = "Lecture opened. If the player is not ready, use the transcript timestamp " + passage.time + ".";
          if (positioned) message = "Player positioned at " + passage.time + ". Press Play when ready.";
        }
        setStatus(message);
      } catch (error) { setStatus(error.message, true); }
    });
    actions.append(open);
    const expand = document.createElement("button");
    expand.className = "open-passage";
    expand.textContent = "Read passage";
    const detail = document.createElement("div");
    detail.className = "result-detail";
    detail.hidden = true;
    detail.textContent = passage.text;
    expand.setAttribute("aria-expanded", "false");
    expand.addEventListener("click", () => { detail.hidden = !detail.hidden; expand.setAttribute("aria-expanded", String(!detail.hidden)); });
    actions.append(expand);
    card.append(meta, heading, excerpt, tags, actions, detail);
    results.append(card);
  }
  if (matches.length > MAX_RESULTS) {
    const note = document.createElement("p");
    note.textContent = `Showing the first ${MAX_RESULTS} results. Refine your query to narrow them down.`;
    results.append(note);
  }
}

function renderFailures() {
  const list = document.querySelector("#error-list");
  list.replaceChildren();
  for (const failure of failedLectures.values()) {
    const item = document.createElement("li");
    item.textContent = failure.name + ": " + failure.message;
    list.append(item);
  }
  document.querySelector("#load-errors").hidden = failedLectures.size === 0;
}

/** Badge and status line; the most specific state wins. */
function updateStatus() {
  const badge = document.querySelector(".live-badge");
  badge.textContent = "READY";
  if (connecting) badge.textContent = "CONNECTING";
  if (loading) badge.textContent = "LOADING";
  renderFailures();

  let message = "Up to date with the available course text. Search anytime.";
  let error = false;
  if (failedLectures.size > 0) {
    message = "Some transcripts could not be loaded. Available text is searchable; see details below.";
    error = true;
  }
  if (loading) message = `Loading transcripts… ${loading.done}/${loading.total} lectures. Results update automatically.`;
  if (pageContext?.type === "dashboard") message = "Search courses you have opened before. Open a course page to load a new one.";
  if (!pageContext) message = "Open a Coursera course to connect automatically.";
  if (contextError) {
    message = contextError;
    error = true;
  }
  if (connecting) message = "Reading your active Coursera page…";
  setStatus(message, error);
}

// Follow the active course instead of restoring a stale lecture list from storage.
function renderLibrary() {
  const selected = scope.value;
  const options = scopeOptions(pageContext, course, moduleId, library.courses);
  scope.replaceChildren();
  for (const option of options) scope.add(new Option(option.label, option.value));
  if (options.some(option => option.value === selected)) scope.value = selected;
  scope.disabled = options.length === 0;
  query.placeholder = "Search this chapter…";
  if (scope.value === "course") query.placeholder = "Search this course…";
  if (pageContext?.type === "dashboard") query.placeholder = "Search your courses…";
  let heading = "Your courses";
  if (course) heading = course.name;
  document.querySelector("#course-heading").textContent = heading;
  const available = scopedPassages(library.passages, pageContext, moduleId, scope.value);
  const transcripts = available.filter(passage => passage.kind === "transcript");
  const lectures = new Set(transcripts.map(passage => passage.url));
  const overviews = available.filter(passage => passage.kind === "overview");
  document.querySelector("#coverage").textContent = lectures.size + " lectures · " + transcripts.length + " transcript passages · " + overviews.length + " module overviews in this scope";
  updateStatus();
  renderResults();
}

async function loadLibrary() {
  library = summarizeLibrary(await chrome.storage.local.get(null));
  const signature = JSON.stringify(library.passages);
  if (signature !== corpusSignature) {
    corpusSignature = signature;
    searchIndex = createPassageSearch(library.passages);
  }
  renderLibrary();
}

function scheduleLibraryReload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => loadLibrary().catch(error => setStatus(error.message, true)), LIBRARY_RELOAD_DELAY_MS);
}

async function downloadCourse(slug) {
  try {
    const fresh = await fetchCourse(slug);
    await chrome.storage.local.set({ [COURSE_KEY_PREFIX + slug]: fresh });
    return fresh;
  } catch (error) {
    // Forget the failed request so the next page change retries it.
    courseRequests.delete(slug);
    throw error;
  }
}

/** Refresh each course outline once per panel session; overlapping page changes share the request. */
function ensureCourse(slug) {
  if (!courseRequests.has(slug)) courseRequests.set(slug, downloadCourse(slug));
  return courseRequests.get(slug);
}

async function loadWorker(targetCourse, queue) {
  while (queue.length > 0) {
    const { module, lecture } = queue.shift();
    try {
      const passages = await fetchTranscript(targetCourse, module, lecture);
      // Saving each lecture immediately makes an interrupted load resume where it stopped.
      await chrome.storage.local.set({ [lectureKey(targetCourse.slug, lecture.id)]: { lectureId: lecture.id, passages } });
    } catch (error) {
      failedLectures.set(lecture.id, { name: lecture.name, message: error.message });
      console.warn("Transcript failed", { lecture: lecture.name, error: error.message });
    }
    loading.done += 1;
    updateStatus();
  }
}

/** Download every transcript the course is still missing, current chapter first. */
async function loadMissingLectures(targetCourse) {
  // One course at a time; the check at the end picks up a course opened meanwhile.
  if (loading) return;
  const queue = missingLectures(targetCourse, moduleId, library.loadedLectures, failedLectures);
  if (queue.length === 0) return;
  loading = { slug: targetCourse.slug, done: 0, total: queue.length };
  console.info("Loading transcripts", { course: targetCourse.slug, lectures: queue.length });
  updateStatus();
  const workers = [];
  for (let index = 0; index < LOAD_CONCURRENCY; index += 1) workers.push(loadWorker(targetCourse, queue));
  await Promise.all(workers);
  console.info("Transcripts loaded", { course: targetCourse.slug, failed: failedLectures.size });
  loading = null;
  await loadLibrary();
  if (course && course.slug !== targetCourse.slug) await loadMissingLectures(course);
}

async function refreshContext() {
  contextVersion += 1;
  const version = contextVersion;
  const [tab] = await chrome.tabs.query({ active: true, windowId });
  // tab.url is only visible for Coursera tabs (host permission), so other sites read as "no course".
  let nextContext = null;
  if (tab?.url) nextContext = parseCourseUrl(tab.url);
  let nextCourse = null;
  let nextError = "";
  if (nextContext?.type === "course") {
    try {
      nextCourse = await ensureCourse(nextContext.slug);
    } catch (error) {
      // Offline or signed out: keep searching the saved copy when there is one.
      nextCourse = library.courses.get(nextContext.slug) || null;
      nextError = "Could not reach Coursera: " + error.message;
      console.warn("Course outline failed", { slug: nextContext.slug, error: error.message });
    }
  }
  if (version !== contextVersion) return;
  pageContext = nextContext;
  course = nextCourse;
  moduleId = currentModuleId(pageContext, course);
  contextError = nextError;
  connecting = false;
  renderLibrary();
  if (course && !contextError) await loadMissingLectures(course);
}

function refreshInBackground() {
  // Notice a search server started (or stopped) since the panel opened.
  backendAvailable().then(ready => { backendReady = ready; });
  refreshContext().catch(error => setStatus(error.message, true));
}

document.querySelector("#retry-loading").addEventListener("click", () => {
  failedLectures.clear();
  courseRequests.clear();
  refreshInBackground();
});
query.addEventListener("input", renderResults);
scope.addEventListener("change", renderLibrary);
document.querySelector("#search-form").addEventListener("submit", event => { event.preventDefault(); renderResults(); });

if (extensionAvailable) {
  windowId = (await chrome.windows.getCurrent()).id;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local") scheduleLibraryReload();
  });
  // Follow tab switches and in-page (SPA) navigation of this window's active tab.
  chrome.tabs.onActivated.addListener(info => {
    if (info.windowId === windowId) refreshInBackground();
  });
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (!tab.active || tab.windowId !== windowId) return;
    if (changeInfo.url || changeInfo.status === "complete") refreshInBackground();
  });
  backendReady = await backendAvailable();
  console.info("Search server", { available: backendReady });
  await loadLibrary();
  refreshInBackground();
} else {
  connecting = false;
  setStatus("Browser preview only. Load the extension in Chrome to follow your Coursera page.");
  renderLibrary();
}
