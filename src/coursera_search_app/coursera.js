// Self-contained functions injected into Coursera tabs by chrome.scripting.
export function extractCoursePage() {
  const match = location.pathname.match(/^\/learn\/([^/]+)(?:\/(home|lecture|supplement)\/)?/);
  if (!match) {
    const courses = new Map();
    for (const link of document.querySelectorAll('a[href*="/learn/"]')) {
      const url = new URL(link.href, location.href);
      const courseMatch = url.pathname.match(/^\/learn\/([^/]+)/);
      if (url.origin !== location.origin || !courseMatch) continue;
      const name = link.textContent.replace(/\s+/g, " ").trim();
      if (name) courses.set(courseMatch[1], name);
    }
    return { type: "dashboard", url: location.origin + location.pathname, courses: Array.from(courses) };
  }
  const course = match[1];
  const pageUrl = location.origin + location.pathname;
  let courseName = course;
  const homeLink = document.querySelector(`a[href^="/learn/${course}/home/"]`);
  const courseHeading = document.querySelector("h2");
  if (match[2] === "lecture" && homeLink) courseName = homeLink.textContent.trim();
  if (match[2] === "home" && courseHeading) courseName = courseHeading.textContent.trim();
  if (courseName === course && document.querySelector("h1")) courseName = document.querySelector("h1").textContent.trim();
  let moduleName = "";
  let moduleUrl = "";
  let lectureRoot = document.querySelector('main, [role="main"]') || document;
  const modules = [];
  for (const link of document.querySelectorAll(`a[href*="/learn/${course}/home/module/"]`)) {
    const url = new URL(link.href, location.href);
    if (!modules.some(item => item.url === url.origin + url.pathname)) {
      modules.push({ url: url.origin + url.pathname, title: link.textContent.replace(/\s+/g, " ").trim() });
    }
  }
  if (/\/home\/module\//.test(location.pathname)) {
    moduleName = document.querySelector('main h2, [role="main"] h2')?.textContent.trim() || "";
    moduleUrl = pageUrl;
  }
  if (match[2] === "lecture") {
    const currentLink = Array.from(document.querySelectorAll('a[href*="/lecture/"]')).find(link => new URL(link.href, location.href).pathname === location.pathname);
    const region = currentLink?.closest('[role="region"][aria-labelledby]');
    if (region) {
      lectureRoot = region;
      const heading = document.getElementById(region.getAttribute("aria-labelledby"));
      moduleName = heading?.textContent.trim() || "";
      // Coursera's outline orders module headers in the same order as home/module/N.
      const headers = Array.from(document.querySelectorAll('h3 button[aria-expanded]'));
      const position = headers.indexOf(heading);
      if (position >= 0) moduleUrl = location.origin + `/learn/${course}/home/module/${position + 1}`;
    } else {
      // Never interpret the entire course outline as the current chapter.
      lectureRoot = document.createElement("div");
    }
  }
  const links = new Map();
  for (const link of lectureRoot.querySelectorAll('a[href*="/lecture/"]')) {
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith(`/learn/${course}/lecture/`)) continue;
    let title = link.textContent.replace(/\s+/g, " ").trim();
    const label = link.getAttribute("aria-label");
    if (label) title = label.replace(/^selected link,\s*/i, "").replace(/^Video,\s*/i, "").replace(/,\s*(Completed|Not started|In progress).*$/i, "");
    links.set(url.origin + url.pathname, { url: url.origin + url.pathname, title });
  }
  const passages = [];
  if (match[2] === "lecture") {
    const lesson = document.querySelector("h1")?.textContent.trim();
    if (!lesson) throw new Error("The lecture has not loaded. Sign in, then try again.");
    for (const paragraph of document.querySelectorAll(".rc-Paragraph")) {
      const cues = paragraph.querySelectorAll("[data-cue-index]");
      if (cues.length === 0) continue;
      const parts = [];
      for (const cue of cues) parts.push(cue.textContent.replace(/\u200b/g, "").trim());
      const text = parts.join(" ").replace(/\s+/g, " ").trim();
      const timeText = paragraph.querySelector("button.timestamp")?.textContent || "";
      const timeMatch = timeText.match(/\d+:\d{2}(?::\d{2})?\s*$/);
      let time = "";
      let seconds = null;
      if (timeMatch) {
        time = timeMatch[0].trim();
        seconds = 0;
        for (const part of time.split(":")) seconds = seconds * 60 + Number(part);
      }
      if (!text) continue;
      passages.push({ id: pageUrl + "#cue-" + cues[0].getAttribute("data-cue-index"), course, courseName, lesson, text, time, seconds, url: pageUrl, kind: "transcript", tags: ["Transcript"] });
    }
    return { url: pageUrl, course, courseName, moduleName, moduleUrl, modules, title: lesson, type: "lecture", passages, lectures: Array.from(links.values()), indexedAt: new Date().toISOString() };
  }
  // Catalog entries are title-only results, never represented as transcripts.
  for (const link of links.values()) {
    passages.push({ id: link.url + "#title", course, courseName, lesson: link.title, text: link.title, time: "", seconds: null, url: link.url, kind: "title", tags: ["Lecture title"] });
  }
  const title = document.querySelector("main h2, [role=main] h2")?.textContent.trim() || document.title;
  // Index the instructor's visible module introduction, not progress or grades.
  // This is page text: keep it separate from lecture titles and transcripts.
  const main = document.querySelector('main, [role="main"]');
  if (main) {
    let overviewIndex = 0;
    for (const introduction of main.querySelectorAll('[data-testid="instructor-note-body"]')) {
      if (introduction.getClientRects().length === 0) continue;
      const text = introduction.innerText.replace(/\s+/g, " ").trim();
      if (!text) continue;
      passages.push({
        id: pageUrl + "#overview-" + overviewIndex,
        course, courseName, lesson: title + " · Overview", text,
        time: "", seconds: null, url: pageUrl, kind: "overview", tags: ["Page overview"]
      });
      overviewIndex += 1;
    }
  }
  return { url: pageUrl, course, courseName, moduleName, moduleUrl, modules, title, type: "catalog", passages, lectures: Array.from(links.values()), indexedAt: new Date().toISOString() };
}

