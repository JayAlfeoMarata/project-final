// Training script:  npm run train
//
// 1. Reads the CSV files in data/ and checks them for mistakes.
// 2. Writes model/dataset.json (what the planner reads at run time).
// 3. Fits the pantry matcher (feature weights learned from the ingredient names),
//    tunes its acceptance threshold on labelled examples and measures accuracy on
//    examples it was not tuned on.
// 4. Writes model/matcher.json.
//
// Run it again every time you change a CSV file.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parseCsv } from "../lib/csv.js";
import { fit, best, normalize } from "../lib/matcher.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = async (file) => parseCsv(await readFile(path.join(root, "data", file), "utf8"));

const CATEGORIES = ["Rice & grains", "Meat & fish", "Eggs & dairy", "Vegetables & fruit", "Pantry & seasonings", "Other"];
const GROUPS = ["staple", "protein", "vegetable", "fruit", "other"];
const MEALS = ["breakfast", "lunch", "dinner"];

// ---------- 1. load and check the data ----------
const problems = [];
const check = (condition, message) => condition || problems.push(message);

const ingredients = {};
for (const row of await read("ingredients.csv")) {
  const price = Number(row.price);
  check(row.name, "An ingredient has no name.");
  check(!(row.name in ingredients), `Duplicate ingredient: ${row.name}`);
  check(price > 0, `${row.name}: price must be a number above 0.`);
  check(row.unit, `${row.name}: missing unit.`);
  check(CATEGORIES.includes(row.category), `${row.name}: category must be one of ${CATEGORIES.join(", ")}.`);
  check(GROUPS.includes(row.group), `${row.name}: group must be one of ${GROUPS.join(", ")}.`);
  const pack = row.pack_price
    ? { label: row.pack_label, amount: Number(row.pack_amount), price: Number(row.pack_price) }
    : null;
  if (pack) check(pack.label && pack.amount > 0 && pack.price > 0, `${row.name}: pack_label, pack_amount and pack_price must all be filled in.`);
  ingredients[row.name] = {
    unit: row.unit,
    price,
    pack,
    category: row.category,
    group: row.group,
    aliases: row.aliases ? row.aliases.split(";").map((a) => a.trim()).filter(Boolean) : [],
  };
}

const dishes = [];
for (const row of await read("dishes.csv")) {
  const meals = row.meals.split(";").map((m) => m.trim());
  const items = row.items.split("|").map((part) => {
    const [name, quantity] = part.split(":");
    return { ingredient: name.trim(), quantity: Number(quantity) };
  });
  check(meals.length > 0 && meals.every((m) => MEALS.includes(m)), `${row.name}: meals must be breakfast, lunch or dinner.`);
  check(items.length > 0, `${row.name}: no ingredients.`);
  for (const item of items) {
    check(item.ingredient in ingredients, `${row.name}: unknown ingredient "${item.ingredient}".`);
    check(item.quantity > 0, `${row.name}: quantity of ${item.ingredient} must be above 0.`);
  }
  check(!dishes.some((d) => d.name === row.name), `Duplicate dish: ${row.name}`);
  dishes.push({ name: row.name, meals, description: row.description, items });
}
for (const meal of MEALS) check(dishes.some((d) => d.meals.includes(meal)), `No dishes for ${meal}.`);

const labels = (await read("pantry_labels.csv")).filter((r) => r.text);
for (const row of labels) {
  check(row.label === "NONE" || row.label in ingredients, `pantry_labels.csv: "${row.text}" points to unknown ingredient "${row.label}".`);
}

if (problems.length) {
  console.error(`Data problems (${problems.length}):\n- ${problems.join("\n- ")}`);
  process.exit(1);
}

// ---------- 2. fit the matcher ----------
const documents = Object.entries(ingredients).flatMap(([name, info]) =>
  [name, ...info.aliases].map((text) => ({ ingredient: name, text })),
);
const known = new Set(documents.map((d) => normalize(d.text)));
const model = fit(documents);

// Deterministic split so results do not change between runs: 60% tune the threshold, 40% test it.
const hash = (text) => [...text].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
const groupKey = (r) => (r.label === "NONE" ? `NONE:${normalize(r.text)}` : r.label);
const tuneSet = labels.filter((r) => hash(groupKey(r)) % 10 < 6);
const testSet = labels.filter((r) => hash(groupKey(r)) % 10 >= 6);

