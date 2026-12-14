// Updates data/ingredients.csv with real prices from the PSA OpenSTAT retail price tables.
//
//   node train/update_prices.js <folder with the downloaded PSA CSV files> [--dry]
//
// For every row in data/price_mapping.csv it
//   1. finds the commodity: in the PSA tables (NCR first, the Philippines average if NCR is blank),
//      or in data/da_prices.csv when the mapping row says source = da,
//   2. averages the months in MONTHS (so one odd month does not move a price),
//   3. multiplies by the conversion factor (for example pesos per kg -> pesos per gram),
//   4. writes the new price and a source note into ingredients.csv.
// It also saves the raw numbers it used in data/psa_prices_used.csv so they can be checked.
// Rows with source = suki use data/suki_prices.csv (run train/extract_suki.js first).
// Ingredients that are not in the mapping keep their price and their "estimate" label.
// Afterwards run "npm run train" to rebuild the model files.
import { readFile, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parseCsv } from "../lib/csv.js";

const MONTHS = ["2026 September", "2026 October", "2026 November"];
const PERIOD_LABEL = "Sep-Nov 2026 average";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const folder = process.argv[2];
const dry = process.argv.includes("--dry");
const areaArg = process.argv.find((a) => a.startsWith("--area="));
const targetArea = areaArg ? areaArg.slice(7).trim() : "NCR";
if (!folder || folder.startsWith("--")) {
  console.error("Usage: node train/update_prices.js <folder with PSA CSV files> [--dry]");
  process.exit(1);
}

// ---------- read every PSA file: commodity -> { NCR: [values], PH: [values] } ----------
const prices = new Map();
for (const file of (await readdir(folder)).filter((f) => f.toLowerCase().endsWith(".csv"))) {
  const text = await readFile(path.join(folder, file), "utf8");
  const body = text.replace(/^﻿/, "").split(/\r?\n/).slice(1).join("\n"); // first line is a title
  for (const row of parseCsv(body)) {
    const geo = row.Geolocation ?? "";
    const cleanGeo = geo.replace(/^\.+/, "").trim().toLowerCase();
    const area = cleanGeo.startsWith(targetArea.toLowerCase()) ? "NCR" : cleanGeo === "philippines" ? "PH" : null;
    if (!area) continue;
    const values = MONTHS.map((m) => Number(row[m])).map((v) => (Number.isFinite(v) && v > 0 ? v : null));
    const entry = prices.get(row.Commodity) ?? {};
    entry[area] = values;
    prices.set(row.Commodity, entry);
  }
}

// Second source: the DA price monitoring report (data/da_prices.csv), used where PSA has no NCR price or no table.
const daRows = parseCsv(await readFile(path.join(root, "data", "da_prices.csv"), "utf8"));
const daLookup = (name) => {
  const row = daRows.find((r) => r.commodity === name);
  return row ? { area: "DA", price: Number(row.average), date: row.date } : null;
};

// Third source: SukiGrocer prices from the AnoMura catalog (data/suki_prices.csv, made by train/extract_suki.js).
const sukiRows = await readFile(path.join(root, "data", "suki_prices.csv"), "utf8").then(parseCsv, () => []);
const sukiLookup = (name) => {
  const row = sukiRows.find((r) => r.commodity === name);
  if (!row) return null;
  const pack = name.startsWith("pack:");
  const price = Number(pack ? row.pack_price : row.per_kg_or_l);
  return { area: "SUKI", price, date: row.date, inStock: row.in_stock === "yes", pack, per: row.per };
};

const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const round = (n) => Number(n.toPrecision(3));

// Price of one commodity: NCR if at least 2 of the months exist, otherwise the national average.
function lookup(commodity) {
  const entry = prices.get(commodity);
  if (!entry) return null;
  for (const area of ["NCR", "PH"]) {
    const found = (entry[area] ?? []).filter((v) => v !== null);
    if (found.length >= 2) return { area, price: mean(found), months: found.length, values: entry[area] };
  }
  return null;
}

// ---------- compute new prices ----------
const mapping = parseCsv(await readFile(path.join(root, "data", "price_mapping.csv"), "utf8"));
const ingredientsPath = path.join(root, "data", "ingredients.csv");
const ingredients = parseCsv(await readFile(ingredientsPath, "utf8"));
const byName = new Map(ingredients.map((r) => [r.name, r]));

