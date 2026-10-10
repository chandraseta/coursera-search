import { extractCoursePage, prepareCoursePage, revealCourseMaterial, seekToPassage } from "./coursera.js";

// Read course pages selected for indexing; never access cookies or credentials.
const sessions = new Map();

function courseUrl(value) {
  const url = new URL(value);
  if (url.origin !== "https://www.coursera.org" || !/^\/learn\/[^/]+\/(home|lecture)\//.test(url.pathname)) {
    throw new Error("Open a Coursera course home or lecture page first.");
  }
  return url.origin + url.pathname;
}

function checkSession(session) {
  if (!session || session.closed) throw new Error("The panel is closed. Loading stopped.");
}

function checkRead(session, job) {
  checkSession(session);
  if (session.paused || job.cancelled) throw new Error("Loading stopped.");
}

async function closeOwnedTab(reader) {
  const tabs = await chrome.tabs.query({});
  const tab = tabs.find(item => item.id === reader.id);
  // Leave the tab alone if the user has activated or navigated it.
  if (tab && !tab.active && tab.url?.split(/[?#]/)[0] === reader.url) await chrome.tabs.remove(tab.id);
}

async function releaseReader(session) {
  const reader = session.reader;
  session.reader = null;
  if (reader) await closeOwnedTab(reader);
  await chrome.storage.session.remove("reader:" + session.id);
}

async function stopRead(session) {
  session.paused = true;
  if (session.job) session.job.cancelled = true;
  // Cancel now, including an in-flight injected read, rather than after its timeout.
  await releaseReader(session);
}

async function cleanupOrphans() {
  const stored = await chrome.storage.session.get(null);
  for (const [key, reader] of Object.entries(stored)) {
    if (key !== "reader" && !key.startsWith("reader:")) continue;
    if (sessions.has(key.slice(7))) continue;
    await closeOwnedTab(reader);
    await chrome.storage.session.remove(key);
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  await cleanupOrphans();
  console.info("Course Compass side panel ready");
});

// A Chrome port disconnects when its side panel document closes.
// This is the ownership boundary; pagehide alone is not a reliable worker lifecycle.
chrome.runtime.onConnect.addListener(port => {
  if (port.sender?.id !== chrome.runtime.id || !port.name.startsWith("course-panel:")) return;
  const id = port.name.slice("course-panel:".length);
  const session = { id, port, closed: false, paused: false, reader: null, job: null, revealed: new Set() };
  sessions.set(id, session);
  port.onDisconnect.addListener(() => {
    session.closed = true;
    sessions.delete(id);
    stopRead(session).catch(error => console.warn("Reader cleanup failed", error.message));
  });
});

// Closing the reading tab means stop, not silently opening its replacement.
chrome.tabs.onRemoved.addListener(tabId => {
  for (const session of sessions.values()) {
    if (session.reader?.id !== tabId) continue;
    session.reader = null;
    session.paused = true;
    if (session.job) session.job.cancelled = true;
    chrome.storage.session.remove("reader:" + session.id);
    session.port.postMessage({ type: "LOADING_STOPPED", reason: "Loading stopped because the reading tab was closed." });
  }
});

async function waitForTab(tabId, check = () => {}) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    check();
    const tab = await chrome.tabs.get(tabId);
    if (!tab) throw new Error("The reading tab was closed.");
    check();
    if (tab.status === "complete") return;
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw new Error("The course tab took too long to load.");
}

async function savePage(page, check) {
  if (page.type === "dashboard" || page.passages.length === 0) return;
  const key = "page:" + page.url;
  const previous = (await chrome.storage.local.get(key))[key];
  check();
  // Polling observes SPA updates, but unchanged pages must not trigger storage loops.
  if (JSON.stringify({ ...page, indexedAt: "" }) !== JSON.stringify({ ...previous, indexedAt: "" })) {
    await chrome.storage.local.set({ [key]: page });
  }
}

async function activeContext(session, windowId) {
  checkSession(session);
  const [tab] = await chrome.tabs.query({ active: true, windowId });
  if (!tab?.url?.startsWith("https://www.coursera.org/")) return null;
  const key = tab.id + ":" + tab.url;
  if (!session.paused && !session.revealed.has(key)) {
    const [revealed] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: revealCourseMaterial });
    checkSession(session);
    if (revealed.result) session.revealed.add(key);
  }
  const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: extractCoursePage });
  checkSession(session);
  const current = await chrome.tabs.get(tab.id);
  if (current.url.split(/[?#]/)[0] !== result.result.url) return null;
  await savePage(result.result, () => checkSession(session));
  return result.result;
}

async function readResource(session, url, windowId) {
  checkSession(session);
  if (session.paused) throw new Error("Loading is paused.");
  if (session.job) throw new Error("Course material is already loading.");
  const job = { cancelled: false };
  session.job = job;
  const check = () => checkRead(session, job);
  try {
    let reader = session.reader;
    if (reader) {
      const tabs = await chrome.tabs.query({});
      check();
      const tab = tabs.find(item => item.id === reader.id);
      if (!tab || tab.active || tab.url?.split(/[?#]/)[0] !== reader.url) {
        session.paused = true;
        throw new Error("Loading stopped because the reading tab was closed or taken over.");
      }
      await chrome.tabs.update(reader.id, { url, active: false });
      reader.url = url;
    } else {
      const tab = await chrome.tabs.create({ url, active: false, windowId });
      reader = { id: tab.id, url };
      session.reader = reader;
    }
    // Capture ownership before checking cancellation during asynchronous tab creation.
    await chrome.storage.session.set({ ["reader:" + session.id]: reader });
    check();
    await chrome.tabs.update(reader.id, { muted: true, autoDiscardable: false });
    check();
    await waitForTab(reader.id, check);
    await chrome.scripting.executeScript({ target: { tabId: reader.id }, func: prepareCoursePage, args: [{ background: true }] });
    check();
    const [result] = await chrome.scripting.executeScript({ target: { tabId: reader.id }, func: extractCoursePage });
    check();
    const page = result.result;
    if (page.url !== url) throw new Error("The source page redirected during loading.");
    if (page.passages.length === 0) throw new Error("No searchable text was available on this page.");
    await savePage(page, check);
    console.info("Course page loaded", { type: page.type, passages: page.passages.length });
    return page;
  } finally {
    session.job = null;
    if (session.closed || session.paused || job.cancelled) await releaseReader(session);
  }
}

async function handleMessage(message) {
  const session = sessions.get(message.sessionId);
  checkSession(session);
  if (message.type === "GET_CONTEXT") return activeContext(session, message.windowId);
  if (message.type === "READ_RESOURCE") return readResource(session, courseUrl(message.url), message.windowId);
  if (message.type === "STOP_LOADING") { await stopRead(session); return null; }
  if (message.type === "RESUME_LOADING") { session.paused = false; return null; }
  if (message.type === "CLOSE_READER") { await releaseReader(session); return null; }
  if (message.type === "OPEN_PASSAGE") {
    const url = courseUrl(message.url);
    const tab = await chrome.tabs.create({ url, active: true });
    if (!Number.isFinite(message.seconds) || message.seconds < 0) return { positioned: false };
    await waitForTab(tab.id);
    const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: seekToPassage, args: [message.seconds] });
    return result.result;
  }
  throw new Error("Unknown extension command.");
}

// Surface errors in the panel instead of silently falling back to sample data.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  handleMessage(message).then(
    result => sendResponse({ ok: true, result }),
    error => { console.warn("Course operation stopped", error.message); sendResponse({ ok: false, error: error.message }); }
  );
  return true;
});