const scored = (set) => set.map((r) => ({ ...r, ...best(model, r.text) }));
const correct = (r, threshold) =>
  r.label === "NONE" ? r.score < threshold : r.score >= threshold && r.ingredient === r.label;
const accuracy = (rows, threshold) => (rows.length ? rows.filter((r) => correct(r, threshold)).length / rows.length : 0);

const tuneRows = scored(tuneSet);
let top = -1;
let winners = [];
for (let t = 0.1; t <= 0.95; t += 0.01) {
  const threshold = Math.round(t * 100) / 100;
  const acc = accuracy(tuneRows, threshold);
  if (acc > top + 1e-9) [top, winners] = [acc, [threshold]];
  else if (Math.abs(acc - top) < 1e-9) winners.push(threshold);
}
model.threshold = winners[Math.floor(winners.length / 2)]; // middle of the best range, not an edge

// ---------- 3. measure ----------
const testRows = scored(testSet);
const unseen = testRows.filter((r) => r.label === "NONE" || !known.has(normalize(r.text)));
const positives = testRows.filter((r) => r.label !== "NONE");
const negatives = testRows.filter((r) => r.label === "NONE");

// Extra robustness check: take names and aliases, damage them with one random typo, see if they still match.
let seed = 12345;
const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const typo = (word) => {
  const i = Math.floor(random() * word.length);
  const op = Math.floor(random() * 3);
  if (op === 0) return word.slice(0, i) + word.slice(i + 1); // missing letter
  if (op === 1) return word.slice(0, i) + word[i] + word.slice(i); // doubled letter
  const j = Math.min(i, word.length - 2);
  return word.slice(0, j) + word[j + 1] + word[j] + word.slice(j + 2); // swapped letters
};
const typoRows = documents.filter((d) => d.text.length >= 5).map((d) => ({ label: d.ingredient, ...best(model, typo(d.text)) }));
const typoAcc = accuracy(typoRows, model.threshold);

const pct = (x) => `${(x * 100).toFixed(1)}%`;
const metrics = {
  threshold: model.threshold,
  tuneExamples: tuneRows.length,
  tuneAccuracy: Math.round(top * 1000) / 1000,
  testExamples: testRows.length,
  testAccuracy: Math.round(accuracy(testRows, model.threshold) * 1000) / 1000,
  testUnseenExamples: unseen.length,
  testUnseenAccuracy: Math.round(accuracy(unseen, model.threshold) * 1000) / 1000,
  testIngredientRecall: Math.round(accuracy(positives, model.threshold) * 1000) / 1000,
  testRejectionRate: Math.round(accuracy(negatives, model.threshold) * 1000) / 1000,
  typoExamples: typoRows.length,
  typoAccuracy: Math.round(typoAcc * 1000) / 1000,
};
model.metrics = metrics;

// ---------- 4. save ----------
await mkdir(path.join(root, "model"), { recursive: true });
await writeFile(path.join(root, "model", "dataset.json"), JSON.stringify({ ingredients, dishes }, null, 1) + "\n");
await writeFile(path.join(root, "model", "matcher.json"), JSON.stringify(model) + "\n");

console.log(`Dataset: ${Object.keys(ingredients).length} ingredients, ${dishes.length} dishes, ${labels.length} labelled pantry examples`);
console.log(`Matcher: ${documents.length} known names, ${Object.keys(model.idf).length} features, threshold ${model.threshold}`);
console.log(`  tuning set (${metrics.tuneExamples}):            ${pct(metrics.tuneAccuracy)} correct`);
console.log(`  held-out test (${metrics.testExamples}):          ${pct(metrics.testAccuracy)} correct`);
console.log(`  held-out, unseen spellings (${metrics.testUnseenExamples}): ${pct(metrics.testUnseenAccuracy)} correct`);
console.log(`  recognises real ingredients:      ${pct(metrics.testIngredientRecall)}`);
console.log(`  rejects non-ingredients:          ${pct(metrics.testRejectionRate)}`);
console.log(`  one random typo (${metrics.typoExamples}):          ${pct(metrics.typoAccuracy)} correct`);

const misses = testRows.filter((r) => !correct(r, model.threshold));
if (misses.length) {
  console.log("\nHeld-out mistakes:");
  for (const r of misses) console.log(`  "${r.text}" expected ${r.label}, model said ${r.ingredient} (${r.score.toFixed(2)})`);
}
