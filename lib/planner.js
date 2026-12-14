// Core logic: input checks, pantry matching and plan building.
// No generative AI is used: the plan comes from a dataset, a trained pantry matcher
// and a budget-constrained search (see lib/optimizer.js).

import matcher from "../model/matcher.json" with { type: "json" };
import { match } from "./matcher.js";
import { MEAL_TYPES, planDays, pickMeal } from "./optimizer.js";

export { MEAL_TYPES };
export const LIMITS = { minBudget: 50, maxBudget: 5000, maxDays: 7, maxPantry: 30, maxText: 60 };

export class PlanError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const clean = (value, max = LIMITS.maxText) =>
  String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const money = (n) => Math.round(n * 100) / 100;

export function parseRequest(body) {
  if (!body || typeof body !== "object") throw new PlanError("Send the request as JSON.");

  const mode = body.mode === "swap" ? "swap" : "plan";
  const budget = Number(body.budget);
  const days = Number(body.days);

  if (!Number.isFinite(budget) || budget < LIMITS.minBudget || budget > LIMITS.maxBudget) {
    throw new PlanError(`Daily budget must be from ₱${LIMITS.minBudget} to ₱${LIMITS.maxBudget}.`);
  }
  if (!Number.isInteger(days) || days < 1 || days > LIMITS.maxDays) {
    throw new PlanError(`Number of days must be from 1 to ${LIMITS.maxDays}.`);
  }

  const list = (value, max) => (Array.isArray(value) ? value : []).map((v) => clean(v)).filter(Boolean).slice(0, max);
  const input = { mode, budget: money(budget), days, pantry: list(body.pantry, LIMITS.maxPantry), avoid: list(body.avoid, 21), reuse: list(body.reuse, 30), usedProteins: list(body.usedProteins, 30) };

  if (mode === "swap") {
    const mealType = body.mealType;
    const mealBudget = Number(body.mealBudget);
    if (!MEAL_TYPES.includes(mealType) || !Number.isFinite(mealBudget)) {
      throw new PlanError("Choose a meal to swap.");
    }
    input.mealType = mealType;
    input.mealBudget = money(Math.min(Math.max(mealBudget, 0), input.budget));
  }
  return input;
}

// Which dataset ingredients does the student have? Also returns what could not be recognised.
export function readPantry(entries) {
  const have = new Set();
  const unknown = [];
  for (const entry of entries) {
    const found = match(matcher, entry);
    if (found) have.add(found.ingredient);
    else unknown.push(entry);
  }
  return { have, unknown };
}

const dayCost = (day) => MEAL_TYPES.reduce((sum, type) => sum + day[type].cost, 0);

// How many pesos the result is over budget (0 means it fits).
// The budget of a plan is the daily budget x the number of days, because packs are bought once.
export function overBudgetBy(result, input) {
  if (input.mode === "swap") return Math.max(0, money(result.cost - input.mealBudget));
  const total = result.days.reduce((sum, day) => sum + dayCost(day), 0);
  return Math.max(0, money(total - input.budget * result.days.length));
}

export async function generate(input) {
  const { have, unknown } = readPantry(input.pantry);

  if (input.mode === "swap") {
    const meal = pickMeal({ mealType: input.mealType, mealBudget: input.mealBudget, pantry: have, avoid: input.avoid, reuse: input.reuse, usedProteins: input.usedProteins });
    return { meal, overBy: overBudgetBy(meal, input), unmatched: unknown };
  }

  const days = planDays({ days: input.days, budget: input.budget, pantry: have, avoid: input.avoid });
  const plan = { days };
  return { plan, overBy: overBudgetBy(plan, input), unmatched: unknown };
}
