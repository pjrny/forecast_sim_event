# Festival Forecaster v1.3 — Accuracy then UX

Deterministic P&L from Oscar’s **Tool Music + Camping Festival Master Budgeting Tool**, Monte Carlo bands with a **patron-journey presentation** (ROS gate + OPS/CROWD feeds), competitor matches, SVG poster, blank ops `.xlsx` pack, **`odoo_event_import.csv`**, optional RFID/POS + Safety/Weather + **Sponsors/Booths**, and **Odoo-style ticket tiers** that default-reconstruct sheet **K22**.

**Not** the old ratio-hack demo (see `archived_demo/`).

## Run locally

```bash
python3 -m http.server 4173
# open http://127.0.0.1:4173/
```

`festivals.json` (~6.9MB, no contact fields) loads via `fetch` — static HTTP server required. SheetJS CDN for workbooks.

## AX stepper (Attendee Patron Journey)

1. **Profile** — event card, N, optional Limit Registrations  
2. **Tickets** — K7/K6/K8 + optional tier table + live K22  
3. **Prep** — wizard modifiers, accordion RFID / Safety-Weather / Sponsors, assumption ledger  
4. **ROS** — Confirm required before MC  
5. **Numbers + journey** — P10/P50/P90 first, then rail/OPS/CROWD  
6. **Competitors + debrief** — stale badge: *month-day; listing year may be stale*  
7. **Pack** — poster, blank `.xlsx`, `odoo_event_import.csv`

Sticky header KPIs: **K22 · G3 · K24 · K47**. Yellow banner when live ≠ raw sheet. **Reset to sheet N=7888** restores raw KPIs (wizard/addons off).

## Ticket tiers → K22

Default reconstruct (camping mix unchanged):

- **GA Camper** price = K14 = `ticket + camp_fee + 0.03*(ticket+camp_fee) + 3`, qty = `N × K8`  
- **GA Non-camper** price = K19 = `ticket + 0.03*ticket + 1`, qty = `N × (1−K8)`  
- `Σ(qty×price) ≡ sheet K22`

Optional camp-separate: `Σ(qty×price) + camp_fee×N×p_camp`. If tiers ON and qty sum ≠ N → error, MC blocked. **Max + sales window** affect MC attendance shocks only (ASSUMPTION).

## Verify

```bash
node scripts/verify_engine.js
node scripts/verify_rfid.js
node scripts/verify_safety_weather.js
node scripts/verify_tiers.js
node scripts/verify_event_draft.js   # event-draft.v1 + ban filter + mock Worker round trip
node scripts/verify_k2_vs_n.js       # v1.5: K2 / sales tax vs workbook recalculated at N=5000/7888/12000/20000
node scripts/verify_presets.js       # v1.5: default preset ≡ Master Budget; all 12 combos run MC
python3 reconcile.py
node scripts/verify_snapshots.js     # v1.7: snapshot.v1 validate/eval/promotion + default sim ≡ Master Budget + baseline grid
python3 scripts/bake_data.py         # after editing any *_model.json → js/baked_data.js
```

## v1.7 — calibration snapshots + MC benchmarks

