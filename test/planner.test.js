import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseRequest, generate, readPantry, PlanError, MEAL_TYPES } from "../lib/planner.js";
import { parseCsv } from "../lib/csv.js";
import { DISHES, INGREDIENTS } from "../lib/optimizer.js";
import matcher from "../model/matcher.json" with { type: "json" };
import { match } from "../lib/matcher.js";
import { groceryList, planCost, dayCost, swapBudget, applyPacks, packsUsedElsewhere } from "../public/grocery.js";
import { POST } from "../api/plan.js";

const input = { budget: 150, days: 3, pantry: ["Rice", "Eggs"] };
const run = (extra = {}) => generate(parseRequest({ ...input, ...extra }));
const mealsOf = (plan) => plan.days.flatMap((day) => MEAL_TYPES.map((t) => day[t]));

// ---------- input checks ----------
test("rejects bad budgets and day counts", () => {
  for (const bad of [{ budget: 10, days: 1 }, { budget: "abc", days: 1 }, { budget: 100, days: 0 }, { budget: 100, days: 8 }, { budget: 100, days: 1.5 }]) {
    assert.throws(() => parseRequest(bad), PlanError);
  }
});

test("cleans the ingredient list", () => {
  const result = parseRequest({ ...input, pantry: ["  Rice ", "", "<b>Egg</b>"] });
  assert.deepEqual(result.pantry, ["Rice", "b Egg /b"]);
});

// ---------- dataset and trained matcher ----------
test("model/dataset.json is in sync with the CSV files (run npm run train if this fails)", async () => {
  const dir = fileURLToPath(new URL("../data/", import.meta.url));
  const dishes = parseCsv(await readFile(dir + "dishes.csv", "utf8"));
  const ingredients = parseCsv(await readFile(dir + "ingredients.csv", "utf8"));
  assert.equal(DISHES.length, dishes.length);
  assert.equal(Object.keys(INGREDIENTS).length, ingredients.length);
});

test("every dish uses known ingredients and every meal type has dishes", () => {
  for (const dish of DISHES) {
    for (const item of dish.items) assert.ok(INGREDIENTS[item.ingredient], `${dish.name}: ${item.ingredient}`);
  }
  for (const type of MEAL_TYPES) assert.ok(DISHES.some((d) => d.meals.includes(type)));
});

test("matcher understands Tagalog names, typos and quantities", () => {
  const cases = { itlog: "Eggs", egs: "Eggs", manok: "Chicken", "2 cups rice": "Rice", toyo: "Soy sauce", Kamatis: "Tomato", sibuyas: "Onion", galonggong: "Galunggong", "pan de sal": "Pandesal" };
  for (const [text, expected] of Object.entries(cases)) assert.equal(match(matcher, text)?.ingredient, expected, text);
  for (const text of ["laptop", "shampoo", "asdf"]) assert.equal(match(matcher, text), null, text);
});

test("matcher keeps its measured accuracy on held-out examples", () => {
  assert.ok(matcher.metrics.testAccuracy >= 0.9, `test accuracy ${matcher.metrics.testAccuracy}`);
  assert.ok(matcher.metrics.typoAccuracy >= 0.9, `typo accuracy ${matcher.metrics.typoAccuracy}`);
});

test("reports pantry entries it cannot recognise", () => {
  const { have, unknown } = readPantry(["itlog", "Rice", "laptop"]);
  assert.deepEqual([...have].sort(), ["Eggs", "Rice"]);
  assert.deepEqual(unknown, ["laptop"]);
});

// ---------- the planner ----------
test("builds a plan with the requested days, inside the budget", async () => {
  const { plan, overBy } = await run();
  assert.equal(plan.days.length, 3);
  assert.equal(overBy, 0);
  assert.ok(planCost(plan) <= 150 * 3); // the budget covers the whole plan, because packs are bought once
});

test("meal costs come from the price table, not from guesses", async () => {
  const { plan } = await run({ pantry: [] });
  for (const meal of mealsOf(plan)) {
    for (const i of meal.ingredients) {
      assert.ok(!i.onHand);
      const info = INGREDIENTS[i.name];
      if (info.pack) assert.ok(Math.abs(i.cost - i.packs * info.pack.price) < 0.01, `${meal.name}: ${i.name}`); // whole packs
      else assert.ok(Math.abs(i.cost - info.price * i.quantity) < 0.01, `${meal.name}: ${i.name}`);
    }
    assert.ok(Math.abs(meal.cost - meal.ingredients.reduce((sum, i) => sum + i.cost, 0)) < 0.01, meal.name);
  }
});

test("pantry items cost nothing and make the plan cheaper", async () => {
  const empty = await run({ pantry: [] });
  const stocked = await run({ pantry: ["rice", "itlog", "bawang", "sibuyas", "cooking oil"] });
  const ownedCosts = mealsOf(stocked.plan).flatMap((m) => m.ingredients).filter((i) => i.onHand).map((i) => i.cost);
  assert.ok(ownedCosts.length > 0);
  assert.ok(ownedCosts.every((c) => c === 0));
  assert.ok(planCost(stocked.plan) < planCost(empty.plan));
});

test("does not repeat dishes across a 3-day plan", async () => {
  const names = mealsOf((await run({ budget: 200 })).plan).map((m) => m.name);
  assert.equal(new Set(names).size, names.length);
});

test("gives the same answer for the same request", async () => {
  assert.deepEqual(await run(), await run());
});

test("when the budget is too low it returns the cheapest plan and says how far over it is", async () => {
  // Called without parseRequest on purpose: the form does not allow a budget this low.
  const { plan, overBy } = await generate({ mode: "plan", budget: 20, days: 3, pantry: [], avoid: [] });
  assert.equal(plan.days.length, 3);
  assert.ok(overBy > 0);
  assert.ok(plan.days.every((day) => dayCost(day) > 20));
});

