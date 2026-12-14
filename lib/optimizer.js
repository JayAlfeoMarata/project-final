// The planning algorithm. Nothing here is random and nothing is generated:
// every meal comes from the dataset and every peso comes from the price table.
//
// For each day it searches ALL breakfast + lunch + dinner combinations (a few thousand),
// throws away those that do not fit the budget and keeps the one with the best score.
// Days are planned one after another, so a dish already used earlier is penalised (variety).
//
// Money works like this:
//   - Fresh food (meat, vegetables, eggs) is paid for by the amount used.
//   - Pantry items (oil, soy sauce, salt, ...) are bought as WHOLE PACKS. A pack is paid for the first
//     time the plan needs it and the rest covers later meals; a new pack is bought only when it runs out.
//   - The budget is the daily budget x the number of days for the whole plan, so the first day, which
//     buys the packs, can cost more than later days. Each day keeps enough money for the days after it.
//
// score of a day =
//   + nutrition   protein in 2 meals, vegetables or fruit in 2 meals (more adds nothing)
//   + pantry      how much of each meal's price is already covered by what the student has
//   - spend gap   distance from a target of 75% of the money still available per day
//   - repeats     dishes already used on earlier days
//   - same protein  the same protein ingredient (egg, chicken...) twice in a day, or again on later days
//   - avoid       dishes the student asked not to see again (Regenerate / Swap)

import dataset from "../model/dataset.json" with { type: "json" };
import { applyPacks } from "../public/grocery.js";

export const MEAL_TYPES = ["breakfast", "lunch", "dinner"];
export const WEIGHTS = { protein: 1, produce: 0.8, pantry: 1, spend: 3, repeat: 4, sameProteinDay: 1.5, sameProteinPlan: 0.6, avoid: 6 };
export const TARGET_SPEND = 0.75; // share of the available money the planner aims to use

const round = (n) => Math.round(n * 100) / 100;
const packsFor = (quantity, pack) => Math.ceil(quantity / pack.amount - 1e-9);

export const INGREDIENTS = dataset.ingredients;
export const DISHES = dataset.dishes;

// Turns a dish into the meal object the page expects.
// Ingredients the student has cost 0. `reuse` lists pack ingredients that are already bought elsewhere in the plan.
export function buildMeal(dish, pantry, reuse = new Set()) {
  const ingredients = dish.items.map(({ ingredient, quantity }) => {
    const info = INGREDIENTS[ingredient];
    const onHand = pantry.has(ingredient);
    const line = { name: ingredient, quantity, unit: info.unit, cost: 0, onHand, category: info.category };
    if (info.pack) {
      line.pack = info.pack;
      if (!onHand) {
        line.packs = reuse.has(ingredient) ? 0 : packsFor(quantity, info.pack);
        line.cost = round(line.packs * info.pack.price);
      }
    } else if (!onHand) {
      line.cost = round(info.price * quantity);
    }
    return line;
  });
  return {
    name: dish.name,
    description: dish.description,
    cost: round(ingredients.reduce((sum, item) => sum + item.cost, 0)),
    ingredients,
  };
}

// Pre-compute what the search needs for every dish once per request.
function prepare(pantry, reuse) {
  return DISHES.map((dish) => {
    const meal = buildMeal(dish, pantry, reuse);
    const fullCost = buildMeal(dish, new Set()).cost;
    const groups = new Set(dish.items.map((i) => INGREDIENTS[i.ingredient].group));
    return {
      dish,
      meal,
      cost: meal.cost,
      // The part of the cost that does not depend on what was bought earlier ...
      fresh: round(meal.ingredients.filter((i) => !i.pack).reduce((sum, i) => sum + i.cost, 0)),
      // ... and the pack ingredients this meal needs from the kitchen.
      packUse: meal.ingredients.filter((i) => i.pack && !i.onHand).map((i) => ({ name: i.name, quantity: i.quantity, pack: i.pack })),
      pantryShare: fullCost > 0 ? Math.max(0, 1 - meal.cost / fullCost) : 0,
      protein: groups.has("protein"),
      proteins: dish.items.filter((i) => INGREDIENTS[i.ingredient].group === "protein").map((i) => i.ingredient),
      produce: groups.has("vegetable") || groups.has("fruit"),
    };
  });
}

