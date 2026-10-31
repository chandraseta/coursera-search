// Pure logic: where the user is on Coursera, which passages a scope covers, and what still needs loading.
import { lectureKey } from "./library.js";

/**
 * Read the active tab URL.
 * Returns null outside Coursera, { type: "dashboard" } on non-course pages,
 * or { type: "course", slug, itemId, moduleNumber } inside a course.
 */
export function parseCourseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.origin !== "https://www.coursera.org") return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] !== "learn" || !parts[1]) return { type: "dashboard" };
  const location = { type: "course", slug: parts[1], itemId: "", moduleNumber: 0 };
  // /learn/<slug>/home/module/<N>
  if (parts[2] === "home" && parts[3] === "module") location.moduleNumber = Number(parts[4]) || 0;
  // /learn/<slug>/<lecture|supplement|quiz|...>/<itemId>/<item-slug>
  if (parts[2] && parts[2] !== "home" && parts[3]) location.itemId = parts[3];
  return location;
}

/** The module the user is looking at, or "" when the page belongs to no single module. */
export function currentModuleId(location, course) {
  if (!location || location.type !== "course" || !course) return "";
  if (location.moduleNumber > 0) {
    const module = course.modules[location.moduleNumber - 1];
    if (module) return module.id;
  }
  if (location.itemId && course.itemModules[location.itemId]) return course.itemModules[location.itemId];
  return "";
}

export function scopeOptions(location, course, moduleId, courses) {
  if (!location) return [];
  if (location.type === "dashboard") {
    const options = [{ value: "all", label: "All loaded courses" }];
    for (const loadedCourse of courses.values()) options.push({ value: loadedCourse.slug, label: loadedCourse.name });
    return options;
  }
  if (!course) return [];
  const options = [];
  const module = course.modules.find(item => item.id === moduleId);
  if (module) options.push({ value: "chapter", label: "Current chapter · " + module.name });
  options.push({ value: "course", label: "Entire course · " + course.name });
  return options;
}

export function scopedPassages(passages, location, moduleId, scope) {
  if (!location) return [];
  if (location.type === "dashboard") {
    if (scope === "all") return passages;
    return passages.filter(passage => passage.course === scope);
  }
  const coursePassages = passages.filter(passage => passage.course === location.slug);
  if (scope !== "chapter") return coursePassages;
  return coursePassages.filter(passage => passage.moduleId === moduleId);
}

/**
 * Lecture item ids a scope covers, for the search server's filter.
 * Returns null for "all loaded courses", which the server reads as its whole index.
 */
export function scopeLectureIds(location, course, moduleId, scope, courses) {
  if (!location) return [];
  let modules;
  if (location.type === "dashboard") {
    if (scope === "all") return null;
    modules = courses.get(scope)?.modules || [];
  } else {
    if (!course) return [];
    modules = course.modules;
    if (scope === "chapter") modules = modules.filter(module => module.id === moduleId);
  }
  const ids = [];
  for (const module of modules) {
    for (const lecture of module.lectures) ids.push(lecture.id);
  }
  return ids;
}

/** Map every known lecture item id to its name and link in the course the user opened. */
export function lectureDirectory(courses) {
  const lectures = new Map();
  for (const course of courses.values()) {
    for (const module of course.modules) {
      for (const lecture of module.lectures) {
        lectures.set(lecture.id, { name: lecture.name, url: lecture.url, courseSlug: course.slug, courseName: course.name });
      }
    }
  }
  return lectures;
}

/**
 * Lectures whose transcripts are not saved yet, current chapter first.
 * Returns [{ module, lecture }]; lectures in `failed` wait for an explicit retry.
 */
export function missingLectures(course, moduleId, loadedLectures, failed) {
  const current = [];
  const others = [];
  for (const module of course.modules) {
    for (const lecture of module.lectures) {
      if (loadedLectures.has(lectureKey(course.slug, lecture.id)) || failed.has(lecture.id)) continue;
      if (module.id === moduleId) current.push({ module, lecture });
      else others.push({ module, lecture });
    }
  }
  return current.concat(others);
}