test("a ₱150 a day budget can be met for 3 days, and a ₱50 a day budget says how far over it is", async () => {
  assert.equal((await run({ budget: 150, pantry: [] })).overBy, 0);
  assert.ok((await run({ budget: 50, pantry: [] })).overBy > 0); // food is bought in shop amounts, so very small budgets cannot be met
});

test("food is bought in shop amounts, never a few grams", async () => {
  const { plan } = await run({ pantry: [] });
  const list = groceryList(plan);
  for (const item of list.buy.filter((i) => i.unit === "g")) assert.ok(item.quantity >= 25, `${item.name} ${item.quantity} g`);
  assert.ok(list.buy.filter((i) => i.unit === "can").every((i) => Number.isInteger(i.quantity)));
  assert.ok(list.buy.filter((i) => ["pc", "block", "pack"].includes(i.unit)).every((i) => Number.isInteger(i.quantity)));
});

// ---------- whole packs ----------
const soy = { name: "Soy sauce", quantity: 6, unit: "tbsp", cost: 0, onHand: false, category: "Pantry", pack: { label: "pouch (200 ml)", amount: 13.33, price: 12 } };
const meal = (quantity) => ({ name: "m", cost: 0, ingredients: [{ ...soy, quantity }] });
const planOf = (...quantities) => ({ days: [{ breakfast: meal(quantities[0]), lunch: meal(quantities[1]), dinner: meal(quantities[2]) }] });

test("a pack is paid for once and shared by the meals that use it", () => {
  const plan = applyPacks(planOf(6, 6, 0.5));
  assert.deepEqual([plan.days[0].breakfast.cost, plan.days[0].lunch.cost, plan.days[0].dinner.cost], [12, 0, 0]);
  assert.equal(plan.days[0].lunch.ingredients[0].packs, 0);
});

test("a new pack is bought when the first one runs out", () => {
  const plan = applyPacks(planOf(10, 10, 10)); // 30 tbsp needs 3 pouches of 13.33
  assert.deepEqual([plan.days[0].breakfast.cost, plan.days[0].lunch.cost, plan.days[0].dinner.cost], [12, 12, 12]);
  const list = groceryList(plan);
  assert.equal(list.buy.length, 1);
  assert.equal(list.buy[0].quantity, 3);
  assert.equal(list.total, 36);
});

test("a pack the student already has costs nothing", () => {
  const plan = planOf(6, 6, 6);
  plan.days[0].breakfast.ingredients[0].onHand = true;
  plan.days[0].lunch.ingredients[0].onHand = true;
  plan.days[0].dinner.ingredients[0].onHand = true;
  assert.equal(planCost(applyPacks(plan)), 0);
});

test("a swapped meal reuses packs the plan already buys", async () => {
  const plan = (await run({ pantry: [] })).plan;
  const reuse = packsUsedElsewhere(plan, 0, "lunch");
  const { meal: swapped } = await generate(parseRequest({ ...input, pantry: [], mode: "swap", mealType: "lunch", mealBudget: 150, reuse }));
  for (const i of swapped.ingredients.filter((line) => line.pack && reuse.includes(line.name))) assert.equal(i.cost, 0, i.name);
});

test("grocery total matches the plan total and skips pantry items", async () => {
  const { plan } = await run();
  const list = groceryList(plan);
  assert.equal(list.total, planCost(plan));
  assert.ok(!list.buy.some((i) => i.name === "Rice"));
  assert.ok(list.have.some((i) => i.name === "Rice"));
  assert.equal(new Set(list.buy.map((i) => `${i.name}|${i.unit}`)).size, list.buy.length);
});

test("swap budget is the meal's own cost plus what the plan has left, at most twice the daily budget", () => {
  const meal = (cost) => ({ cost, ingredients: [] });
  const day = { breakfast: meal(30), lunch: meal(50), dinner: meal(60) };
  const plan = { days: [day] };
  assert.equal(swapBudget(plan, day, "dinner", 150), 70); // 60 + (150 - 140)
  assert.equal(swapBudget(plan, day, "dinner", 100), 20); // the plan is already 40 over: 60 - 40
  const cheapDay = { breakfast: meal(10), lunch: meal(10), dinner: meal(10) };
  assert.equal(swapBudget({ days: [cheapDay] }, cheapDay, "dinner", 100), 80); // 10 + 70 left
  assert.equal(swapBudget({ days: [cheapDay, cheapDay, cheapDay] }, cheapDay, "dinner", 100), 200); // capped at 2 x daily budget
});

test("swap returns a different lunch that fits the meal budget", async () => {
  const first = (await run()).plan.days[0].lunch;
  const { meal, overBy } = await generate(parseRequest({ ...input, mode: "swap", mealType: "lunch", mealBudget: 80, avoid: [first.name] }));
  assert.notEqual(meal.name, first.name);
  assert.ok(DISHES.find((d) => d.name === meal.name).meals.includes("lunch"));
  assert.ok(meal.cost <= 80);
  assert.equal(overBy, 0);
});

test("API route answers bad input with 400 and good input with a plan", async () => {
  for (const body of ["not json", JSON.stringify({ budget: 1, days: 1 })]) {
    const response = await POST(new Request("http://localhost/api/plan", { method: "POST", body }));
    assert.equal(response.status, 400);
    assert.ok((await response.json()).error);
  }
  const ok = await POST(new Request("http://localhost/api/plan", { method: "POST", body: JSON.stringify({ ...input, mode: "plan" }) }));
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).plan.days.length, 3);
});