export async function prepareCoursePage(options = {}) {
  const deadline = Date.now() + 40000;
  const lecture = location.pathname.includes("/lecture/");
  let transcriptRequested = false;
  let expanded = false;
  let stableLinks = -1;
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    if (lecture) {
      const video = document.querySelector("video");
      if (video && options.background) video.pause();
      if (document.querySelector(".rc-Paragraph [data-cue-index]")) return;
      const toggle = document.querySelector('[data-testid="item-tool-panel-button-transcript"]');
      if (toggle && toggle.getAttribute("aria-pressed") !== "true" && !transcriptRequested) {
        toggle.click();
        transcriptRequested = true;
      }
    } else {
      // Expand lesson groups only, excluding quizzes and assignments.
      for (const button of document.querySelectorAll('main button[aria-expanded="false"], [role="main"] button[aria-expanded="false"]')) {
        if (/lessons|lectures|videos/i.test(button.textContent)) { button.click(); expanded = true; }
      }
      const count = document.querySelectorAll('a[href*="/lecture/"]').length;
      if (count !== stableLinks) { stableLinks = count; stableSince = Date.now(); }
      if (count > 0 && Date.now() - stableSince > 1600) return;
      if (!expanded && document.querySelector('main, [role="main"]') && Date.now() - stableSince > 4000) return;
    }
    await new Promise(resolve => setTimeout(resolve, 350));
  }
  if (lecture) throw new Error("The transcript did not become available within 40 seconds.");
  throw new Error("The course page did not load. Check your Coursera login and retry.");
}

// Called when the panel follows an active page. Do not pause the user's video.
export function revealCourseMaterial() {
  let revealed = false;
  if (location.pathname.includes("/home/")) {
    for (const button of document.querySelectorAll('main button[aria-expanded="false"], [role="main"] button[aria-expanded="false"]')) {
      if (/lessons|lectures|videos/i.test(button.textContent)) { button.click(); revealed = true; }
    }
    if (document.querySelector('main a[href*="/lecture/"], [role="main"] a[href*="/lecture/"]')) revealed = true;
  }
  if (location.pathname.includes("/lecture/") && !document.querySelector('.rc-Paragraph [data-cue-index]')) {
    const toggle = document.querySelector('[data-testid="item-tool-panel-button-transcript"]');
    if (toggle && toggle.getAttribute("aria-checked") !== "true" && toggle.getAttribute("aria-pressed") !== "true") { toggle.click(); revealed = true; }
  }
  if (document.querySelector('.rc-Paragraph [data-cue-index]')) revealed = true;
  return revealed;
}

export async function seekToPassage(seconds) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const video = document.querySelector("video");
    if (video && video.readyState >= 1) {
      video.pause();
      video.currentTime = seconds;
      return { positioned: true };
    }
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  return { positioned: false };
}
