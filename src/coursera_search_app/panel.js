import { createPassageSearch, tokenize } from "./search.js";
import { summarizeLibrary } from "./library.js";
import { scopedPassages, scopeOptions, resourceQueue } from "./context.js";

const query = document.querySelector("#query");
const scope = document.querySelector("#scope");
const results = document.querySelector("#results");
const status = document.querySelector("#operation-status");
const pause = document.querySelector("#pause-loading");
const extensionAvailable = Boolean(globalThis.chrome?.runtime?.id);
let library = summarizeLibrary({});
let searchIndex = createPassageSearch([]);
let corpusSignature = "";
const sessionId = crypto.randomUUID();
let panelPort;
let closed = false;
let pollTimer;
let loadComplete = false;
let readEpoch = 0;
let context = null;
let windowId;
let contextKey = "";
let loadingResource = false;
let refreshing = false;
let paused = false;
let contextLoading = true;
const failedResources = new Set();

function setStatus(text, error = false) {
  status.textContent = text;
  status.dataset.error = String(error);
}

async function command(type, values = {}) {
  const response = await chrome.runtime.sendMessage({ type, windowId, sessionId, ...values });
  if (!response?.ok) throw new Error(response?.error || "The extension disconnected. Reload it and reopen this panel.");
  return response.result;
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

function renderResults() {
  results.replaceChildren();
  const queryText = query.value.trim();
  // An empty query is the start state, not a request to list the library.
  let matches = [];
  const available = scopedPassages(library, context, scope.value);
  if (queryText) matches = searchIndex.search(queryText, "all", new Set(available.map(passage => passage.id)));
  let resultLabel = `${matches.length} results`;
  if (matches.length === 1) resultLabel = "1 result";
  if (!queryText) resultLabel = "Ready to search";
  document.querySelector("#result-count").textContent = resultLabel;
  document.querySelector("#result-context").hidden = !queryText;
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
    if (queryText && (contextLoading || loadingResource)) {
      heading.textContent = "Searching while material loads";
      explanation.textContent = "Results will appear automatically as course text becomes available.";
    }
    if (!context) {
      heading.textContent = "Open your course on Coursera";
      explanation.textContent = "The panel follows your active Coursera page and reads its course material automatically.";
      if (contextLoading) heading.textContent = "Connecting to your course…";
    }
    empty.append(heading, explanation);
    results.append(empty);
  }
  for (const passage of matches.slice(0, 80)) {
    const card = document.createElement("article");
    card.className = "result-card";
    const meta = document.createElement("div");
    meta.className = "result-meta";
    meta.textContent = passage.courseName;
    if (passage.time) meta.textContent += " · " + passage.time;
    if (passage.time && passage.timestampKind === "paragraph") meta.textContent += " · Paragraph start";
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
    if (passage.kind === "title") label.textContent = "Title only · transcript not indexed";
    if (passage.kind === "overview") label.textContent = "Page overview";
    tags.append(label);
    const actions = document.createElement("div");
    actions.className = "passage-actions";
    const open = document.createElement("a");
    open.className = "source-link";
    open.href = passage.url;
    open.target = "_blank";
    open.rel = "noopener";
    open.textContent = "Open lecture ↗";
    if (passage.kind === "overview") open.textContent = "Open course page ↗";
    if (Number.isFinite(passage.seconds)) open.textContent = "Open at " + passage.time + " ↗";
    if (Number.isFinite(passage.seconds) && passage.timestampKind === "paragraph") open.textContent = "Paragraph at " + passage.time + " ↗";
    open.addEventListener("click", async event => {
      if (!extensionAvailable) return;
      event.preventDefault();
      setStatus("Opening the source page…");
      try {
        const result = await command("OPEN_PASSAGE", { url: passage.url, seconds: passage.seconds });
        let message = "Source page opened.";
        if (Number.isFinite(passage.seconds)) {
          message = "Lecture opened. If the player is not ready, use the transcript timestamp " + passage.time + ".";
          if (result.positioned) message = "Player positioned at " + passage.time + ". Press Play when ready.";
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
  if (matches.length > 80) {
    const note = document.createElement("p");
    note.textContent = "Showing the first 80 results. Refine your query to narrow them down.";
    results.append(note);
  }
}

function updateLoadingState() {
  pause.hidden = !context || (loadComplete && !paused && !loadingResource) || (context.type === "dashboard" && scope.value === "all");
  pause.textContent = "Stop loading";
  if (paused) pause.textContent = "Resume loading";
  const badge = document.querySelector(".live-badge");
  if (badge.textContent === "CAPTURED DATA") return;
  badge.textContent = "READY";
  if (contextLoading) badge.textContent = "CONNECTING";
  if (loadingResource) badge.textContent = "LOADING";
  if (paused) badge.textContent = "PAUSED";
}

// Follow the active course instead of restoring a stale lecture list from storage.
function renderLibrary() {
  const selected = scope.value;
  const options = scopeOptions(context, library.courses);
  scope.replaceChildren();
  for (const option of options) scope.add(new Option(option.label, option.value));
  if (options.some(option => option.value === selected)) scope.value = selected;
  scope.disabled = options.length === 0;
  query.placeholder = "Search this chapter…";
  if (scope.value === "course") query.placeholder = "Search this course…";
  if (context?.type === "dashboard") query.placeholder = "Search your courses…";
  let heading = "Your courses";
  if (context && context.type !== "dashboard") heading = context.courseName;
  document.querySelector("#course-heading").textContent = heading;
  const available = scopedPassages(library, context, scope.value);
  const transcripts = available.filter(passage => passage.kind === "transcript");
  const lectures = new Set(transcripts.map(passage => passage.url));
  const overviews = available.filter(passage => passage.kind === "overview");
  document.querySelector("#coverage").textContent = lectures.size + " lectures · " + transcripts.length + " transcript passages · " + overviews.length + " page overviews in this scope";
  updateLoadingState();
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

async function loadNextResource() {
  if (closed || loadingResource || paused || !context) return;
  let source = context;
  let resourceScope = scope.value;
  // A course selected on the dashboard loads automatically as well.
  if (context.type === "dashboard") {
    if (scope.value === "all") return;
    source = library.pages.find(page => page.course === scope.value && page.type === "catalog");
    if (!source) source = { course: scope.value, type: "catalog", url: "", lectures: [], modules: [{ url: "https://www.coursera.org/learn/" + scope.value + "/home/welcome", title: scope.selectedOptions[0].textContent }] };
    resourceScope = "course";
  }
  const queue = resourceQueue(source, resourceScope, library.pages).filter(item => !failedResources.has(item.url));
  if (queue.length === 0) {
    loadComplete = true;
    await command("CLOSE_READER");
    let message = "Up to date with the available course text. Search anytime.";
    if (failedResources.size > 0) message = "Some course pages could not be loaded. Available text is searchable; see details below.";
    setStatus(message, failedResources.size > 0);
    updateLoadingState();
    return;
  }
  const next = queue[0];
  const epoch = readEpoch;
  loadComplete = false;
  loadingResource = true;
  updateLoadingState();
  setStatus("Loading " + next.title + "… Search results update automatically.");
  renderResults();
  try {
    await command("READ_RESOURCE", { url: next.url });
    await loadLibrary();
  } catch (error) {
    if (closed || paused || epoch !== readEpoch) return;
    paused = true;
    await command("STOP_LOADING");
    failedResources.add(next.url);
    const item = document.createElement("li");
    item.textContent = next.title + ": " + error.message;
    document.querySelector("#error-list").append(item);
    document.querySelector("#load-errors").hidden = false;
    console.warn("Course resource failed", error.message);
    setStatus("Loading stopped: " + error.message, true);
  } finally {
    loadingResource = false;
    updateLoadingState();
    renderResults();
  }
}

async function refreshContext() {
  if (closed || refreshing) return;
  refreshing = true;
  try {
    const next = await command("GET_CONTEXT");
    // Do not rebuild controls and collapse expanded results on every polling tick.
    const changed = contextLoading || JSON.stringify({ ...next, indexedAt: "" }) !== JSON.stringify({ ...context, indexedAt: "" });
    let nextKey = "";
    if (next) nextKey = next.url + "|" + (next.moduleUrl || "");
    if (nextKey !== contextKey) {
      readEpoch += 1;
      loadComplete = false;
      if (loadingResource) {
        await command("STOP_LOADING");
        if (!paused) await command("RESUME_LOADING");
      }
      contextKey = nextKey;
      scope.replaceChildren();
      failedResources.clear();
      document.querySelector("#error-list").replaceChildren();
      document.querySelector("#load-errors").hidden = true;
    }
    context = next;
    contextLoading = false;
    if (changed) await loadLibrary();
    if (!context) {
      setStatus("Open a Coursera course to connect automatically.");
      if (!loadingResource) await command("CLOSE_READER");
    }
    else if (context.type === "dashboard" && scope.value === "all") setStatus("Choose a course, or search across material already loaded from your courses.");
    // Keep context polling independent from slow background transcript loading.
    loadNextResource().catch(error => setStatus(error.message, true));
  } catch (error) {
    context = null;
    contextLoading = false;
    renderLibrary();
    setStatus("Waiting for the Coursera page to finish loading… " + error.message, true);
  } finally {
    refreshing = false;
  }
}

pause.addEventListener("click", async () => {
  paused = !paused;
  renderLibrary();
  try {
    if (paused) {
      setStatus("Loading stopped. Saved material remains searchable.");
      await command("STOP_LOADING");
    } else {
      await command("RESUME_LOADING");
      await loadNextResource();
    }
  } catch (error) { setStatus(error.message, true); }
});
document.querySelector("#retry-loading").addEventListener("click", async () => {
  failedResources.clear();
  document.querySelector("#error-list").replaceChildren();
  document.querySelector("#load-errors").hidden = true;
  paused = false;
  await command("RESUME_LOADING");
  refreshContext();
});
query.addEventListener("input", renderResults);
scope.addEventListener("change", async () => {
  readEpoch += 1;
  loadComplete = false;
  if (loadingResource) {
    await command("STOP_LOADING");
    if (!paused) await command("RESUME_LOADING");
  }
  renderLibrary();
  loadNextResource().catch(error => setStatus(error.message, true));
});
document.querySelector("#search-form").addEventListener("submit", event => { event.preventDefault(); renderResults(); });

if (extensionAvailable) {
  panelPort = chrome.runtime.connect({ name: "course-panel:" + sessionId });
  panelPort.onMessage.addListener(message => {
    if (message.type === "LOADING_STOPPED") {
      paused = true;
      updateLoadingState();
      setStatus(message.reason);
    }
  });
  panelPort.onDisconnect.addListener(() => {
    closed = true;
    clearInterval(pollTimer);
    setStatus("Extension connection closed. Reopen this panel to reconnect.", true);
  });
  windowId = (await chrome.windows.getCurrent()).id;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local") loadLibrary().catch(error => setStatus(error.message, true));
  });
  await refreshContext();
  pollTimer = setInterval(refreshContext, 2500);
  window.addEventListener("pagehide", () => {
    closed = true;
    clearInterval(pollTimer);
    panelPort.disconnect();
  });
} else {
  contextLoading = false;
  setStatus("Browser preview only. Load the extension in Chrome to follow your Coursera page.");
  renderLibrary();
}
