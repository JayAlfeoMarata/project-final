# BaratoMeal

Budget meal planner for Filipino students. Enter a daily budget in pesos, the number of days and the ingredients you already have. BaratoMeal returns a breakfast, lunch and dinner plan with the cost of each meal and a grocery list.

**Group members:** Jay Alfeo C. Marata and Naz Villamor

**Live URL:** _add your Vercel link here after deploying_

## No generative AI

BaratoMeal does **not** use ChatGPT, Gemini or any other generative model. Every dish comes from our own dataset, every price comes from our own price table, and the plan is found by a search algorithm. The AI parts are:

| Part | Type | What it does |
| --- | --- | --- |
| Pantry matcher (`lib/matcher.js`) | **Trained** text model (TF-IDF + cosine similarity) | Understands what the student typed: "itlog", "egs" and "2 cups rice" all become Eggs / Rice |
| Meal planner (`lib/optimizer.js`) | **Search / optimisation** algorithm | Picks the best breakfast, lunch and dinner for each day without going over the budget |

## Features

- Form for daily budget (₱50 to ₱5,000), 1 to 7 days, and ingredients on hand (English or Tagalog, typos allowed)
- Meal plan with a cost per meal and per day, worked out from the price table
- Grocery list grouped by category, with a total cost
- "Regenerate" and "Swap this meal" buttons
- Save, reopen and delete past plans (stored in the browser with localStorage)
- Dark and light mode, mobile-friendly layout

## Tech stack

HTML, CSS and JavaScript (no build step), a Node.js Vercel function, CSV datasets, localStorage, GitHub. No packages and no API keys.

## Setup

