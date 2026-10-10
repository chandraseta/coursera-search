// Everything that talks to Coursera: its internal JSON APIs, WebVTT parsing and the player seek helper.
// These endpoints are undocumented; when Coursera changes them, this is the only file to update.

// ---------- Constants ----------
const ORIGIN = "https://www.coursera.org";
// Close a passage at the first sentence end after this many characters...
const PASSAGE_TARGET_LENGTH = 250;
// ...or force a break here when the speaker never ends a sentence.
const PASSAGE_MAX_LENGTH = 500;
const SENTENCE_END = /[.!?]["')\]]?$/;
// Non-speech cues such as [SOUND] or [MUSIC] carry no searchable content.
const SOUND_TAG = /\[[A-Z ]+\]/g;
const TRANSCRIPT_LANGUAGE = "en";

async function getJson(path, parameters) {
  const url = new URL(path, ORIGIN);
  url.search = new URLSearchParams(parameters).toString();
  const response = await fetch(url, { credentials: "include" });
  if (!response.ok) throw new Error(`Coursera returned ${response.status} for ${url.pathname}`);
  return response.json();
}

/**
 * Read a course's name and outline.
 * Returns { slug, id, name, modules: [{ id, number, name, description, lectures }], itemModules }.
 * `itemModules` maps every item id (lectures, readings, quizzes) to its module id.
 */
export async function fetchCourse(slug) {
  const courseData = await getJson("/api/onDemandCourses.v1", { q: "slug", slug, fields: "name,slug" });
  const courseInfo = courseData.elements[0];
  if (!courseInfo) throw new Error(`Course "${slug}" was not found. Check your Coursera login.`);
  const materials = await getJson("/api/onDemandCourseMaterials.v2/", {
    q: "slug",
    slug,
    includes: "modules,items",
    fields: "moduleIds,onDemandCourseMaterialModules.v1(name,description),onDemandCourseMaterialItems.v2(name,slug,contentSummary,moduleId)"
  });

  // moduleIds is ordered the same way as the /home/module/N pages.
  const moduleDetails = new Map();
  for (const module of materials.linked["onDemandCourseMaterialModules.v1"]) moduleDetails.set(module.id, module);
  const modules = [];
  const modulesById = new Map();
  for (const [index, moduleId] of materials.elements[0].moduleIds.entries()) {
    const details = moduleDetails.get(moduleId);
    const module = { id: moduleId, number: index + 1, name: details.name, description: details.description || "", lectures: [] };
    modules.push(module);
    modulesById.set(moduleId, module);
  }

  const itemModules = {};
  for (const item of materials.linked["onDemandCourseMaterialItems.v2"]) {
    itemModules[item.id] = item.moduleId;
    if (item.contentSummary?.typeName !== "lecture") continue;
    const module = modulesById.get(item.moduleId);
    if (!module) continue;
    module.lectures.push({ id: item.id, name: item.name, url: `${ORIGIN}/learn/${slug}/lecture/${item.id}/${item.slug}` });
  }

  console.info("Course outline fetched", { slug, modules: modules.length });
  return { slug, id: courseInfo.id, name: courseInfo.name, modules, itemModules, fetchedAt: new Date().toISOString() };
}

/** Convert "00:01:02.345" (or "01:02.345") to whole seconds. */
function parseTimestamp(value) {
  let seconds = 0;
  for (const part of value.split(":")) seconds = seconds * 60 + Number(part);
  return Math.floor(seconds);
}

/** Display seconds as m:ss or h:mm:ss, matching Coursera's transcript labels. */
export function formatTime(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`;
  return `${minutes}:${seconds}`;
}

/** Parse WebVTT text into [{ seconds, text }], skipping non-speech cues. */
export function parseVtt(vttText) {
  const cues = [];
  for (const block of vttText.replace(/\r/g, "").split(/\n{2,}/)) {
    const lines = block.split("\n");
    const timingIndex = lines.findIndex(line => line.includes("-->"));
    if (timingIndex < 0) continue;
    const start = lines[timingIndex].split("-->")[0].trim();
    const text = lines.slice(timingIndex + 1).join(" ").replace(SOUND_TAG, "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    cues.push({ seconds: parseTimestamp(start), text });
  }
  return cues;
}

/**
 * Merge short cues into searchable passages of a few sentences.
 * Each passage starts at a cue boundary, so its timestamp is the start of its first sentence.
 */
export function groupCues(cues) {
  const groups = [];
  let current = null;
  for (const cue of cues) {
    if (!current) current = { seconds: cue.seconds, text: cue.text };
    else current.text += " " + cue.text;
    const longEnough = current.text.length >= PASSAGE_TARGET_LENGTH && SENTENCE_END.test(current.text);
    if (longEnough || current.text.length >= PASSAGE_MAX_LENGTH) {
      groups.push(current);
      current = null;
    }
  }
  if (current) groups.push(current);
  return groups;
}

/**
 * Download one lecture's English transcript and turn it into search passages.
 * A lecture without an English transcript returns an empty list.
 */
export async function fetchTranscript(course, module, lecture) {
  const data = await getJson(`/api/onDemandLectureVideos.v1/${course.id}~${lecture.id}`, {
    includes: "video",
    fields: "onDemandVideos.v1(subtitlesVtt)"
  });
  const videos = data.linked?.["onDemandVideos.v1"] || [];
  const vttPath = videos[0]?.subtitlesVtt?.[TRANSCRIPT_LANGUAGE];
  if (!vttPath) {
    console.info("No English transcript", { lecture: lecture.name });
    return [];
  }
  const response = await fetch(new URL(vttPath, ORIGIN), { credentials: "include" });
  if (!response.ok) throw new Error(`Transcript download returned ${response.status}`);

  const passages = [];
  for (const [index, group] of groupCues(parseVtt(await response.text())).entries()) {
    passages.push({
      id: `${lecture.url}#p${index}`,
      course: course.slug,
      courseName: course.name,
      moduleId: module.id,
      lesson: lecture.name,
      text: group.text,
      time: formatTime(group.seconds),
      seconds: group.seconds,
      url: lecture.url,
      kind: "transcript"
    });
  }
  return passages;
}

// Injected into a freshly opened lecture tab by chrome.scripting; must stay self-contained.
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
