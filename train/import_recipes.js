// Imports dishes from a public Filipino recipe dataset (joackimagno/FILIPINO_RECIPES_2K on Hugging Face).
//
//   node train/import_recipes.js <recipes.csv> [--apply] [--max=40] [--report] [--only="Dish A|Dish B"]
//   --missing=<file.csv> writes every ingredient phrase that is NOT in data/ingredients.csv, with how many recipes use it.
//   Run it without --apply, read the list, then import the dishes you checked with --only.
//
// What it does for every recipe:
//   1. Reads each ingredient line ("3 lbs. pork hocks cleaned") and splits it into amount, unit and name.
//   2. Uses the TRAINED PANTRY MATCHER (lib/matcher.js) to find the ingredient in data/ingredients.csv.
//   3. Converts the amount into that ingredient's unit (lbs -> grams, cups -> ml, and so on)
//      and divides by the number of servings, so every dish is for ONE person.
//   4. Keeps the recipe only if every important line could be mapped and converted,
//      and the cost per serving (with the PSA/DA prices) is a student-friendly price.
//
// Only ingredient names and amounts are used. The dataset's instruction text is NOT copied,
// because the dataset has no license. The one-line descriptions are written by hand.
// Without --apply nothing is written. Convert the parquet file to CSV first (see README).
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parseCsv } from "../lib/csv.js";
import { best } from "../lib/matcher.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = process.argv[2];
const apply = process.argv.includes("--apply");
const report = process.argv.includes("--report");
const onlyArg = process.argv.find((a) => a.startsWith("--only="));
const only = onlyArg ? new Set(onlyArg.slice(7).split("|").map((n) => n.trim().toLowerCase())) : null;
const missingArg = process.argv.find((a) => a.startsWith("--missing="));
const missingOut = missingArg ? missingArg.slice(10) : null;
const max = Number((process.argv.find((a) => a.startsWith("--max=")) ?? "--max=40").split("=")[1]);
if (!file || file.startsWith("--")) {
  console.error("Usage: node train/import_recipes.js <recipes.csv> [--apply] [--max=40] [--report]");
  process.exit(1);
}

const MIN_MATCH = 0.55;
const MIN_MAIN = 0.7; // meat, fish and vegetables decide the price, so they must match well // stricter than the pantry threshold: a wrong ingredient here would give a wrong price
const COST_RANGE = [15, 95]; // pesos per serving, rice included
const RICE_CUPS = 1.5;

const dataset = JSON.parse(await readFile(path.join(root, "model", "dataset.json"), "utf8"));
const matcher = JSON.parse(await readFile(path.join(root, "model", "matcher.json"), "utf8"));
const INGREDIENTS = dataset.ingredients;

// ---------- reading an ingredient line ----------
const UNIT_WORDS = {
  lb: "lb", lbs: "lb", pound: "lb", pounds: "lb", oz: "oz", ounce: "oz", ounces: "oz",
  kg: "kg", kilo: "kg", kilos: "kg", g: "g", gram: "g", grams: "g",
  cup: "cup", cups: "cup", tbsp: "tbsp", tablespoon: "tbsp", tablespoons: "tbsp",
  tsp: "tsp", teaspoon: "tsp", teaspoons: "tsp", ml: "ml", l: "l", liter: "l", liters: "l",
  piece: "pc", pieces: "pc", pc: "pc", pcs: "pc", clove: "clove", cloves: "clove",
  can: "can", cans: "can", pack: "pack", packs: "pack", packet: "pack", packets: "pack", sachet: "pack",
  slice: "slice", slices: "slice", thumb: "thumb", thumbs: "thumb", head: "head", heads: "head",
  bunch: "bunch", bunches: "bunch", bundle: "bunch", bundles: "bunch", stalk: "stalk", stalks: "stalk",
};

