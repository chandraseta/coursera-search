import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const appSourcePath = path.resolve(here, "../web_app/src/coursera_search_app/search.js");
const miniSourcePath = path.resolve(here, "../web_app/src/vendor/minisearch.js");
const asDataUrl = source => "data:text/javascript;base64," + Buffer.from(source).toString("base64");

async function main() {
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  if (!Array.isArray(input.passages) || !Array.isArray(input.queries)) {
    throw new Error("Expected input.passages and input.queries arrays");
  }

  const miniUrl = asDataUrl(fs.readFileSync(miniSourcePath, "utf8"));
  const originalSearch = fs.readFileSync(appSourcePath, "utf8");
  const importPath = "../vendor/minisearch.js";
  if (!originalSearch.includes(`"${importPath}"`)) {
    throw new Error("Original MiniSearch import changed; update this adapter before evaluating");
  }
  const searchSource = originalSearch.replace(`"${importPath}"`, `"${miniUrl}"`);
  const { createPassageSearch } = await import(asDataUrl(searchSource));

  const passages = input.passages.map(p => ({ ...p, id: String(p.id) }));
  const engine = createPassageSearch(passages);
  const answers = {};
  for (const q of input.queries) {
    const limit = Number(q.k ?? input.k ?? 10);
    if (!Number.isInteger(limit) || limit < 1) throw new Error("Invalid top-k");
    const results = engine.search(q.query, q.course ?? "all").slice(0, limit);
    answers[q.id] = results.map(p => ({
      id: String(p.id), course: p.course, lecture_id: p.lecture_id,
      title: p.title, lesson: p.lesson, module: p.module,
      start: p.start, end: p.end, text: p.text,
      score: p.score,
    }));
  }
  process.stdout.write(JSON.stringify(answers));
}

main().catch(error => {
  console.error(error.stack ?? String(error));
  process.exitCode = 1;
});