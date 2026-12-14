// Pantry matcher: turns what a student types ("itlog", "egs", "2 cups rice") into an
// ingredient from the dataset. It is a small trained text model, not a generative one:
//   1. Quantity/unit tokens ("cups", "tbsp", "kg", "pcs", "can", "of", ...) are stripped
//      when other words remain, so "2 cups rice" focuses cleanly on "rice".
//   2. Exact normalized names and aliases match immediately with score 1.
//   3. Otherwise text is turned into whole words plus 3-4 letter chunks (character n-grams),
//      weighted by TF-IDF, and compared with cosine similarity against every alias vector.
//   4. The best match is accepted only if its score reaches a threshold tuned on labelled data.

const UNIT_WORDS = new Set([
  "cup", "cups", "tbsp", "tablespoon", "tablespoons", "tsp", "teaspoon", "teaspoons",
  "g", "gram", "grams", "kg", "kilo", "kilos", "ml", "l", "liter", "liters",
  "pc", "pcs", "piece", "pieces", "pack", "packs", "can", "cans", "bottle", "bottles",
  "pouch", "pouches", "head", "heads", "clove", "cloves", "slice", "slices",
  "block", "blocks", "bunch", "bunches", "of",
]);

export function normalize(text) {
  const cleaned = String(text ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const tokens = cleaned.split(" ");
  const content = tokens.filter((t) => !UNIT_WORDS.has(t));
  return (content.length ? content : tokens).join(" ");
}

export function features(text) {
  const counts = new Map();
  const add = (key) => counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const word of normalize(text).split(" ").filter(Boolean)) {
    add(`w:${word}`);
    const padded = ` ${word} `;
    for (let n = 3; n <= 4; n++) {
      for (let i = 0; i + n <= padded.length; i++) add(padded.slice(i, i + n));
    }
  }
  return counts;
}

function vectorize(text, idf) {
  const vector = {};
  let norm = 0;
  for (const [key, count] of features(text)) {
    if (!(key in idf)) continue;
    const weight = (1 + Math.log(count)) * idf[key];
    vector[key] = weight;
    norm += weight * weight;
  }
  norm = Math.sqrt(norm) || 1;
  for (const key in vector) vector[key] /= norm;
  return vector;
}

const dot = (a, b) => {
  let sum = 0;
  for (const key in a) if (key in b) sum += a[key] * b[key];
  return sum;
};

// "Training": learn IDF weights from known names/aliases and record exact normalized lookups.
export function fit(documents) {
  const df = {};
  const exact = {};
  for (const doc of documents) {
    const key = normalize(doc.text);
    if (key && !(key in exact)) exact[key] = doc.ingredient;
    for (const feat of features(doc.text).keys()) df[feat] = (df[feat] ?? 0) + 1;
  }
  const idf = Object.fromEntries(
    Object.entries(df).map(([key, count]) => [key, Math.log((documents.length + 1) / (count + 1)) + 1]),
  );
  const vectors = documents.map((doc) => ({
    ingredient: doc.ingredient,
    vector: Object.fromEntries(
      Object.entries(vectorize(doc.text, idf)).map(([key, value]) => [key, Math.round(value * 1e4) / 1e4]),
    ),
  }));
  return {
    exact,
    idf: Object.fromEntries(Object.entries(idf).map(([k, v]) => [k, Math.round(v * 1e4) / 1e4])),
    vectors,
    threshold: 0.5,
  };
}

// Best ingredient for a text, with its score, ignoring the threshold. Used for tuning.
export function best(model, text) {
  const norm = normalize(text);
  if (norm && model.exact && norm in model.exact) {
    return { ingredient: model.exact[norm], score: 1 };
  }
  const query = vectorize(text, model.idf);
  let top = { ingredient: null, score: 0 };
  for (const doc of model.vectors) {
    const score = dot(query, doc.vector);
    if (score > top.score) top = { ingredient: doc.ingredient, score };
  }
  return top;
}

// The ingredient name, or null if nothing is similar enough.
export function match(model, text) {
  const { ingredient, score } = best(model, text);
  return score >= model.threshold ? { ingredient, score: Math.round(score * 1000) / 1000 } : null;
}
