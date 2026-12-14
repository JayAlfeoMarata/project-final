// Pulls the SukiGrocer products named in data/price_mapping.csv (rows with source = suki) and in
// data/pack_sizes.csv out of the
// AnoMura catalog and saves only those few rows in data/suki_prices.csv.
//
//   node train/extract_suki.js <catalog.json> [--dry]
//
// In price_mapping.csv a suki product is written  Product title @ Size  (the size is the variant name,
// for example "155G"). A leading "pack:" means "use the price of the whole pack"; without it the price
// per kg or per litre is used. When a product is on sale the regular price (compare_at) is used.
// The big catalog is not stored in the repo, so run this again whenever you download a new one.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parseCsv } from "../lib/csv.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = process.argv[2];
const dry = process.argv.includes("--dry");
if (!file || file.startsWith("--")) {
  console.error("Usage: node train/extract_suki.js <catalog.json> [--dry]");
  process.exit(1);
}

const catalog = JSON.parse(await readFile(file, "utf8"));
const mapping = [
  ...parseCsv(await readFile(path.join(root, "data", "price_mapping.csv"), "utf8")).filter((m) => m.source === "suki"),
  ...parseCsv(await readFile(path.join(root, "data", "pack_sizes.csv"), "utf8")).map((r) => ({ ingredient: r.ingredient, commodities: r.products })),
];
const norm = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();

const rows = [];
const seen = new Set();
const problems = [];
for (const m of mapping) {
  for (const entry of m.commodities.split("|").map((c) => c.trim())) {
    if (seen.has(entry)) continue;
    seen.add(entry);
    const pack = entry.startsWith("pack:");
    const key = pack ? entry.slice(5).trim() : entry;
    const [title, size] = key.split(" @ ").map((s) => s.trim());
    const hits = [];
    for (const p of catalog.products) {
      if (norm(p.title) !== norm(title)) continue;
      for (const v of p.variants) if (norm(v.title) === norm(size ?? "")) hits.push({ p, v });
    }
    if (hits.length !== 1) {
      problems.push(`  ${m.ingredient}: "${key}" matched ${hits.length} products`);
      continue;
    }
    const { p, v } = hits[0];
    const regular = v.compare_at && v.compare_at > v.price ? v.compare_at : v.price;
    const perUnit = v.unit_price?.value ? (v.unit_price.value * regular) / v.price : null; // scale the per-kg price to the regular price
    rows.push({
      commodity: entry,
      product: p.title,
      size: v.title,
      pack_price: regular,
      per_kg_or_l: pack ? "" : perUnit === null ? "" : perUnit.toFixed(2),
      per: v.unit_price?.per ?? "",
      in_stock: v.available ? "yes" : "no",
      on_sale_now: v.sale_real ? "yes" : "no",
      date: catalog.date,
    });
    if (!pack && perUnit === null) problems.push(`  ${m.ingredient}: "${key}" has no unit price; use pack:`);
  }
}

console.log(rows.map((r) => `  ${r.commodity.padEnd(72)} ${String(r.pack_price).padStart(6)}  ${String(r.per_kg_or_l).padStart(8)}/${r.per}  stock:${r.in_stock}`).join("\n"));
if (problems.length) {
  console.error("\nProblems:\n" + problems.join("\n"));
  process.exit(1);
}
console.log(`\n${rows.length} products found in the catalog dated ${catalog.date}.`);
if (dry) process.exit(0);

const quote = (value) => (/[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
const cols = ["commodity", "product", "size", "pack_price", "per_kg_or_l", "per", "in_stock", "on_sale_now", "date"];
await writeFile(
  path.join(root, "data", "suki_prices.csv"),
  [cols.join(","), ...rows.map((r) => cols.map((c) => quote(String(r[c] ?? ""))).join(","))].join("\n") + "\n",
);
console.log("Wrote data/suki_prices.csv. Now run: node train/update_prices.js <PSA folder>, then npm run train");