You need [Node.js](https://nodejs.org) 20.12 or newer. There are no packages to install.

```bash
npm run dev      # open http://localhost:3000
npm test         # automated tests
npm run train    # rebuild the model after you edit anything in data/
```

Do not open `public/index.html` by double-clicking it. The page needs the server.

## The dataset (`data/`)

| File | Contents |
| --- | --- |
| `ingredients.csv` | 80 ingredients: unit, price per unit in pesos, category, food group, Tagalog/English aliases, source of the price, and for pantry items the pack (label, size in recipe units, price) |
| `pack_sizes.csv` | How every ingredient is bought: the pack label ("pouch (200 ml)", "250 g", "1 can"), how many recipe units one pack holds, and for 20 pantry items which SukiGrocer product sets the price |
| `price_mapping.csv` | How each PSA commodity becomes an ingredient price (which commodity, unit conversion) |
| `psa_prices_used.csv` | The raw PSA values that the prices were calculated from |
| `dishes.csv` | 113 Filipino dishes for one person: which meals they suit, a short description, the ingredients with amounts (`Rice:1.5\|Eggs:1`) and where the dish came from. 45 are hand-written and 68 were imported from a public recipe dataset |
| `da_prices.csv` | The DA price values (10 December 2026) used for sugar, cooking oil, string beans and saba banana |
| `suki_prices.csv` | The 37 SukiGrocer products (from the AnoMura catalog, 13 December 2026) that 28 packaged-food prices were calculated from, with pack price, price per kg or litre, and whether the item was in stock |
| `pantry_labels.csv` | 322 typed examples ("itlog", "kamatis", "laptop") with the correct ingredient, or `NONE`. Used to tune and test the matcher |

### Where the prices come from

76 of the 80 ingredients use **real, dated prices**: 48 from government sources and 28 from an online grocery.

- **41 from the Philippine Statistics Authority (PSA):** the [PSA OpenSTAT Retail Prices](https://openstat.psa.gov.ph/Database/Prices/Retail-Prices) tables, 2018-based (New Geographic Code), downloaded December 2026. These cover rice, eggs, chicken, pork, beef, shrimp, squid, mussels, fish, chicken liver and gizzard, most vegetables, calamansi, garlic, onion, ginger and coconut milk.
- **7 from the Department of Agriculture (DA):** the *Retail Price of Selected Agri-fishery Commodities at NCR Markets* report of 10 December 2026 (`data/da_prices.csv`). It supplies string beans, saba banana, bell pepper, chili, celery, broccoli and cauliflower, which have no NCR price in the PSA tables. The DA prices for sugar and palm oil are kept in `da_prices.csv` for comparison, but those two items are priced as packs (below).
- **28 from SukiGrocer, an online grocery for Metro Manila,** through the open data of [AnoMura](https://anomura.today) (`catalog.json`, dated 13 December 2026). These are packaged goods that the government reports do not cover. 20 are priced as whole packs (below) and 8 per can, pack or piece: pancit canton, instant noodles, canned sardines, canned tuna, corned beef, luncheon meat, hotdog and longganisa. This is a shop price, not an official statistic. We use the regular price (not the sale price). Some items were out of stock on that day, and the price shown is the last one seen. `suki_prices.csv` shows which. Source data: AnoMura, https://anomura.today/data (the site says its data may be used in an article, a class, a spreadsheet or your own app; the licence for the price data is not stated, so credit it and ask the developer before publishing the app widely).

- **Place:** NCR. If NCR had no price for an item (okra and malunggay), the Philippines average is used and the `source` column says so.
- **Period:** for PSA, the average of September, October and November 2026 (the latest full months), so one odd month does not move a price. The DA prices are the average of one day, 10 December 2026.
- **Conversion:** PSA prices are per kilogram or per piece. `data/price_mapping.csv` says which PSA commodity each ingredient uses and how it was converted, for example garlic at 4 g per clove, or 1 cup of cooked rice as 62 g of raw rice. These weights are our own assumptions.
- **Stand-ins:** pork is the average of kasim, liempo and pork with bones; ground pork uses the kasim price, because PSA has no ground pork.
- **Check the numbers:** `data/psa_prices_used.csv` lists every PSA value that was used, and the `source` column of `ingredients.csv` explains each price.
- **Repeat it:** download a new `catalog.json` from AnoMura, run `node train/extract_suki.js catalog.json`, then `node train/update_prices.js <folder with the PSA CSV files>`, then `npm run train`.
- **Assumed weights for the SukiGrocer items** (also in `price_mapping.csv`): one tablespoon is 15 ml of liquid; one teaspoon of salt is 6 g and of ground pepper 2.3 g; one tablespoon of peanut butter is 16 g and of cocoa 5 g; one hotdog is 50 g; one can of luncheon meat is 165 g; one dried bay leaf is 0.3 g; one pack of longganisa is 6 pieces.

### Shop amounts and whole packs

You cannot buy 38 g of pork or half a can of sardines, so **every ingredient is bought in a normal shop amount**, and the plan shows what to buy, not just what the recipe uses. For example "Pork, 250 g (uses 57 g)" or "Sardines, 1 can".

- **Pantry items** (cooking oil, soy sauce, vinegar, fish sauce, salt, pepper, bay leaf, sugar, peanut butter, cocoa, sinigang mix, evaporated milk, macaroni, oats, tomato sauce, oyster sauce, butter, flour, cornstarch, spaghetti) are whole packs with the SukiGrocer pack price, for example "Soy sauce, 1 pouch (200 ml) ₱12". They use the small, cheap sizes that a student would buy.
- **Everything else** has a shop amount in `pack_sizes.csv`: ¼ kg for pork, beef, chicken and most fish, 100 g for shrimp and liver, 100 to 250 g for vegetables, whole pieces for onion, tomato, eggplant and sayote, 1 can for canned food, 1 head of garlic, 1 kg of rice, one pack of tuyo. Their pack price is the market price per unit × the amount, so it follows the PSA, DA and SukiGrocer prices above.
- **A pack is paid for the first time the plan needs it.** The rest covers later meals ("uses 38 g", "already bought"). A new pack is bought only when the first one runs out (`applyPacks` in `public/grocery.js`).
- Because food is bought once, the **budget covers the whole plan** (daily budget × number of days). The first day, which buys the packs, costs more than later days. The planner keeps money back for the later days. At about ₱150 a day a 3-day plan fits. Below that, or for a single day, the page says by how much the plan is over.
- A swapped meal reuses packs that other meals of the plan already buy.
- The shop amounts and the weights behind them (for example 250 g for one tilapia) are our own assumptions. Change them in `pack_sizes.csv`, then run `node train/update_prices.js` and `npm run train`.

**Cross-check.** The two sources agree for staples such as rice, fish and squash. They differ for some vegetables, because PSA is a three-month average and the DA figure is one day, and the DA report lists several vegetable prices that vary a lot between markets. Cabbage is left out of this table because the DA report gives very different cabbage prices on different pages.

| Item (PHP per kg) | PSA, NCR, Sep-Nov 2026 average | DA, NCR, 10 Dec 2026 average | Difference |
| --- | --- | --- | --- |
| Rice, well-milled | 53 | 49 | -8% |
| Galunggong | 308 | 294 | -5% |
| Bangus | 263 | 245 | -7% |
| Tilapia | 162 | 154 | -5% |
| Tomato | 116 | 84 | -28% |
| Eggplant | 121 | 87 | -28% |
| Bitter gourd | 139 | 94 | -32% |
| Squash | 63 | 60 | -5% |
| Calamansi | 106 | 163 | +53% |
| Garlic (imported) | 156 | 149 | -5% |
| Ginger | 184 | 179 | -3% |
| Red onion | 125 | 152 | +21% |

**4 ingredients are still estimates** (marked `estimate` in the `source` column): pandesal, loaf bread, tuyo and tofu. None of the sources above lists them. Ask a local bakery or palengke, or use the DTI SRP Bulletin, and say so in your report.

## How it works

```
Browser (public/)  ->  POST /api/plan (api/plan.js)  ->  lib/planner.js
                   <-  JSON plan                      <-   |- lib/matcher.js   (trained model: model/matcher.json)
                                                           |- lib/optimizer.js (search over model/dataset.json)
```

1. The browser sends the budget, days and pantry to `/api/plan`.
2. The server checks the input.
3. **Matcher:** each pantry entry is turned into features (whole words plus 3 and 4 letter chunks), weighted by TF-IDF and compared with every known ingredient name and alias by cosine similarity. The best match counts only if its score reaches a threshold. Entries that match nothing are listed as "not recognised".
4. **Planner:** for each day it tries every breakfast + lunch + dinner combination, drops those that do not fit the money still available for the plan and keeps the best score. Days are planned one after another. Packs are paid for once (see "Whole packs").
5. The page draws the meal cards and builds the grocery list from them, so the list updates after a swap.

### How the planner scores a day

| Term | Effect |
| --- | --- |
| Protein in 2 meals, vegetables or fruit in 2 meals | Rewards a balanced day (more than 2 adds nothing) |
| Share of the meal price already covered by the pantry | Rewards using what you have |
| Distance from 75% of the money available per day | A bigger budget buys better meals, and 25% stays as a buffer |
| Dish used on an earlier day | Penalty, for variety |
| Same protein (egg, chicken...) twice in a day or again on later days | Penalty, for variety |
| Dish in the "avoid" list (Regenerate / Swap) | Penalty, so you see something new |

The weights are in `WEIGHTS` at the top of `lib/optimizer.js`. The planner is deterministic: the same request gives the same plan.

If no combination fits the budget, the planner returns the cheapest plan and the page shows by how much it is over.

## Imported dishes

68 of the 113 dishes come from the public dataset [joackimagno/FILIPINO_RECIPES_2K](https://huggingface.co/datasets/joackimagno/FILIPINO_RECIPES_2K) on Hugging Face (1,988 recipes, downloaded December 2026). `train/import_recipes.js` did the work:

1. It reads each ingredient line (for example "3 lbs. pork hocks cleaned") and finds the amount, unit and name.
2. The **trained pantry matcher** maps the name to an ingredient in `ingredients.csv`. Meat, fish and vegetables must match with a score of at least 0.7.
3. It converts the amount to our unit (pounds to grams, cups to ml and so on) and divides by the number of servings, so each dish is for one person. Rice is added to lunch and dinner dishes, as in the hand-written dishes.
4. It drops a recipe if any ingredient could not be matched or converted, if the dish name is not backed by its main ingredient, or if the cost is outside ₱15 to ₱95 per serving.

Only **1,988 recipes to 77 usable ones** survived the second import (after adding beef, shrimp, squid, mussels, bell pepper, chili, tomato sauce, oyster sauce, butter, flour and more to the table), because most recipes still need things outside our table (mushrooms, cheese, noodles, spices). In two rounds we read the usable recipes and kept 68 that are clearly correct and different from each other, and left out ones with a missing main ingredient (for example a dinuguan without blood or a tuna sinigang without tuna). Run it yourself with:

```bash
python3 -c "import pandas as pd; pd.read_parquet('train-00000-of-00001.parquet').to_csv('recipes.csv', index=False)"
node train/import_recipes.js recipes.csv            # shows the list, changes nothing
node train/import_recipes.js recipes.csv --only="Dish A|Dish B" --apply
npm run train
```

**License warning.** The dataset page shows no license and its README is empty, and the recipe text looks like it was copied from a recipe website. For this reason we use **only ingredient names and amounts**, which are facts. The instruction text is not copied, and each imported dish has a short description written by the script. Cite the dataset in your report and tell your teacher the license is unknown.

## Training the matcher (`npm run train`)

`train/train.js` does this:

1. Reads and validates the CSV files (unknown ingredients, bad prices and so on stop the script with a clear message).
2. Writes `model/dataset.json`, which the planner reads.
3. **Fits** the matcher: learns the TF-IDF weight of every feature from the 259 known names and aliases.
4. **Tunes** the acceptance threshold on 60% of `pantry_labels.csv`.
5. **Tests** on the other 40%, which the model was not tuned on, and on randomly damaged spellings.
6. Writes `model/matcher.json` (including these results).

Latest results:

| Measure | Result |
| --- | --- |
| Tuning set (137 examples) | 93.4% correct |
| Held-out test (127 examples) | 97.6% correct |
| Held-out test, only spellings not in the dataset (64) | 95.3% correct |
| Real ingredients recognised | 98.3% |
| Non-ingredients rejected ("laptop", "shampoo") | 90.0% |
| Names with one random typo (344) | 93.6% correct |

Be honest about these numbers in your report: the labelled set was written by us and is small, so treat them as a guide, not a guarantee. A better score needs more real examples in `pantry_labels.csv`.

Typical mistakes are very short inputs ("sal" for salt) and look-alike non-foods ("mango" can still look like "mung beans").

## Improving it

- **Remaining estimates:** replace the 4 estimated prices in `ingredients.csv` (pandesal, loaf bread, tuyo, tofu) with prices from a local shop or the DTI SRP Bulletin.
- **More dishes:** add rows to `dishes.csv`. Only use ingredients that exist in `ingredients.csv`. Plans with very large budgets cost less than the budget, because the dishes cost at most about ₱95 each.
- **More matcher examples:** add rows to `pantry_labels.csv`, for example the spellings people actually type.
- Run `npm run train` and `npm test` after every change.

## Files

| File | What it does |
| --- | --- |
| `public/index.html`, `styles.css` | Page layout and design |
| `public/app.js` | Form, meal cards, saved plans, theme |
| `public/grocery.js` | Cost totals and grocery list |
| `api/plan.js` | Backend route and request limit |
| `lib/planner.js` | Input checks, pantry reading, plan building |
| `lib/matcher.js` | The pantry matcher (features, TF-IDF, similarity) |
| `lib/optimizer.js` | The budget search and scoring |
| `lib/csv.js` | Small CSV reader |
| `train/train.js` | Validates data, trains and tests the matcher |
| `train/update_prices.js` | Fills in ingredient prices from the PSA CSV files, the DA values and the SukiGrocer values |
| `train/extract_suki.js` | Pulls the chosen SukiGrocer products out of the AnoMura `catalog.json` into `data/suki_prices.csv` |
| `train/import_recipes.js` | Imports dishes from the Filipino recipe dataset (see "Imported dishes") |
| `data/` | The datasets you edit |
| `model/` | Files made by `npm run train`. Commit them: the server reads them |
| `dev-server.js` | Local testing only |
| `test/` | Automated tests |

## Put it on GitHub

Create an empty repository on GitHub, then run this inside the project folder:

```bash
git init
git add .
git commit -m "BaratoMeal"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/baratomeal.git
git push -u origin main
```

## Deploy to Vercel

1. Sign in to [vercel.com](https://vercel.com) with GitHub.
2. Choose **Add New > Project** and import the repository.
3. Keep the framework preset as **Other**. Leave the build settings empty.
4. Choose **Deploy**. No environment variables are needed.
5. Open the public URL in a private window and make a plan.

Make sure `model/dataset.json` and `model/matcher.json` are committed. If you change a CSV file, run `npm run train` and commit the new model files before you deploy.

## API

`POST /api/plan` with JSON:

```json
{ "mode": "plan", "budget": 150, "days": 3, "pantry": ["Rice", "itlog"], "avoid": [] }
```

For a swap, use `"mode": "swap"` and add `"mealType": "lunch"` and `"mealBudget": 60`. The reply also lists `unmatched`, the pantry entries the matcher did not recognise.

## Limitations

- Prices are PSA averages for September to November 2026 in NCR (41 ingredients), a DA report of one day (7 ingredients), SukiGrocer online prices of one day (28 ingredients) or hand-written estimates (4 ingredients), not live shop prices. Your local market may differ.
- Only 113 dishes, so plans repeat after a week or so, and large budgets are not fully used.
- Food is priced in shop amounts bought once per plan. The plan does not track leftovers for the next plan, so a second plan buys everything again unless you tick what you already have.
- Because of shop amounts, a very low budget (below about ₱150 a day for 3 days, or about ₱200 for one day) cannot be met.
- The planner picks dishes day by day, so it is not guaranteed to find the best possible week.
- Nutrition is a simple rule (protein and vegetables or fruit), not a dietitian's analysis.
- Saved plans stay in one browser. There are no user accounts.
- The request limit is basic and resets when the server restarts.
- Always check ingredients if you have food allergies.
