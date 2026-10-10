// Bundled MiniSearch handles full-text indexing and ranking; matching remains lexical.
import MiniSearch from "../vendor/minisearch.js"; // MiniSearch 7.2.0 (MIT), vendored: MV3 forbids remote code.
const STOP_WORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
  "what", "how", "who", "whom", "which", "when", "where", "why",
  "to", "of", "and", "or", "but", "in", "on", "at", "for", "with", "by", "from", "as",
  "this", "that", "these", "those", "it", "its", "there", "here",
  "i", "me", "my", "we", "us", "our", "you", "your", "he", "his", "she", "her", "they", "them", "their",
  "do", "does", "did", "have", "has", "had", "will", "would", "can", "could", "should", "may", "might", "must",
  "so", "if", "then", "than", "also", "just", "very", "about", "not", "no",
  // Coursera captions sometimes separate contraction endings into standalone words.
  "s", "t", "d", "m", "re", "ve", "ll", "don", "doesn", "didn", "isn", "aren", "wasn", "weren", "won", "wouldn", "couldn", "shouldn"
]);

function wordsIn(text) {
  const words = text.toLowerCase().replace(/’/g, "'").match(/[a-z0-9]+(?:'[a-z]+)?/g) || [];
  // Keep apostrophes attached so week's/it's do not create a searchable "s".
  return words.map(word => word.replace(/'(s|re|ve|ll|d|m|t)$/, ""));
}

export function tokenize(text) {
  const words = wordsIn(text);
  return words.filter(word => !STOP_WORDS.has(word));
}

// Find source offsets so the preview shows the hit, not the paragraph opening.
function phraseOffset(text, query) {
  const words = Array.from(text.matchAll(/[a-z0-9]+(?:['’][a-z]+)?/gi));
  const wanted = wordsIn(query);
  if (wanted.length === 0) return -1;
  for (let start = 0; start <= words.length - wanted.length; start += 1) {
    let matches = true;
    for (let offset = 0; offset < wanted.length; offset += 1) {
      if (wordsIn(words[start + offset][0])[0] !== wanted[offset]) { matches = false; break; }
    }
    if (matches) return words[start].index;
  }
  return -1;
}

function preview(text, query, matchedTerms) {
  let position = phraseOffset(text, query);
  if (position < 0) {
    const terms = new Set(matchedTerms);
    let bestCount = 0;
    const words = Array.from(text.matchAll(/[a-z0-9]+(?:['’][a-z]+)?/gi));
    for (let index = 0; index < words.length; index += 1) {
      if (!terms.has(tokenize(words[index][0])[0])) continue;
      const nearby = new Set();
      for (let next = index; next < words.length && words[next].index < words[index].index + 230; next += 1) {
        const word = tokenize(words[next][0])[0];
        if (terms.has(word)) nearby.add(word);
      }
      if (nearby.size > bestCount) { bestCount = nearby.size; position = words[index].index; }
    }
  }
  let start = Math.max(0, position - 30);
  if (start > 0) {
    const boundary = text.indexOf(" ", start);
    if (boundary >= 0 && boundary <= position) start = boundary + 1;
  }
  let snippet = text.slice(start, start + 280).trim();
  if (start > 0) snippet = "… " + snippet;
  if (start + 280 < text.length) snippet += " …";
  return snippet;
}

// Build once when the corpus changes. Querying never visits Coursera or rebuilds the index.
export function createPassageSearch(passages) {
  const documents = new Map();
  for (const passage of passages) documents.set(passage.id, passage);
  const index = new MiniSearch({
    fields: ["text"],
    tokenize,
    searchOptions: { combineWith: "AND", fuzzy: false }
  });
  // Match the actual passage. Repeating the lecture title on every paragraph
  // made unrelated subtitles look relevant. Title-only entries already store title text.
  index.addAll(Array.from(documents.values()));
  return {
    search(query, scope = "all", allowedIds = null) {
      if (tokenize(query).length === 0) return [];
      const trimmed = query.trim();
      const phraseRequired = /^"[\s\S]+"$/.test(trimmed) || /^“[\s\S]+”$/.test(trimmed);
      const matches = index.search(query, {
        prefix: (term, position, terms) => !phraseRequired && position === terms.length - 1 && term.length >= 3,
        filter: result => {
          const passage = documents.get(result.id);
          return (scope === "all" || passage.course === scope) && (!allowedIds || allowedIds.has(result.id));
        }
      });
      const results = [];
      for (const match of matches) {
        const passage = documents.get(match.id);
        const exactPhrase = phraseOffset(passage.text, query) >= 0;
        if (phraseRequired && !exactPhrase) continue;
        results.push({
          ...passage, score: match.score, exactPhrase, matchedTerms: match.terms,
          snippet: preview(passage.text, query, match.terms),
          timestampKind: passage.timestampKind || "paragraph"
        });
      }
      // Prefer a consecutive phrase, then use MiniSearch's ranking.
      results.sort((first, second) => {
        if (first.exactPhrase !== second.exactPhrase) {
          if (first.exactPhrase) return -1;
          return 1;
        }
        return second.score - first.score;
      });
      return results;
    }
  };
}

const cachedIndexes = new WeakMap();
export function searchPassages(passages, query, scope) {
  if (!cachedIndexes.has(passages)) cachedIndexes.set(passages, createPassageSearch(passages));
  return cachedIndexes.get(passages).search(query, scope);
}
