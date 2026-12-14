import { MEAL_TYPES, dayCost, planCost, swapBudget, groceryList, applyPacks, dayPackCost, packsUsedElsewhere } from "./grocery.js";

const LABELS = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner" };
const QUICK = ["Rice", "Eggs", "Garlic", "Onion", "Tomato", "Soy sauce", "Vinegar", "Cooking oil", "Salt"];
const MAX_PANTRY = 30;
const $ = (id) => document.getElementById(id);

// ---------- storage (can be blocked in private windows, so every call is guarded) ----------
const store = {
  get(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(`baratomeal.${key}`)) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`baratomeal.${key}`, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },
};

const isEntry = (e) =>
  Boolean(e?.input?.budget) &&
  Array.isArray(e?.plan?.days) &&
  e.plan.days.every((day) => MEAL_TYPES.every((t) => Array.isArray(day?.[t]?.ingredients)));

const savedList = store.get("saved", []);
const draft = store.get("current", null);

const state = {
  pantry: [],
  saved: Array.isArray(savedList) ? savedList.filter(isEntry) : [],
  current: isEntry(draft) ? draft : null, // { id, savedAt, input, plan }
  busy: null, // "plan" or "day-meal" while waiting for the AI
  error: "",
  notice: "",
};

// ---------- small DOM helper: text is always inserted as text, never as HTML ----------
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

const peso = (n) => `₱${n.toLocaleString("en-PH", { maximumFractionDigits: 2 })}`;
const button = (text, onclick, extra = "", props = {}) =>
  el("button", { type: "button", className: `button ${extra}`, onclick, ...props }, text);

// ---------- pantry chips ----------
const has = (name) => state.pantry.some((p) => p.toLowerCase() === name.toLowerCase());

function addPantry(text) {
  for (const part of text.split(",")) {
    const name = part.trim().slice(0, 60);
    if (name && !has(name) && state.pantry.length < MAX_PANTRY) state.pantry.push(name);
  }
  renderPantry();
}

function renderPantry() {
  $("chips").replaceChildren(
    ...state.pantry.map((name) =>
      el("li", {},
        el("button", {
          type: "button",
          "aria-label": `Remove ${name}`,
          onclick: () => {
            state.pantry = state.pantry.filter((p) => p !== name);
            renderPantry();
            $("pantry").focus();
          },
        }, name, el("span", { "aria-hidden": "true" }, "×")),
      ),
    ),
  );
  $("quick").replaceChildren(...QUICK.filter((q) => !has(q)).map((q) => button(`+ ${q}`, () => addPantry(q), "suggest")));
}

