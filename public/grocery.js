// Pure calculations shared by the page and the tests.
export const MEAL_TYPES = ["breakfast", "lunch", "dinner"];

const round = (n) => Math.round(n * 100) / 100;

export const dayCost = (day) => round(MEAL_TYPES.reduce((sum, type) => sum + day[type].cost, 0));
export const planCost = (plan) => round(plan.days.reduce((sum, day) => sum + dayCost(day), 0));

// ---------- whole packs ----------
// Pantry items (oil, soy sauce, salt, ...) are bought as whole packs. A line with a `pack`
// ({ label, amount, price }) is paid for when the plan first needs it. The rest of the pack stays
// in the kitchen and covers later meals; a new pack is bought only when it runs out.
// This function recomputes every pack line from scratch, so it can be run again after a swap.
export function applyPacks(plan) {
  const left = new Map(); // ingredient -> amount still in the open pack
  for (const day of plan.days) {
    for (const type of MEAL_TYPES) {
      const meal = day[type];
      for (const item of meal.ingredients) {
        if (!item.pack || item.onHand) continue;
        const have = left.get(item.name) ?? 0;
        const missing = item.quantity - have;
        const packs = missing > 1e-9 ? Math.ceil(missing / item.pack.amount - 1e-9) : 0;
        left.set(item.name, have + packs * item.pack.amount - item.quantity);
        item.packs = packs;
        item.cost = round(packs * item.pack.price);
      }
      meal.cost = round(meal.ingredients.reduce((sum, item) => sum + item.cost, 0));
    }
  }
  return plan;
}

// Money spent on packs in a meal / a day (counted when the pack is bought).
export const mealPackCost = (meal) => round(meal.ingredients.filter((i) => i.pack && !i.onHand).reduce((sum, i) => sum + i.cost, 0));
export const dayPackCost = (day) => round(MEAL_TYPES.reduce((sum, type) => sum + mealPackCost(day[type]), 0));

// Names of the pack ingredients that the other meals of the plan already use (so a swapped meal can reuse them).
export function packsUsedElsewhere(plan, dayIndex, type) {
  const names = new Set();
  plan.days.forEach((day, d) => {
    for (const t of MEAL_TYPES) {
      if (d === dayIndex && t === type) continue;
      for (const item of day[t].ingredients) if (item.pack && !item.onHand) names.add(item.name);
    }
  });
  return [...names];
}

// Most a replacement meal may cost. Everything is bought in shop amounts and shared across the plan,
// so the limit is the meal's own cost plus whatever the whole plan still has left, at most twice the daily budget.
export function swapBudget(plan, day, type, budget) {
  const slack = budget * plan.days.length - planCost(plan);
  return round(Math.max(Math.min(day[type].cost + slack, budget * 2), budget * 0.15));
}

// Merges the ingredients of every meal. Because it is rebuilt from the plan,
// the list and its total stay correct after a meal is swapped.
export function groceryList(plan) {
  const merged = new Map();
  for (const day of plan.days) {
    for (const type of MEAL_TYPES) {
      for (const item of day[type].ingredients) {
        if (item.pack && !item.onHand) {
          // One line per pack ingredient: what to buy in total ("500 g", "4 pc", "2 × pouch (200 ml)").
          const key = `pack|${item.name}`;
          const entry = merged.get(key);
          const packs = item.packs ?? 0;
          if (entry) {
            entry.packs += packs;
            entry.cost = round(entry.cost + item.cost);
          } else {
            merged.set(key, { ...item, packs, quantity: 0, unit: "", cost: item.cost });
          }
          continue;
        }
        const name = item.name.toLowerCase().replace(/(?<=[^s])s$/, "");
        const unit = item.unit.toLowerCase().replace(/^pcs$|^pieces?$/, "pc");
        const key = `${item.onHand}|${name}|${unit}`;
        const entry = merged.get(key);
        if (entry) {
          entry.quantity = round(entry.quantity + item.quantity);
          entry.cost = round(entry.cost + item.cost);
        } else {
          merged.set(key, { ...item, unit });
        }
      }
    }
  }
  for (const item of merged.values()) {
    if (!item.pack || item.onHand) continue;
    const simple = item.pack.label.match(/^([\d.]+)\s*(\w+)$/); // "250 g", "1 can", "1 pc"
    if (simple) [item.quantity, item.unit] = [round(item.packs * Number(simple[1])), simple[2]];
    else [item.quantity, item.unit] = [item.packs, `× ${item.pack.label}`];
  }
  const all = [...merged.values()].filter((item) => item.onHand || item.quantity > 0).sort((a, b) => a.name.localeCompare(b.name));
  const buy = all.filter((item) => !item.onHand);
  return {
    buy,
    have: all.filter((item) => item.onHand),
    total: round(buy.reduce((sum, item) => sum + item.cost, 0)),
  };
}