// Cost of a combination of meals given the packs that are already open in the kitchen.
function comboCost(trio, left) {
  let cost = 0;
  const need = new Map();
  for (const c of trio) {
    cost += c.fresh;
    for (const u of c.packUse) {
      const entry = need.get(u.name);
      if (entry) entry.quantity += u.quantity;
      else need.set(u.name, { quantity: u.quantity, pack: u.pack });
    }
  }
  for (const [name, { quantity, pack }] of need) {
    const missing = quantity - (left.get(name) ?? 0);
    if (missing > 1e-9) cost += packsFor(missing, pack) * pack.price;
  }
  return cost;
}

function mealScore(c, ctx) {
  let score = WEIGHTS.pantry * c.pantryShare;
  score -= WEIGHTS.repeat * (ctx.used.get(c.dish.name) ?? 0);
  if (ctx.avoid.has(c.dish.name)) score -= WEIGHTS.avoid;
  return score;
}

function dayScore(trio, ctx, cost, target, scale) {
  const protein = trio.filter((c) => c.protein).length;
  const produce = trio.filter((c) => c.produce).length;

  // Same protein ingredient in more than one meal today, or already used on earlier days.
  const today = new Map();
  let sameProtein = 0;
  for (const c of trio) {
    for (const p of new Set(c.proteins)) {
      sameProtein += WEIGHTS.sameProteinDay * (today.get(p) ?? 0) + WEIGHTS.sameProteinPlan * (ctx.proteins.get(p) ?? 0);
      today.set(p, (today.get(p) ?? 0) + 1);
    }
  }

  return (
    WEIGHTS.protein * Math.min(protein, 2) +
    WEIGHTS.produce * Math.min(produce, 2) +
    trio.reduce((sum, c) => sum + mealScore(c, ctx), 0) -
    sameProtein -
    WEIGHTS.spend * (Math.abs(cost - target) / scale)
  );
}

export function planDays({ days, budget, pantry, avoid = [] }) {
  const options = prepare(pantry, new Set());
  const byType = Object.fromEntries(MEAL_TYPES.map((t) => [t, options.filter((c) => c.dish.meals.includes(t))]));
  // Cheapest possible day without buying any pack.
  const minDay = MEAL_TYPES.reduce((sum, t) => sum + Math.min(...byType[t].map((c) => c.fresh)), 0);
  const total = budget * days;

  // Later days still need money, and often a new pack. If a first try ends over budget,
  // try again keeping more money back for the later days; keep the cheapest plan found.
  let best = null;
  for (const reserve of [1, 1.6, 2.5]) {
    const attempt = planWith({ days, total, budget, byType, avoid, reserveFor: (daysAfter) => daysAfter * minDay * reserve });
    if (!best || attempt.spent < best.spent) best = attempt;
    if (best.spent <= total + 1e-9 || best.spent > total * 1.3) break; // fits, or too far over for a retry to help
  }
  return applyPacks({ days: best.plan }).days;
}

const BEAM_WIDTH = 4;

function advanceState(state, chosen, cost, scoreDelta, fits) {
  const left = new Map(state.left);
  const used = new Map();
  for (const c of chosen) {
    for (const u of c.packUse) {
      const prev = used.get(u.name);
      used.set(u.name, { quantity: (prev?.quantity ?? 0) + u.quantity, pack: u.pack });
    }
  }
  for (const [name, { quantity, pack }] of used) {
    const have = left.get(name) ?? 0;
    const packs = quantity - have > 1e-9 ? packsFor(quantity - have, pack) : 0;
    left.set(name, have + packs * pack.amount - quantity);
  }
  const nextUsed = new Map(state.ctx.used);
  const nextProteins = new Map(state.ctx.proteins);
  for (const c of chosen) {
    nextUsed.set(c.dish.name, (nextUsed.get(c.dish.name) ?? 0) + 1);
    for (const p of new Set(c.proteins)) nextProteins.set(p, (nextProteins.get(p) ?? 0) + 1);
  }
  const dayObj = chosen;
  return {
    plan: [...state.plan, dayObj],
    left,
    ctx: { used: nextUsed, proteins: nextProteins, avoid: state.ctx.avoid },
    spent: round(state.spent + cost),
    totalScore: state.totalScore + scoreDelta,
    allFit: state.allFit && fits,
  };
}

