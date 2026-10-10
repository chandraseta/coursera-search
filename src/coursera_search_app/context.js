// Derive chapter membership from catalog links, including older saved indexes.
export function scopedPassages(library, context, scope) {
  if (!context) return [];
  if (context.type === "dashboard") {
    if (scope === "all") return library.passages;
    return library.passages.filter(passage => passage.course === scope);
  }
  const coursePassages = library.passages.filter(passage => passage.course === context.course);
  if (scope === "course") return coursePassages;
  const urls = new Set([context.url]);
  if (context.moduleUrl) urls.add(context.moduleUrl);
  for (const lecture of context.lectures || []) urls.add(lecture.url);
  for (const page of library.pages) {
    if (page.course !== context.course) continue;
    if (context.moduleUrl && page.url === context.moduleUrl) {
      for (const lecture of page.lectures) urls.add(lecture.url);
    }
  }
  return coursePassages.filter(passage => urls.has(passage.url));
}

export function scopeOptions(context, courses) {
  if (!context) return [];
  if (context.type === "dashboard") {
    const available = new Map(courses);
    for (const [id, name] of context.courses || []) {
      if (!available.has(id)) available.set(id, name);
    }
    return [{ value: "all", label: "All courses" }, ...Array.from(available, ([value, label]) => ({ value, label }))];
  }
  const options = [];
  if (context.moduleUrl || context.type === "lecture") {
    options.push({ value: "chapter", label: "Current chapter · " + (context.moduleName || context.title) });
  }
  options.push({ value: "course", label: "Entire course · " + context.courseName });
  return options;
}

// Scope changes drive automatic loading; there is no separate indexing workflow.
export function resourceQueue(context, scope, pages) {
  if (!context || context.type === "dashboard") return [];
  const queue = new Map();
  const catalogs = [];
  if (context.type === "catalog") catalogs.push(context);
  if (context.moduleUrl && context.moduleUrl !== context.url) queue.set(context.moduleUrl, { url: context.moduleUrl, title: context.moduleName });
  for (const page of pages) {
    if (page.course !== context.course || page.type !== "catalog") continue;
    if (scope === "course" || page.url === context.moduleUrl) catalogs.push(page);
  }
  if (scope === "course") {
    for (const page of [context, ...catalogs]) {
      for (const module of page.modules || []) queue.set(module.url, module);
    }
  }
  for (const page of [context, ...catalogs]) {
    for (const lecture of page.lectures || []) queue.set(lecture.url, lecture);
  }
  queue.delete(context.url);
  for (const page of pages) {
    if (page.type === "lecture" && page.passages.length > 0) queue.delete(page.url);
    if (page.type === "catalog" && page.moduleUrl && page.passages.length > 0) queue.delete(page.url);
  }
  return Array.from(queue.values());
}