const used = [];
const report = [];
for (const m of mapping) {
  const row = byName.get(m.ingredient);
  if (!row) throw new Error(`price_mapping.csv: unknown ingredient "${m.ingredient}"`);
  const names = m.commodities.split("|").map((c) => c.trim());
  const found = names.map((n) => ({ name: n, ...(m.source === "da" ? daLookup(n) : m.source === "suki" ? sukiLookup(n) : lookup(n)) })).filter((f) => f.price);

  if (found.length === 0) {
    report.push(`  keep estimate  ${m.ingredient.padEnd(14)} (no PSA price for ${names.join(" | ")})`);
    continue;
  }
  const perKg = mean(found.map((f) => f.price));
  const areas = [...new Set(found.map((f) => (f.area === "NCR" ? "NCR" : f.area === "DA" ? "DA NCR average" : f.area === "SUKI" ? "SukiGrocer" : "Philippines average")))].join(" + ");
  const fromDa = found[0].area === "DA";
  const fromSuki = found[0].area === "SUKI";
  const newPrice = round(perKg * Number(m.factor));
  const labels = found.map((f) => f.name.replace(/^pack:/, "").replace(/, 1 (KG|PC)$/, "").replace(/, MEDIUM/, "")).join(" + ");
  row.price = String(newPrice);
  const inStock = found.filter((f) => f.inStock).length;
  row.source = fromSuki
    ? `SukiGrocer (Metro Manila online grocery) via AnoMura catalog, ${found[0].date}: ${labels} = PHP ${perKg.toFixed(2)} ${found[0].pack ? "per pack" : "per " + found[0].per} (regular price, average of ${found.length}; ${inStock} of ${found.length} in stock); ${m.note}`
    : fromDa
    ? `DA Price Monitoring, NCR markets average, ${found[0].date}: ${labels} = PHP ${perKg.toFixed(2)}; ${m.note}`
    : `PSA OpenSTAT retail prices, ${areas}, ${PERIOD_LABEL}: ${labels} = PHP ${perKg.toFixed(2)}; ${m.note}`;
  report.push(`  ${areas.padEnd(18)} ${m.ingredient.padEnd(14)} ${perKg.toFixed(2).padStart(7)} x ${m.factor} = ${newPrice}`);
  if (!fromDa && !fromSuki) for (const f of found) used.push({ ingredient: m.ingredient, commodity: f.name, area: f.area, ...Object.fromEntries(MONTHS.map((mo, i) => [mo, f.values[i] ?? ""])), average: f.price.toFixed(2) });
}
// ---------- whole packs (data/pack_sizes.csv) ----------
// Pantry items are sold, and shown in the plan, as whole packs. The pack price is the average pack price
// of the listed SukiGrocer products; the price per recipe unit is derived from it.
const packRows = parseCsv(await readFile(path.join(root, "data", "pack_sizes.csv"), "utf8"));
// Rows with no product are sold in a normal shop amount (1/4 kg of pork, a whole onion, one can ...):
// their pack price is the price per unit x the amount, so they are handled after the Suki packs.
for (const pk of packRows.filter((r) => r.products)) {
  const row = byName.get(pk.ingredient);
  if (!row) throw new Error(`pack_sizes.csv: unknown ingredient "${pk.ingredient}"`);
  const names = pk.products.split("|").map((c) => c.trim());
  const found = names.map((n) => ({ name: n, ...sukiLookup(n) })).filter((f) => f.price);
  if (found.length !== names.length) throw new Error(`pack_sizes.csv: ${pk.ingredient} has products that are not in data/suki_prices.csv (run train/extract_suki.js)`);
  const packPrice = mean(found.map((f) => f.price));
  const amount = Number(pk.pack_amount);
  row.pack_label = pk.pack_label;
  row.pack_amount = String(amount);
  row.pack_price = String(round(packPrice));
  row.price = String(round(packPrice / amount));
  const inStock = found.filter((f) => f.inStock).length;
  row.source = `SukiGrocer (Metro Manila online grocery) via AnoMura catalog, ${found[0].date}: ${found.map((f) => f.name.replace(/^pack:/, "")).join(" + ")} = PHP ${round(packPrice)} per ${pk.pack_label} (regular price; ${inStock} of ${found.length} in stock); ${pk.note}`;
  report.push(`  SukiGrocer pack    ${pk.ingredient.padEnd(14)} PHP ${round(packPrice)} per ${pk.pack_label} (${amount} ${row.unit})`);
}
for (const pk of packRows.filter((r) => !r.products)) {
  const row = byName.get(pk.ingredient);
  if (!row) throw new Error(`pack_sizes.csv: unknown ingredient "${pk.ingredient}"`);
  const amount = Number(pk.pack_amount);
  row.pack_label = pk.pack_label;
  row.pack_amount = String(amount);
  row.pack_price = String(round(Number(row.price) * amount));
  if (row.source !== "estimate") row.source += `; bought as ${pk.pack_label} (${pk.note})`; // estimates keep the plain label
  report.push(`  shop amount        ${pk.ingredient.padEnd(14)} PHP ${row.pack_price} per ${pk.pack_label}`);
}
console.log(report.join("\n"));
console.log(`\nUpdated ${ingredients.filter((r) => r.source !== "estimate" && !r.source.startsWith("estimate")).length} of ${ingredients.length} ingredients; the rest stay estimates.`);
if (dry) process.exit(0);

// ---------- write files ----------
const quote = (value) => (/[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
const toCsv = (columns, rows) => [columns.join(","), ...rows.map((r) => columns.map((c) => quote(String(r[c] ?? ""))).join(","))].join("\n") + "\n";

await writeFile(ingredientsPath, toCsv(["name", "unit", "price", "category", "group", "aliases", "source", "pack_label", "pack_amount", "pack_price"], ingredients));
await writeFile(
  path.join(root, "data", "psa_prices_used.csv"),
  toCsv(["ingredient", "commodity", "area", ...MONTHS, "average"], used),
);
console.log("Wrote data/ingredients.csv and data/psa_prices_used.csv. Now run: npm run train");