const FRACTIONS = { "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3 };
function parseNumber(text) {
  let total = 0;
  for (const part of text.trim().split(/\s+/)) {
    if (FRACTIONS[part] !== undefined) total += FRACTIONS[part];
    else if (/^\d+\/\d+$/.test(part)) total += Number(part.split("/")[0]) / Number(part.split("/")[1]);
    else if (/^\d+(\.\d+)?$/.test(part)) total += Number(part);
    else return null;
  }
  return total || null;
}

function parseLine(line) {
  const text = line.replace(/\(.*?\)/g, " ").replace(/\s+/g, " ").trim();
  const m = text.match(/^(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?\s*[½¼¾⅓⅔]?|[½¼¾⅓⅔])\s*(?:-\s*\d+(?:\.\d+)?\s*|\s+to\s+\d+\s*)?([a-zA-Z.]+)?\s*(.*)$/);
  if (!m) return null; // "salt to taste", "water as needed": no amount, ignored
  const quantity = parseNumber(m[1]);
  if (!quantity) return null;
  const word = (m[2] ?? "").toLowerCase().replace(/\.$/, "");
  const unit = UNIT_WORDS[word];
  const name = (unit ? m[3] : `${m[2] ?? ""} ${m[3]}`).trim();
  return { quantity, unit: unit ?? "pc", name };
}

const PREP = /\b(chopped|minced|diced|sliced|cut|cubed|washed|cleaned|peeled|crushed|julienned|grated|halved|trimmed|rinsed|drained|boiled|fresh|large|medium|small|whole|thinly|finely|roughly|optional|about|into|bite|sized|pieces|inch|for|frying|sauteing|garnish|cooking|extra|more|divided|hot|cold|ripe|raw)\b/g;
function cleanName(name) {
  return name.split(",")[0].replace(/\bto taste\b.*$/, "").replace(PREP, " ").replace(/\s+/g, " ").trim();
}

// Lines that carry no cost worth counting.
const SKIP = /^(water|ice|ice cubes?|salt|pepper|ground black pepper|black pepper|msg|vetsin|cooking spray|toothpicks?)\b|\bto taste\b|magic sarap|knorr|cube|powder|broth|stock|seasoning/i;
// Lines without an amount that are fine to ignore.
const NO_AMOUNT_OK = /taste|needed|optional|garnish|desired|pinch|dash|sprinkle|handful|for (frying|serving|dusting|greasing|topping|coating|sprinkling|deep)|^(water|oil|cooking oil|salt|pepper)\b/i;
// Ingredients that look like something in our table but are not (beef is not corned beef, and so on).
const WRONG = /\b(sprouts?|togue|starch|gourd|chorizo|bouillon|tulya|talaba|alimango|kambing|itik|tinapa|blossoms?|puso|paste|sauce|lemons?|lemon|jam|juice|crab|oyster|duck|goat|carabeef|ham|bacon|cheese|cream|noodles?|vermicelli|sotanghon|bihon|miki|spinach|lettuce|mushroom)\b/i;
// Phrases that contain a blocked word but really are ingredients we have.
const ALLOW = /\b(soy|fish|patis|toyo|tomato|oyster)\s+sauce\b|sinigang|corn\s*starch|cornstarch|\bupo\b|bottle gourd|bitter gourd|ampalaya|patola|tomato paste/i;

// ---------- converting into the unit of our ingredient table ----------
const G_PER_PC = { Beef: 100, Shrimp: 15, Squid: 100, Mussels: 15, Tulingan: 250, "Chicken liver": 30, "Chicken gizzard": 30, Cucumber: 200, Patola: 250, Upo: 600, "Baguio beans": 8, Radish: 150, Gabi: 100, "Bell pepper": 150, Chili: 5, Celery: 40, Broccoli: 300, Cauliflower: 500, Onion: 80, Tomato: 60, Eggplant: 130, Sayote: 250, Banana: 90, Calamansi: 10, Potato: 150, Carrot: 80, "Sweet potato": 200, "Bitter melon": 250, "String beans": 12, Okra: 15, Cabbage: 700, Squash: 800, Galunggong: 100, Tilapia: 250, Bangus: 400, Chicken: 1200, Ginger: 20, Pechay: 250, Kangkong: 250 };
const G_PER_CUP = { "Tomato sauce": 250, Flour: 120, Cornstarch: 128, Spaghetti: 100, Beef: 150, Shrimp: 150, Squid: 150, Cucumber: 120, "Baguio beans": 100, Radish: 100, Gabi: 130, "Bell pepper": 120, Chili: 100, Celery: 100, Broccoli: 90, Cauliflower: 100, "Chicken liver": 150, "Chicken gizzard": 150, Mussels: 150, Patola: 100, Upo: 100, "Mung beans": 200, "Rolled oats": 90, Macaroni: 110, Cabbage: 70, Pechay: 70, Kangkong: 70, Malunggay: 20 };
const G_PER_BUNCH = 250;
const G_PER_CAN = { "Tomato sauce": 230 };
const G_PER_PACK = { "Tomato sauce": 115 };
const G_PER_TBSP = { Butter: 14, "Oyster sauce": 18, "Peanut butter": 16, Sugar: 12.5 };
const ML_PER = { cup: 240, tbsp: 15, tsp: 5, oz: 29.57, l: 1000, ml: 1, can: 400 };

function convert(quantity, unit, ingredient) {
  const target = INGREDIENTS[ingredient].unit;
  const grams = { lb: 453.6, oz: 28.35, kg: 1000, g: 1 }[unit];
  const gramsPerPc = G_PER_PC[ingredient];
  const gramsPerCup = G_PER_CUP[ingredient] ?? 100;

  switch (target) {
    case "g":
      if (grams) return quantity * grams;
      if (unit === "cup") return quantity * gramsPerCup;
      if (unit === "tbsp") return (quantity * gramsPerCup) / 16;
      if (unit === "tsp") return (quantity * gramsPerCup) / 48;
      if (unit === "thumb") return quantity * 10;
      if (unit === "can" && G_PER_CAN[ingredient]) return quantity * G_PER_CAN[ingredient];
      if (unit === "pack" && G_PER_PACK[ingredient]) return quantity * G_PER_PACK[ingredient];
      if (unit === "stalk" && gramsPerPc) return quantity * gramsPerPc;
      if (unit === "head" && gramsPerPc) return quantity * gramsPerPc;
      if (unit === "bunch") return quantity * G_PER_BUNCH;
      if (unit === "pc" && gramsPerPc) return quantity * gramsPerPc;
      return null;
    case "pc":
      if (unit === "pc") return quantity;
      if (unit === "cup" && ingredient === "Corn") return (quantity * 150) / 250; // cup of kernels -> cobs
      if (grams && gramsPerPc) return (quantity * grams) / gramsPerPc;
      return null;
    case "clove":
      if (unit === "clove" || unit === "pc") return quantity;
      if (unit === "head") return quantity * 10;
      return null;
    case "ml":
      return ML_PER[unit] ? quantity * ML_PER[unit] : null;
    case "tbsp":
      if (grams && G_PER_TBSP[ingredient]) return (quantity * grams) / G_PER_TBSP[ingredient];
      if (unit === "tbsp") return quantity;
      if (unit === "tsp") return quantity / 3;
      if (unit === "cup") return quantity * 16;
      if (unit === "ml") return quantity / 15;
      return null;
    case "tsp":
      if (unit === "tsp") return quantity;
      if (unit === "tbsp") return quantity * 3;
      return null;
    case "cup":
      if (unit === "cup") return ingredient === "Rice" ? quantity * 3 : quantity; // 1 cup raw rice makes about 3 cups cooked
      return null;
    default: // can, pack, slice, ...
      return unit === target || (unit === "pc" && ["can", "pack", "slice"].includes(target)) ? quantity : null;
  }
}

// ---------- go through the recipes ----------
const recipes = parseCsv(await readFile(file, "utf8"));
const stats = { titleMismatch: 0, unparsed: 0, titleSkip: 0, recipes: recipes.length, noServings: 0, unmapped: 0, unconvertible: 0, costOut: 0, tooFew: 0, duplicate: 0, kept: 0 };
const unmappedPhrases = new Map();
const mappings = new Map();
const existing = parseCsv(await readFile(path.join(root, "data", "dishes.csv"), "utf8"));
const seen = new Set(existing.map((d) => d.name.toLowerCase()));
const candidates = [];

const allMissing = new Map(); // phrase -> Set of recipe names
if (missingOut) {
  for (const recipe of recipes) {
    for (const raw of recipe.ingredients.split("|")) {
      const line = raw.trim();
      if (!line || SKIP.test(line)) continue;
      const parsed = parseLine(line);
      const name = parsed ? cleanName(parsed.name) : "";
      if (!name || SKIP.test(name)) continue;
      const blocked = WRONG.test(name) && !ALLOW.test(name);
      const found = blocked ? { ingredient: null, score: 0 } : best(matcher, name);
      if (!found.ingredient || found.score < MIN_MATCH) {
        const key = name.toLowerCase();
        if (!allMissing.has(key)) allMissing.set(key, new Set());
        allMissing.get(key).add(recipe.recipe_name);
      }
    }
  }
  const q = (v) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
  const out = ["phrase,recipes", ...[...allMissing].sort((a, b) => b[1].size - a[1].size).map(([k, v]) => `${q(k)},${v.size}`)].join("\n") + "\n";
  await writeFile(missingOut, out);
  await writeFile(missingOut.replace(/\.csv$/, "") + ".json", JSON.stringify(Object.fromEntries([...allMissing].map(([k, v]) => [k, [...v]]))));
  console.log(`Wrote ${allMissing.size} missing phrases to ${missingOut}`);
}

for (const recipe of recipes) {
  const servings = Number(recipe.servings);
  if (!(servings >= 1 && servings <= 12)) { stats.noServings++; continue; }

  if (/\b(crab|oyster|tulya|talaba|alimango|kambing|itik|duck|goat|carabeef|bacon|bulalo|kare|tinapa|sotanghon|pancit|bihon|cake|pie|bread|mushroom|curry|cookies?|pizza|brownies?|cupcakes?|pastry|dessert)\b/i.test(recipe.recipe_name)) { stats.titleSkip++; continue; }
  const items = new Map();
  let reason = null;
  for (const raw of recipe.ingredients.split("|")) {
    const line = raw.trim();
    if (!line || SKIP.test(line)) continue;
    const parsed = parseLine(line);
    if (!parsed) {
      if (!NO_AMOUNT_OK.test(line)) reason = reason ?? "unparsed"; // a real ingredient with no readable amount: do not guess
      continue;
    }
    const name = cleanName(parsed.name);
    if (!name || SKIP.test(name)) continue;

    const blocked = WRONG.test(name) && !ALLOW.test(name);
    const found = blocked ? { ingredient: null, score: 0 } : best(matcher, name);
    const main = found.ingredient && ["protein", "vegetable", "fruit"].includes(INGREDIENTS[found.ingredient].group);
    if (!found.ingredient || found.score < (main ? MIN_MAIN : MIN_MATCH)) {
      unmappedPhrases.set(name, (unmappedPhrases.get(name) ?? 0) + 1);
      reason = reason ?? "unmapped";
      continue;
    }
    mappings.set(name, `${found.ingredient} (${found.score.toFixed(2)})`);
    const amount = convert(parsed.quantity, parsed.unit, found.ingredient);
    if (amount === null) { reason = reason ?? "unconvertible"; continue; }
    items.set(found.ingredient, (items.get(found.ingredient) ?? 0) + amount / servings);
  }
  if (reason) { stats[reason]++; continue; }
  if (items.size < 3) { stats.tooFew++; continue; }
  // A dish named after an ingredient must contain it (guards against a lost or mismatched main ingredient).
  const NAMED = [[/pork|lechon|liempo|baboy|humba|estofado/i, ["Pork", "Ground pork"]], [/chicken|manok|tinola|arroz caldo/i, ["Chicken"]], [/bangus/i, ["Bangus"]], [/tilapia/i, ["Tilapia"]], [/galunggong/i, ["Galunggong"]], [/tuyo/i, ["Tuyo"]], [/tofu|tokwa/i, ["Tofu"]], [/\begg|itlog/i, ["Eggs"]], [/sitaw/i, ["String beans"]], [/okra/i, ["Okra"]], [/ampalaya/i, ["Bitter melon"]], [/kangkong/i, ["Kangkong"]], [/pechay|bok choy/i, ["Pechay"]], [/talong|eggplant/i, ["Eggplant"]], [/monggo/i, ["Mung beans"]], [/sayote/i, ["Sayote"]], [/kalabasa/i, ["Squash"]], [/kamatis/i, ["Tomato"]], [/beef|baka|bistek|tapa\b/i, ["Beef"]], [/shrimp|hipon|sugpo/i, ["Shrimp"]], [/squid|pusit|calamari/i, ["Squid"]], [/tahong|mussel/i, ["Mussels"]], [/tulingan/i, ["Tulingan"]], [/\bupo\b/i, ["Upo"]], [/patola/i, ["Patola"]], [/atay|liver/i, ["Chicken liver"]], [/balun|gizzard/i, ["Chicken gizzard"]], [/gabi/i, ["Gabi"]], [/cauliflower/i, ["Cauliflower"]], [/broccoli/i, ["Broccoli"]]];
  if (NAMED.some(([pattern, needed]) => pattern.test(recipe.recipe_name) && !needed.some((n) => items.has(n)))) { stats.titleMismatch++; continue; }

  // The recipes list only the dish, so add rice for lunch and dinner like our hand-written dishes.
  const title = recipe.recipe_name.replace(/\s*\(.*?\)\s*/g, " ").replace(/\s*-\s*paano.*$/i, "").replace(/\b(recipe|authentic|filipino|tasty|easy)\b/gi, " ").replace(/\s+/g, " ").trim();
  const breakfast = /silog|tapa|tocino|longganisa|champorado|lugaw|arroz caldo|goto|tortang|omelet|sinangag|oatmeal|\begg/i.test(title);
  if (!breakfast && !items.has("Rice")) items.set("Rice", RICE_CUPS);

  const round = (n) => (n >= 10 ? Math.round(n) : n >= 1 ? Math.round(n * 4) / 4 : Math.round(n * 20) / 20);
  const list = [...items].map(([ingredient, q]) => [ingredient, round(q)]).filter(([, q]) => q > 0);
  const cost = list.reduce((sum, [ingredient, q]) => sum + INGREDIENTS[ingredient].price * q, 0);
  if (cost < COST_RANGE[0] || cost > COST_RANGE[1]) { stats.costOut++; continue; }
  if (seen.has(title.toLowerCase())) { stats.duplicate++; continue; }
  seen.add(title.toLowerCase());

  const mains = list.filter(([i]) => ["protein", "vegetable", "fruit"].includes(INGREDIENTS[i].group)).map(([i]) => i.toLowerCase());
  candidates.push({
    name: title,
    meals: breakfast ? "breakfast;lunch" : "lunch;dinner",
    description: `TODO write a one-line description in your own words. Main ingredients: ${mains.join(", ") || "see list"}.`, // the dataset's instruction text is not copied
    items: list.map(([i, q]) => `${i}:${q}`).join("|"),
    source: "FILIPINO_RECIPES_2K (joackimagno), scaled to 1 serving",
    cost,
  });
  stats.kept++;
}

// Keep the best spread: sort by how well-known the main protein is, then take every n-th one so one ingredient does not dominate.
candidates.sort((a, b) => a.cost - b.cost);
const step = Math.max(1, Math.floor(candidates.length / max));
const chosen = only ? candidates.filter((d) => only.has(d.name.toLowerCase())) : candidates.filter((_, i) => i % step === 0).slice(0, max);

console.log("Recipes read:", stats.recipes);
console.log(`  dropped: title names an ingredient we do not have ${stats.titleSkip}, no usable servings ${stats.noServings}, an ingredient could not be matched ${stats.unmapped}, an ingredient line could not be read ${stats.unparsed}, dish name not backed by its ingredient ${stats.titleMismatch}, could not convert an amount ${stats.unconvertible}, too few ingredients ${stats.tooFew}, cost outside ₱${COST_RANGE.join("-")} ${stats.costOut}, duplicate name ${stats.duplicate}`);
console.log(`  usable: ${stats.kept}   chosen: ${chosen.length}`);
if (report) {
  console.log("\nMost common unmatched ingredient phrases:");
  for (const [phrase, n] of [...unmappedPhrases].sort((a, b) => b[1] - a[1]).slice(0, 60)) console.log(`  ${String(n).padStart(4)}  ${phrase}`);
  console.log("\nSample of matches (phrase -> ingredient):");
  for (const [phrase, hit] of [...mappings].slice(0, 60)) console.log(`  ${phrase.padEnd(34)} -> ${hit}`);
}
console.log("\nChosen dishes:");
for (const d of chosen) console.log(`  ₱${d.cost.toFixed(0).padStart(3)}  ${d.meals.padEnd(15)} ${d.name}  [${d.items}]`);

if (apply) {
  const quote = (v) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
  const columns = ["name", "meals", "description", "items", "source"];
  const rows = [...existing.map((d) => ({ ...d, source: d.source || "hand-written" })), ...chosen];
  const csv = [columns.join(","), ...rows.map((r) => columns.map((c) => quote(String(r[c] ?? ""))).join(","))].join("\n") + "\n";
  await writeFile(path.join(root, "data", "dishes.csv"), csv);
  console.log(`\nAdded ${chosen.length} dishes to data/dishes.csv. Now run: npm run train`);
}