function planWith({ days, total, budget, byType, avoid, reserveFor }) {
  const avoidSet = new Set(avoid);
  let beam = [{ plan: [], left: new Map(), ctx: { used: new Map(), proteins: new Map(), avoid: avoidSet }, spent: 0, totalScore: 0, allFit: true }];

  for (let d = 0; d < days; d++) {
    const daysAfter = days - d - 1;
    const nextCandidates = [];

    for (const state of beam) {
      const available = total - state.spent;
      const cap = available - reserveFor(daysAfter);
      const target = (TARGET_SPEND * available) / (daysAfter + 1);

      const topFit = [];
      let cheapest = null;

      for (const b of byType.breakfast) {
        for (const l of byType.lunch) {
          if (l === b) continue;
          for (const n of byType.dinner) {
            if (n === b || n === l) continue;
            const trio = [b, l, n];
            const cost = comboCost(trio, state.left);
            if (!cheapest || cost < cheapest.cost) cheapest = { trio, cost };
            if (cost > cap + 1e-9) continue;
            const score = dayScore(trio, state.ctx, cost, target, budget);
            if (topFit.length < BEAM_WIDTH || score > topFit[topFit.length - 1].score) {
              topFit.push({ trio, score, cost });
              topFit.sort((a, b2) => b2.score - a.score);
              if (topFit.length > BEAM_WIDTH) topFit.pop();
            }
          }
        }
      }

      if (topFit.length) {
        for (const cand of topFit) {
          nextCandidates.push(advanceState(state, cand.trio, cand.cost, cand.score, true));
        }
      } else if (cheapest) {
        nextCandidates.push(advanceState(state, cheapest.trio, cheapest.cost, -cheapest.cost / Math.max(budget, 1), false));
      }
    }

    nextCandidates.sort((a, b) => {
      if (a.allFit !== b.allFit) return a.allFit ? -1 : 1;
      if (!a.allFit) return a.spent - b.spent;
      return b.totalScore - a.totalScore;
    });
    beam = nextCandidates.slice(0, BEAM_WIDTH);
  }

  const plan = beam[0].plan.map((chosen) => Object.fromEntries(MEAL_TYPES.map((t, i) => [t, structuredClone(chosen[i].meal)])));
  return { plan, spent: beam[0].spent };
}

// One replacement meal that costs at most mealBudget.
// `reuse` lists pack ingredients the other meals of the plan already buy, so they cost nothing here.
export function pickMeal({ mealType, mealBudget, pantry, avoid = [], reuse = [], usedProteins = [] }) {
  const proteinCounts = new Map();
  for (const p of usedProteins) proteinCounts.set(p, (proteinCounts.get(p) ?? 0) + 1);
  const ctx = { used: new Map(), proteins: proteinCounts, avoid: new Set(avoid) };
  const options = prepare(pantry, new Set(reuse)).filter((c) => c.dish.meals.includes(mealType));
  const fits = options.filter((c) => c.cost <= mealBudget + 1e-9);
  const pool = fits.length ? fits : [...options].sort((a, b) => a.cost - b.cost).slice(0, 1);
  const chosen = pool.reduce((top, c) => {
    const gap = mealBudget > 0 ? Math.abs(c.cost - TARGET_SPEND * mealBudget) / mealBudget : 0;
    const proteinRepeat = [...new Set(c.proteins)].reduce((sum, p) => sum + WEIGHTS.sameProteinPlan * (ctx.proteins.get(p) ?? 0), 0);
    const score = mealScore(c, ctx) + WEIGHTS.protein * c.protein * 0.5 + WEIGHTS.produce * c.produce * 0.5 - proteinRepeat - WEIGHTS.spend * gap;
    return !top || score > top.score ? { c, score } : top;
  }, null).c;
  return structuredClone(chosen.meal);
}
