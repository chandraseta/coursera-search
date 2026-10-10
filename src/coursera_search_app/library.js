// Turn raw chrome.storage.local records into the searchable library.

export const COURSE_KEY_PREFIX = "course:";
export const LECTURE_KEY_PREFIX = "lecture:";

/** Storage key for one lecture's passages, e.g. "lecture:cs-410/BWexZ". */
export function lectureKey(courseSlug, lectureId) {
  return `${LECTURE_KEY_PREFIX}${courseSlug}/${lectureId}`;
}

/**
 * Returns { courses: Map<slug, course>, passages, loadedLectures: Set<lectureKey> }.
 * Module introductions come from the course outline, so they need no extra download.
 */
export function summarizeLibrary(records) {
  const courses = new Map();
  const passages = [];
  const loadedLectures = new Set();
  for (const [key, value] of Object.entries(records)) {
    if (key.startsWith(COURSE_KEY_PREFIX)) courses.set(value.slug, value);
    if (key.startsWith(LECTURE_KEY_PREFIX)) {
      loadedLectures.add(key);
      for (const passage of value.passages) passages.push(passage);
    }
  }
  for (const course of courses.values()) {
    for (const module of course.modules) {
      if (!module.description) continue;
      passages.push({
        id: `${course.slug}/${module.id}#overview`,
        course: course.slug,
        courseName: course.name,
        moduleId: module.id,
        lesson: module.name + " · Overview",
        text: module.description,
        time: "",
        seconds: null,
        url: `https://www.coursera.org/learn/${course.slug}/home/module/${module.number}`,
        kind: "overview"
      });
    }
  }
  return { courses, passages, loadedLectures };
}