// ---------- talking to the server ----------
async function callApi(payload) {
  let response;
  try {
    response = await fetch("/api/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error("No connection. Check your internet and try again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error(data?.error || `The server did not answer properly (code ${response.status}). Please try again.`);
  }
  return data;
}

const dishNames = (plan) => plan.days.flatMap((day) => MEAL_TYPES.map((t) => day[t].name));

async function run(busyKey, task) {
  if (state.busy) return;
  Object.assign(state, { busy: busyKey, error: "", notice: "" });
  render();
  try {
    await task();
    store.set("current", state.current);
  } catch (error) {
    state.error = error.message;
  }
  state.busy = null;
  render();
}

function makePlan(input, avoid = []) {
  return run("plan", async () => {
    const data = await callApi({ mode: "plan", ...input, avoid });
    // A regenerated plan is a new, unsaved plan, so the saved copy is not overwritten.
    state.current = { id: null, savedAt: null, dirty: true, input, plan: data.plan };
    if (data.unmatched?.length) {
      state.notice = `Not recognised, so counted as not in your kitchen: ${data.unmatched.join(", ")}.`;
    }
  });
}

function swapMeal(dayIndex, type) {
  const { input, plan } = state.current;
  const day = plan.days[dayIndex];
  return run(`${dayIndex}-${type}`, async () => {
    const data = await callApi({
      mode: "swap",
      ...input,
      mealType: type,
      mealBudget: swapBudget(plan, day, type, input.budget),
      reuse: packsUsedElsewhere(plan, dayIndex, type),
      usedProteins: plan.days.flatMap((d, di) => MEAL_TYPES.filter((t) => !(di === dayIndex && t === type)).flatMap((t) => d[t].ingredients.filter((i) => i.category === "Meat & fish" || i.category === "Eggs & dairy").map((i) => i.name))),
      avoid: [day[type].name, ...dishNames(plan).filter((n) => n !== day[type].name)].slice(0, 21),
    });
    day[type] = data.meal;
    applyPacks(plan); // packs are bought once, so the costs of the whole plan are worked out again
    state.current.dirty = true;
    state.notice = `Swapped ${LABELS[type].toLowerCase()} on day ${dayIndex + 1} to ${data.meal.name}.`;
  });
}

// ---------- saved plans ----------
const copy = (value) => JSON.parse(JSON.stringify(value));

function savePlan() {
  const current = state.current;
  const entry = {
    id: current.id ?? `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    savedAt: new Date().toISOString(),
    input: copy(current.input),
    plan: copy(current.plan),
  };
  const next = [entry, ...state.saved.filter((s) => s.id !== entry.id)];
  if (!store.set("saved", next)) {
    state.error = "This browser blocked saving. Leave private browsing or free up storage, then try again.";
  } else {
    state.saved = next;
    Object.assign(current, { id: entry.id, savedAt: entry.savedAt, dirty: false });
    store.set("current", current);
    state.error = "";
    state.notice = "Plan saved on this device.";
  }
  render();
}

function openSaved(entry) {
  const unsaved = state.current?.dirty && state.current.id !== entry.id;
  if (unsaved && !confirm("Your current plan has unsaved changes. Open this saved plan anyway?")) return;
  state.current = { ...copy(entry), dirty: false };
  Object.assign(state, { error: "", notice: "", pantry: [...entry.input.pantry] });
  $("budget").value = entry.input.budget;
  $("days").value = entry.input.days;
  store.set("current", state.current);
  renderPantry();
  render();
  showView("plan");
}

function deleteSaved(entry) {
  if (!confirm("Delete this saved plan?")) return;
  const next = state.saved.filter((s) => s.id !== entry.id);
  if (!store.set("saved", next)) return;
  state.saved = next;
  if (state.current?.id === entry.id) {
    Object.assign(state.current, { id: null, savedAt: null, dirty: true });
    store.set("current", state.current);
  }
  render();
}

// ---------- rendering ----------
// Pantry items are shown as whole packs; fresh food by the amount used.
const roundShown = (n) => Math.round(n * 100) / 100;
function lineText(i) {
  if (i.onHand || !i.pack) return `${i.name}, ${i.quantity} ${i.unit}`;
  const uses = `uses ${roundShown(i.quantity)} ${i.unit}`;
  if (!i.packs) return `${i.name}, ${uses}`; // taken from what was bought for an earlier meal
  const simple = i.pack.label.match(/^([\d.]+)\s*(\w+)$/);
  const bought = simple ? `${roundShown(i.packs * Number(simple[1]))} ${simple[2]}` : `${i.packs > 1 ? `${i.packs} × ` : "1 "}${i.pack.label}`;
  return `${i.name}, ${bought} (${uses})`;
}

function mealRow(meal, dayIndex, type) {
  const swapping = state.busy === `${dayIndex}-${type}`;
  return el("article", { className: `meal ${type}${swapping ? " loading" : ""}` },
    el("div", { className: "meal-head" },
      el("p", { className: "meal-type" }, LABELS[type]),
      el("p", { className: "price" }, peso(meal.cost)),
    ),
    el("h3", {}, meal.name),
    el("p", {}, meal.description),
    el("div", { className: "meal-foot" },
      el("details", {},
        el("summary", {}, "Ingredients"),
        el("ul", {}, meal.ingredients.map((i) =>
          el("li", {},
            el("span", {}, lineText(i)),
            el("span", {}, i.onHand ? "have it" : i.pack && !i.packs ? "already bought" : peso(i.cost)),
          ),
        )),
      ),
      button(swapping ? "Swapping…" : "Swap this meal", () => swapMeal(dayIndex, type), "small", {
        disabled: Boolean(state.busy),
        "aria-label": `Swap this meal: ${LABELS[type]}, day ${dayIndex + 1}`,
      }),
    ),
  );
}

function dayBlock(day, index, scale) {
  const cost = dayCost(day);
  const packs = dayPackCost(day);
  return el("section", { className: "day" },
    el("div", { className: "day-head" },
      el("h2", {}, `Day ${index + 1}`),
      el("p", {}, packs > 0 ? `${peso(cost)}, with ${peso(packs)} of packs bought` : peso(cost)),
    ),
    // The budget bar: one block per meal, sized by cost. Every day uses the same scale.
    el("div", { className: "bar", "aria-hidden": "true" },
      MEAL_TYPES.map((type) => el("span", { className: type, style: `width:${(day[type].cost / scale) * 100}%` })),
    ),
    el("div", { className: "meals" }, MEAL_TYPES.map((type) => mealRow(day[type], index, type))),
  );
}

function groceryBlock(plan) {
  const { buy, have, total } = groceryList(plan);
  const categories = [...new Set(buy.map((i) => i.category))].sort();
  const line = (i, price) =>
    el("li", {}, el("span", {}, i.name), el("span", { className: "qty" }, `${i.quantity} ${i.unit}`), el("span", {}, price));

  return el("section", { className: "grocery" },
    el("h2", {}, "Grocery list"),
    buy.length === 0 && el("p", {}, "Nothing to buy. You already have every ingredient."),
    categories.map((category) => [
      el("h3", {}, category),
      el("ul", {}, buy.filter((i) => i.category === category).map((i) => line(i, peso(i.cost)))),
    ]),
    el("p", { className: "total" }, el("span", {}, "Estimated total"), el("strong", {}, peso(total))),
    have.length > 0 && el("p", { className: "have" }, `Already at home: ${[...new Set(have.map((i) => i.name))].join(", ")}`),
  );
}

function renderResults() {
  const box = $("results");
  const { current, busy, error, notice } = state;
  const parts = [];

  if (error) parts.push(el("p", { className: "error", role: "alert" }, error));
  if (notice) parts.push(el("p", { className: "notice" }, notice));

  if (busy === "plan") {
    parts.push(el("div", { className: "empty" },
      el("div", { className: "spinner", "aria-hidden": "true" }),
      el("h2", {}, "Planning your meals…"),
      el("p", {}, "Finding the best combination for your budget."),
    ));
  } else if (!current) {
    parts.push(el("div", { className: "empty" },
      el("h2", {}, "Your meals will show up here"),
      el("p", {}, "Set your daily budget, add what's already in your kitchen, then choose “Make my meal plan”."),
    ));
  } else {
    const { input, plan } = current;
    const count = plan.days.length;
    const total = planCost(plan);
    const allowed = input.budget * count;
    const scale = Math.max(input.budget, ...plan.days.map(dayCost));
    parts.push(
      el("div", { className: `summary${total > allowed + 0.005 ? " over" : ""}` },
        el("div", {},
          el("p", { className: "big" }, peso(total)),
          el("p", {}, `estimated for ${count} ${count === 1 ? "day" : "days"}, budget ${peso(allowed)} (${peso(input.budget)} a day)`),
          el("p", {}, total > allowed + 0.005 ? `Over budget by ${peso(total - allowed)}. Food is bought in real shop amounts (¼ kg of meat, a whole onion, a can), so short plans need a higher daily budget or more days.` : `Everything is bought in shop amounts and shared across the plan, so the first day costs more.`),
        ),
        el("div", { className: "actions" },
          button("Regenerate", () => makePlan(current.input, dishNames(current.plan).slice(0, 21)), "", { disabled: Boolean(busy) }),
          button(current.id && !current.dirty ? "Saved" : current.id ? "Save changes" : "Save plan", savePlan, "primary", {
            disabled: Boolean(busy) || Boolean(current.id && !current.dirty),
          }),
        ),
      ),
      ...plan.days.map((day, i) => dayBlock(day, i, scale)),
      groceryBlock(plan),
    );
  }

  // Keep opened ingredient lists open across re-renders of the same plan.
  const open = new Set([...box.querySelectorAll("details")].map((d, i) => (d.open ? i : -1)));
  box.replaceChildren(...parts);
  box.querySelectorAll("details").forEach((d, i) => (d.open = open.has(i)));
}

function renderSaved() {
  $("saved-count").textContent = state.saved.length ? `(${state.saved.length})` : "";
  const cards = state.saved.map((entry) => {
    const date = new Date(entry.savedAt).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" });
    const days = entry.plan.days.length;
    return el("article", { className: "saved-card" },
      el("div", {},
        el("h2", {}, `${days}-day plan at ${peso(entry.input.budget)} a day`),
        el("p", {}, `Saved ${date}. Estimated total ${peso(planCost(entry.plan))}.`),
        el("p", { className: "dishes" }, [...new Set(dishNames(entry.plan))].slice(0, 4).join(", ")),
      ),
      el("div", { className: "actions" },
        button("View plan", () => openSaved(entry), "primary"),
        button("Delete", () => deleteSaved(entry), "", { disabled: Boolean(state.busy) }),
      ),
    );
  });
  $("view-saved").replaceChildren(
    el("h1", {}, "Saved plans"),
    ...(cards.length ? cards : [el("p", {}, "No saved plans yet. Make a plan, then choose “Save plan”. Plans stay in this browser.")]),
  );
}

function render() {
  $("make").disabled = Boolean(state.busy);
  renderResults();
  renderSaved();
}

function showView(name) {
  for (const view of ["plan", "saved"]) {
    $(`view-${view}`).hidden = view !== name;
    if (view === name) $(`tab-${view}`).setAttribute("aria-current", "page");
    else $(`tab-${view}`).removeAttribute("aria-current");
  }
}

// ---------- theme ----------
const prefersDark = matchMedia("(prefers-color-scheme: dark)");
const isDark = () => (document.documentElement.dataset.theme ?? (prefersDark.matches ? "dark" : "light")) === "dark";
const labelTheme = () => ($("theme").textContent = isDark() ? "Light mode" : "Dark mode");

$("theme").addEventListener("click", () => {
  const next = isDark() ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("baratomeal.theme", next); } catch {}
  labelTheme();
});
prefersDark.addEventListener("change", labelTheme);

// ---------- events ----------
$("tab-plan").addEventListener("click", () => showView("plan"));
$("tab-saved").addEventListener("click", () => showView("saved"));

function takePantryInput() {
  addPantry($("pantry").value);
  $("pantry").value = "";
}
$("pantry-add").addEventListener("click", takePantryInput);
$("pantry").addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === ",") {
    event.preventDefault();
    takePantryInput();
  }
});

$("form").addEventListener("submit", (event) => {
  event.preventDefault();
  takePantryInput(); // include anything typed but not yet added
  const budget = Number($("budget").value);
  const problem = !(budget >= 50 && budget <= 5000) ? "Enter a daily budget from ₱50 to ₱5,000." : "";
  $("form-error").textContent = problem;
  $("form-error").hidden = !problem;
  if (problem) return $("budget").focus();

  if (state.current?.dirty && !confirm("Your current plan is not saved. Replace it with a new one?")) return;
  makePlan({ budget, days: Number($("days").value), pantry: [...state.pantry] });
  if (matchMedia("(max-width: 860px)").matches) $("results").scrollIntoView({ block: "start" });
});

// ---------- start ----------
if (state.current) {
  state.pantry = [...state.current.input.pantry];
  $("budget").value = state.current.input.budget;
  $("days").value = state.current.input.days;
}
labelTheme();
renderPantry();
render();