- **data/snapshots/** — one snapshot.v1 JSON per real event (budget / talent / revenue / outcome blocks, each optional with its own confidence). Schema + field mapping: [docs/SNAPSHOTS.md](docs/SNAPSHOTS.md). Three EXAMPLE (fictional) fixtures are for tests only.
- **node scripts/snapshot_eval.js** — configures the sim from each snapshot's known inputs, runs deterministic + MC, scores only the fields present (error %, inside P10–P90?) → reports/snapshot_eval.{json,md} per snapshot and per event type × size band. --promote <id> writes an inactive preset template for a budget-complete snapshot (never edits presets_model.json).
- **node scripts/benchmark_mc.js** — fixed-seed grid (4 types × 1k/5k/15k/40k × 0/50/100% lineup) → benchmarks/baseline.json; --compare <ref> runs the ref in a git worktree and flags shifts over a threshold. Run on every simulator PR.
- No js/ or *_model.json changes: the default simulator and the N=7888 reconcile are untouched.

## v1.5 — audit fixes + presets

- **K2 follows N** like the sheet: per-ticket cells that are `=C/K1` recompute at each N (`be_mode: per_N` in `budget_model.json`); hand-typed cells (B9=3, F13=14, B54, B80…) stay constant. Sales tax C80 = B80×K1×K2×0.15 follows. Quirks kept: F58 sums F47:F53 only.
- **RFID add-on** uses the Basic Scenario Calculator row-6 formulas: stations × show days, labor × active days, shipping/per diem per traveler (W5 = 500 + 55×H). Sheet example reproduces AQ6 = $47,025. Truss dropped (no formula uses O5).
- **Presets** (step 1): event model (multi-day camping = Master Budget · city · homegrown · build-a-city) × lineup booked (0% · 50% · 100%). Values live in `presets_model.json`; each is WORKBOOK or ASSUMPTION with a reason and shows in the Assumption ledger.

RFID / Safety-Weather / Sponsors **off** leave Master Budget G3/K47 unchanged. Marketing slider is labeled **ASSUMPTION / not G6:G33**.

## Create this event (event-draft.v1)

At the end of the flow (step 7) there are two buttons:

- **Create free event (pay at door)**: enabled only when the ROS is confirmed and the draft passes `validateEventDraft()` (name, start < end, IANA timezone, venue name/street/city/state/ZIP, capacity > 0). Missing items are listed under the button.
- **Create paid event**: links to `https://www.pjrny.com/#Contact-us`.

`js/event_draft.js` → `buildEventDraft(state)` produces:

| Field | Source | Odoo |
|---|---|---|
| `name`, `start`/`end` (local `YYYY-MM-DDTHH:mm`, no offset), `timezone` | wizard profile (+ start/end time) | `name`, `date_begin`/`date_end`, `date_tz` |
| `venue{name,street,city,state,zip}` | wizard | address partner |
| `capacity` | Limit Registrations if set, else N | `seats_max` |
| `tags` | type, subtype, genre, `Camping`, `Cashless <mode>`, sanitized to the schema pattern and deduped case-insensitively | `tag_ids` |
| `tickets` | `GA – Pay at Door $<GA price>` price 0, max = capacity; `VIP – Pay at Door $<price>` only if a VIP tier exists | event tickets ($0) |
| `lineup[{name,start,end}]` (no `stage`: canonical schema forbids extra keys; sets must fall inside start..end) | **act rows only** of the confirmed ROS (`first_set`/`last_set`/`set`/`act`/`headliner`, `kind:"act"` or `artist`) | tracks (`name` is `''` for auto-generated slots like "First set Day 1"; only organizer-typed names are sent) |
| `forecast{p10,p50,p90,p_profit,break_even_ticket,pnl_by_dept,assumption_ledger}` | MC + engine + ledger | **D1 only, never Odoo** (`odooFields()` strips it) |

Canonical schema: `docs/event-draft.v1.schema.json` + `docs/EVENT_DRAFT.md`, copied from `pjrny/Events-Patron-Journey-Organizer@5e5ce44` (see `docs/event-draft.v1.schema.SOURCE.json`). `validateEventDraft()` runs local rules **and** the canonical schema (`js/schema_lite.js`, zero-dep). After re-fetching the schema, run `node scripts/sync_schema.js` to regenerate the browser bundle `js/event_draft_schema.js`.

**Transport** (`js/create_event.js`, no cookies):

```js
window.FORECASTER_CONFIG = {
  WORKER_BASE: "https://events-patronjourney.message-0ad.workers.dev", // default ("" = same origin)
  SAME_ORIGIN_SIGNED_IN: false,                 // true when served as the Worker's Simulate tab
  PAID_EVENT_URL: "https://www.pjrny.com/#Contact-us",
};
```

- Signed out (embed on www.pjrny.com): `POST {WORKER_BASE}/api/drafts` → `{draft_id, claim_token}`, then `window.open({WORKER_BASE}/claim?draft=…&t=…)`.
- Signed in (same origin): `POST /api/organizer/drafts` → `{draft_id}`, then `POST /api/organizer/drafts/:id/create` → `{odoo_event_id, dashboard_url, public_url}` and redirect to `dashboard_url`.
- Inputs autosave to localStorage (`festival_forecaster_v1_draft`) and restore on load, so signed-out users keep their work.

**Mock Worker** for local testing: `node scripts/mock_worker.js 8787` (implements all of the above; validates drafts, forces $0 tickets, stores forecast separately).

## Crowd feed ban filter

`js/crowd_ban_filter.js` is a pure UMD module shared with the organizer Worker: `check(line, {realNames})` → `{ok, reasons}`. Categories: real_name (hook list), minors_sexual, sexual, drug_howto, assault_od, doxxing (phones, emails, street addresses, SSN-like, @handles), slur. `CrowdBank.filterBanned` applies it to the curated bank, and `CrowdBank.acceptGenerated(lines, …)` keeps only passing Worker-generated lines and tops up from the curated bank.

## Branch

`v1.4-event-draft` (from `v1.3-accuracy-ux`)

Events are always created **unpublished**: the client strips any `publish` key and calls `/create` with `{}`. Publish from the dashboard.
