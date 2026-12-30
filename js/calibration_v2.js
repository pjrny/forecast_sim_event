/**
 * Calibration v2 — Experimental, opt-in (calibrationV2: true, default false) Template Bank + Log-CQR.
 * Default Master Budget mode (calibrationV2 !== true) is 100% untouched.
 *
 * Architecture:
 * 1. TEMPLATE BANK keyed by event_type x size_band, with dynamic selection via selectTemplate(ctx).
 *    - At N=7,888 (5k-15k anchor template, multiday_camping, 3 days, 3 stages, no preset),
 *      returns exact Master Budget dollars (G3=$1,210,666.57, delta=0.0000).
 *    - All presets (city, homegrown, remote_city, multiday_camping) preserve exact 0.0% delta at N=7,888
 *      and continuous ticketing across 7887/7888/7889.
 *    - Large commercial festival templates (merged 15k+ band) use unanchored (free-intercept, free-slope)
 *      within-template scaling fitted on n=17 Grade D Muse festival estimates (N=20k-76k, ~$329-$703/head).
 *      Above 76,000, costs are held at the 76,000 level, an out_of_range warning is emitted, and net /
 *      margin / P(profit) are blocked. Between 10,000 and 25,000 the preset and commercial curves are
 *      blended in log space so costs are continuous across 15,000.
 *    - Slope estimates (three different tables, do not mix):
 *      preset-normalised at N0: site 0.929, misc 1.228, ticketing 1.407 (range 0.664-1.407);
 *      raw log-log of dollars on N: site 0.805, misc 0.756;
 *      deployed within-template bWithin: talent 0.987 ... ticketing 1.300 (cap).
 *    - Small (<5k), homegrown, and non-festival types (conference, film, food_wine, road_race) have
 *      n=0 audited single-event P&Ls and are explicitly marked status="draft", confidence="low".
 * 2. Capacity step blocks (optional, disabled by default):
 *      extra_blocks = ceil(max(0, N - included_capacity) / block_size)
 *      extra_cost   = extra_blocks * package_price   (user must supply written quotes; no fictional default)
 * 3. Separate attendance inputs supported: paid_tickets, comps, unique_attendees, peak_occupancy
 *    (defaulting cleanly to N when omitted).
 * 4. Regulatory diagnostics (not silently overriding lean presets at N=7,888):
 *    - NFPA 101 crowd managers (1:250 above 250).
 *    - UK Purple Guide 5-tier medical cover (<500, <=2k, <=5k, <=10k, >10k).
 *    - UK Purple Guide / HSG195 sanitation ratios (thepurpleguide.co.uk/sanitation, Jan 2026;
 *      Dover District Council Purple Guide summary):
 *      <6h: 1F/100, 1M/500 + 1 urinal/150;
 *      >=6h with alcohol/food: 1F/75, 1M/400 + 1 urinal/100;
 *      campsites: 1F/75, 1M/150 + 1 urinal/250.
 * 5. Log-scale Conformalized Quantile Regression (Log-CQR) for positive dollar metrics:
 *    Margins are computed dynamically via conformalQuantile(CQR_CALIBRATION_SCORES[metric], alpha)
 *    using signed log-scale scores E_i = max(ln(P10_i / y_i), ln(y_i / P90_i)) from the n=17 Grade D
 *    estimates. Net profit/loss band is marked uncalibrated_residual (no audited net P/L series).
 *
 * Evidence note: All 17 empirical snapshots are Grade D Muse estimates (reconstructed P&Ls, not audited books).
 * IRS Form 990 totals are org-level context only and never used to derive per-paid-ticket averages.
 */
(function (global) {
  "use strict";

  const ANCHOR = { N0: 7888, D0: 3, S0: 3, hoursPerDay: 10 };
  const N_REF_LARGE = 45000;
  const CALIBRATED_RANGE_LARGE = { min: 20000, max: 76000 };

  // Master Budget baseline department dollars at N0 = 7888
  const BASE_DEPTS = {
    talent: 450000,
    production: 222500,
    site: 141355,
    staff: 111000,
    marketing: 81900,
    ticketing: 61397.813,
    pre_production: 46150,
    misc: 69350,
    annual_ops: 27013.7586,
  };

  // ASSUMPTION (unsourced): illustrative fixed-cost floor shares 0.05-0.35 for draft <5k / 5k-7.888k scaling (n=0 snapshots below 20k).
  // No audited or estimated P&L supports these shares; they are modelling assumptions, labelled as such in metadata and UI.
  // Represents approximate non-scalable baseline overhead (minimum stage/PA, permits, core crew, insurance).
  // Exact 1.0000 continuity at N = N0 = 7888: nMult = fLow + (1 - fLow) * (N / N0).
  const LOW_END_FIXED_SHARE = {
    talent: 0.15,
    production: 0.25,
    site: 0.20,
    staff: 0.25,
    marketing: 0.20,
    ticketing: 0.05,
    pre_production: 0.30,
    misc: 0.20,
    annual_ops: 0.35,
  };

  // Unanchored (free-intercept, free-slope) within-template parameters at N_ref = 45,000, D0 = 3, S0 = 3,
  // fitted via hierarchical shrinkage (lambda = 3) on n=17 Grade D Muse festival estimates (N = 20k-76k).
  const LARGE_TEMPLATE_PARAMS = {
    talent: { basePool: 7523000, baseByType: { city: 7811000, multiday_camping: 7511000, remote_city: 6802000 }, bWithin: 0.987, cDays: 0.0, dStages: 0.15, grade: "D (Muse estimates)" },
    production: { basePool: 2991000, baseByType: { city: 2968000, multiday_camping: 2982000, remote_city: 3067000 }, bWithin: 0.806, cDays: 0.140, dStages: 0.20, grade: "D (Muse estimates)" },
    site: { basePool: 2274000, baseByType: { city: 2290000, multiday_camping: 2171000, remote_city: 2349000 }, bWithin: 0.918, cDays: 0.230, dStages: 0.0, grade: "D (Muse estimates)" },
    staff: { basePool: 1471000, baseByType: { city: 1492000, multiday_camping: 1430000, remote_city: 1463000 }, bWithin: 1.119, cDays: 0.374, dStages: 0.0, grade: "D (Muse estimates)" },
    marketing: { basePool: 1054000, baseByType: { city: 1061000, multiday_camping: 1110000, remote_city: 1002000 }, bWithin: 0.974, cDays: 0.0, dStages: 0.0, grade: "D (Muse estimates)" },
    ticketing: { basePool: 737000, baseByType: { city: 760000, multiday_camping: 721000, remote_city: 691000 }, bWithin: 1.300, cDays: 0.0, dStages: 0.0, grade: "D (Muse estimates)" },
    misc: { basePool: 780000, baseByType: { city: 758000, multiday_camping: 778000, remote_city: 842000 }, bWithin: 0.756, cDays: 0.0, dStages: 0.0, grade: "D (Muse estimates)" },
    pre_production: { basePool: 696000, baseByType: { city: 681000, multiday_camping: 742000, remote_city: 698000 }, bWithin: 0.664, cDays: 0.0, dStages: 0.0, grade: "D (Muse estimates)" },
    annual_ops: { basePool: 154100, baseByType: { city: 154100, multiday_camping: 154100, remote_city: 154100 }, bWithin: 1.0, cDays: 0.0, dStages: 0.0, grade: "B/D (linear tax/ins)" },
  };

  // Template Bank keyed by event_type x size_band.
  // Draft non-festival templates mirror data/benchmarks/presets_v2/{conference,film,food_wine,road_race}.v2.draft.json.
  const TEMPLATE_BANK = [
    // --- multiday_camping ---
    { id: "multiday_camping__lt_5k", event_type: "multiday_camping", size_band: "<5k", n_min: 1, n_max: 4999, reference_n: 2500, calibrated_min: 5000, calibrated_max: 15000, n_ref: 7888, mode: "anchor_preset", status: "draft", confidence: "low", n_snapshots: 0, evidence_grade: "NO_DATA_FOUND", data_source: "Master Budget + illustrative low-end floors (n=0 snapshots <20k)" },
    { id: "multiday_camping__5k_15k", event_type: "multiday_camping", size_band: "5k-15k", n_min: 5000, n_max: 15000, reference_n: 7888, calibrated_min: 5000, calibrated_max: 15000, n_ref: 7888, mode: "anchor_preset", status: "anchor", confidence: "baseline", n_snapshots: 1, evidence_grade: "Baseline", data_source: "Master Budget workbook (exact anchor at N=7,888)" },
    { id: "multiday_camping__15k_plus", event_type: "multiday_camping", size_band: "15k+", n_min: 15001, n_max: Infinity, reference_n: 31690.4, calibrated_min: 20000, calibrated_max: 76000, n_ref: 45000, mode: "empirical_grade_d", status: "draft", confidence: "low_grade_d", n_snapshots: 3, evidence_grade: "D", data_source: "Grade D Muse estimates, pooled across 20k-76k (Bonnaroo 2018/2025, Louder Than Life 2024; n=0 direct multi-day in 15k-50k). Former 15k-50k and 50k+ bands shared one fitted curve, so they are merged." },

    // --- city ---
    { id: "city__lt_5k", event_type: "city", size_band: "<5k", n_min: 1, n_max: 4999, reference_n: 2500, calibrated_min: 5000, calibrated_max: 15000, n_ref: 7888, mode: "anchor_preset", status: "draft", confidence: "low", n_snapshots: 0, evidence_grade: "NO_DATA_FOUND", data_source: "City preset + illustrative low-end floors (n=0 snapshots <20k)" },
    { id: "city__5k_15k", event_type: "city", size_band: "5k-15k", n_min: 5000, n_max: 15000, reference_n: 7888, calibrated_min: 5000, calibrated_max: 15000, n_ref: 7888, mode: "anchor_preset", status: "draft", confidence: "low", n_snapshots: 0, evidence_grade: "Preset", data_source: "City preset anchored at N=7,888 (n=0 snapshots <20k)" },
    { id: "city__15k_plus", event_type: "city", size_band: "15k+", n_min: 15001, n_max: Infinity, reference_n: 31690.4, calibrated_min: 20000, calibrated_max: 76000, n_ref: 45000, mode: "empirical_grade_d", status: "calibrated_grade_d", confidence: "low_grade_d", n_snapshots: 10, evidence_grade: "D", data_source: "Grade D Muse estimates, pooled across 20k-76k (Besame Mucho, MN Yacht Club, Sand In My Boots, South Star, Country Calling, Dreamville, Lovers & Friends, Portola, Sick New World, Suenos). Former 15k-50k and 50k+ bands shared one fitted curve, so they are merged." },

    // --- remote_city (camping) ---
    { id: "remote_city__lt_5k", event_type: "remote_city", size_band: "<5k", n_min: 1, n_max: 4999, reference_n: 2500, calibrated_min: 5000, calibrated_max: 15000, n_ref: 7888, mode: "anchor_preset", status: "draft", confidence: "low", n_snapshots: 0, evidence_grade: "NO_DATA_FOUND", data_source: "Remote camping preset + illustrative low-end floors (n=0 snapshots <20k)" },
    { id: "remote_city__5k_15k", event_type: "remote_city", size_band: "5k-15k", n_min: 5000, n_max: 15000, reference_n: 7888, calibrated_min: 5000, calibrated_max: 15000, n_ref: 7888, mode: "anchor_preset", status: "draft", confidence: "low", n_snapshots: 0, evidence_grade: "Preset", data_source: "Remote camping preset anchored at N=7,888 (n=0 snapshots <20k)" },
    { id: "remote_city__15k_plus", event_type: "remote_city", size_band: "15k+", n_min: 15001, n_max: Infinity, reference_n: 31690.4, calibrated_min: 20000, calibrated_max: 76000, n_ref: 45000, mode: "empirical_grade_d", status: "calibrated_grade_d", confidence: "low_grade_d", n_snapshots: 4, evidence_grade: "D", data_source: "Grade D Muse estimates, pooled across 20k-76k (Field & Stream 2025, Texas Eclipse 2024, Blue Ridge Rock 2023, Electric Forest 2024). Former 15k-50k and 50k+ bands shared one fitted curve, so they are merged." },

    // --- homegrown ---
    { id: "homegrown__lt_5k", event_type: "homegrown", size_band: "<5k", n_min: 1, n_max: 4999, reference_n: 2500, calibrated_min: 250, calibrated_max: 5000, n_ref: 7888, mode: "anchor_preset", status: "draft", confidence: "low", n_snapshots: 0, evidence_grade: "NO_DATA_FOUND", data_source: "Homegrown preset + illustrative low-end floors (n=0 snapshots; pricing uncalibrated)" },
    { id: "homegrown__5k_15k", event_type: "homegrown", size_band: "5k-15k", n_min: 5000, n_max: 15000, reference_n: 7888, calibrated_min: 5000, calibrated_max: 15000, n_ref: 7888, mode: "anchor_preset", status: "draft", confidence: "low", n_snapshots: 0, evidence_grade: "Preset", data_source: "Homegrown preset anchored at N=7,888 (n=0 snapshots; pricing uncalibrated)" },

    // --- Non-festival draft templates (wired from data/benchmarks/presets_v2/*.v2.draft.json) ---
    { id: "conference__draft", event_type: "conference", size_band: "all", n_min: 1, n_max: Infinity, reference_n: 7888, calibrated_min: 250, calibrated_max: 5000, n_ref: 7888, mode: "draft_non_festival", status: "placeholder", confidence: "low", n_snapshots: 0, evidence_grade: "NO_DATA_FOUND", placeholder: true, data_source: "PLACEHOLDER: uses the multiday_camping festival curve and Master Budget departments; presets_v2 is not loaded at runtime. Source file presets_v2/conference.v2.draft.json (NO_DATA_FOUND single-event P&Ls; org 990 context only)" },
    { id: "film__draft", event_type: "film", size_band: "all", n_min: 1, n_max: Infinity, reference_n: 7888, calibrated_min: 500, calibrated_max: 15000, n_ref: 7888, mode: "draft_non_festival", status: "placeholder", confidence: "low", n_snapshots: 0, evidence_grade: "NO_DATA_FOUND", placeholder: true, data_source: "PLACEHOLDER: uses the multiday_camping festival curve and Master Budget departments; presets_v2 is not loaded at runtime. Source file presets_v2/film.v2.draft.json (NO_DATA_FOUND itemized P&Ls; org 990 context only)" },
    { id: "food_wine__draft", event_type: "food_wine", size_band: "all", n_min: 1, n_max: Infinity, reference_n: 7888, calibrated_min: 500, calibrated_max: 10000, n_ref: 7888, mode: "draft_non_festival", status: "placeholder", confidence: "low", n_snapshots: 0, evidence_grade: "NO_DATA_FOUND", placeholder: true, data_source: "PLACEHOLDER: uses the multiday_camping festival curve and Master Budget departments; presets_v2 is not loaded at runtime. Source file presets_v2/food_wine.v2.draft.json (NO_DATA_FOUND itemized P&Ls; org 990 context only)" },
    { id: "road_race__draft", event_type: "road_race", size_band: "all", n_min: 1, n_max: Infinity, reference_n: 7888, calibrated_min: 500, calibrated_max: 25000, n_ref: 7888, mode: "draft_non_festival", status: "placeholder", confidence: "low", n_snapshots: 0, evidence_grade: "NO_DATA_FOUND", placeholder: true, data_source: "PLACEHOLDER: uses the multiday_camping festival curve and Master Budget departments; presets_v2 is not loaded at runtime. Source file presets_v2/road_race.v2.draft.json (NO_DATA_FOUND itemized P&Ls; org 990 context only)" },
  ];

  // Computed signed log-CQR conformity score arrays E_i = max(ln(P10_i/y_i), ln(y_i/P90_i))
  // from LOO evaluation of the shipped template bank against the n=17 Grade D Muse estimates.
  // Margins are derived at runtime via conformalQuantile(scores, alpha) — never hardcoded q_rel.
  // Populated/updated by scripts/eval_calibration_v2.js.
  const CQR_CALIBRATION_SCORES = {
    alpha: 0.20,
    n_festivals: 17,
    scores: {
      total_expenses: [-0.0825, -0.0643, -0.0616, -0.0454, -0.0429, -0.0393, -0.0363, -0.0291, -0.0026, 0.0122, 0.0151, 0.0620, 0.1468, 0.2028, 0.3085, 0.3262, 0.4490],
      talent: [-0.2613, -0.2462, -0.1608, -0.1236, -0.1124, -0.0911, -0.0655, -0.0655, -0.0503, -0.0445, 0.0097, 0.1133, 0.2160, 0.2635, 0.2723, 0.4558],
      revenue: [-0.0415, 0.0300, 0.0418, 0.0606, 0.0681, 0.0740, 0.1139, 0.1667, 0.1856, 0.1898, 0.1911, 0.2482, 0.2814, 0.3037, 0.3662, 0.4440, 0.4588],
      ticket_revenue: [-0.0711, -0.0691, -0.0523, -0.0440, -0.0192, -0.0133, -0.0107, -0.0068, 0.0757, 0.0959, 0.1012, 0.1828, 0.1901, 0.2331, 0.2523, 0.3339, 0.3655],
    },
  };

  function num(v, fb) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fb;
  }


  // UI preset ids (presets_model.json) and accepted aliases -> template-bank types.
  const PRESET_TYPE_MAP = {
    multiday_camping: "multiday_camping",
    multi_day: "multiday_camping",
    multiday: "multiday_camping",
    city: "city",
    homegrown: "homegrown",
    remote_city: "remote_city",
    camping: "remote_city",
    conference: "conference",
    film: "film",
    food_wine: "food_wine",
    food_and_wine: "food_wine",
    road_race: "road_race",
  };

  function mapPresetType(et) {
    if (!et) return null;
    const key = String(et).toLowerCase().trim().replace(/[&\/\s-]+/g, "_");
    return Object.prototype.hasOwnProperty.call(PRESET_TYPE_MAP, key) ? PRESET_TYPE_MAP[key] : null;
  }

  function normalizeEventType(et) {
    return mapPresetType(et) || "multiday_camping";
  }

  /** NFPA 101 Life Safety Code: 1 crowd manager min for >50; +1 per 250 above 250 (Grade A). */
  function nfpaCrowdManagers(N) {
    if (!(N > 50)) return 0;
    if (N <= 250) return 1;
    return 1 + Math.ceil((N - 250) / 250);
  }

  /** UK Purple Guide (Jan 2026) 5-tier medical cover framework (Grade B). */
  function purpleGuideMedicalTier(N) {
    if (N < 500) return { tier: 1, label: "<500 basic first aid", costFloor: 3500 };
    if (N <= 2000) return { tier: 2, label: "<=2,000 HCP-led first aid", costFloor: 12000 };
    if (N <= 5000) return { tier: 3, label: "<=5,000 foreseeable referrals", costFloor: 30000 };
    if (N <= 10000) return { tier: 4, label: "<=10,000 likely referrals", costFloor: 65000 };
    const extraBlocks = Math.ceil((N - 10000) / 5000);
    return { tier: 5, label: ">10,000 mass gathering", costFloor: 65000 + extraBlocks * 38000 };
  }

  /**
   * UK Purple Guide / HSG195 portable sanitation ratios (assuming 50/50 female/male split):
   * Sources: The Purple Guide Sanitation chapter (thepurpleguide.co.uk/sanitation, published 26 Jan 2026)
   * and Dover District Council Event Planning Sanitary Facilities (dover.gov.uk/Community/EventPlanning/A-Z/SanitaryFacilities.aspx):
   * - <6h gate time: 1 female WC per 100, 1 male WC per 500 + 1 urinal per 150
   * - >=6h with alcohol & food in quantity: 1 female WC per 75, 1 male WC per 400 + 1 urinal per 100
   * - Campsites at major events: 1 female WC per 75, 1 male WC per 150 + 1 urinal per 250
   */
  function sanitationFloor(N, days, hoursPerDay, isCamping) {
    const h = num(hoursPerDay, ANCHOR.hoursPerDay);
    const nF = Math.max(0, N) * 0.5;
    const nM = Math.max(0, N) * 0.5;
    let mode, femaleWC, maleWC, urinals;
    if (isCamping) {
      mode = "purple_guide_campsite";
      femaleWC = Math.max(1, Math.ceil(nF / 75));
      maleWC = Math.max(1, Math.ceil(nM / 150));
      urinals = Math.max(1, Math.ceil(nM / 250));
    } else if (h < 6) {
      mode = "purple_guide_lt6h";
      femaleWC = Math.max(1, Math.ceil(nF / 100));
      maleWC = Math.max(1, Math.ceil(nM / 500));
      urinals = Math.max(1, Math.ceil(nM / 150));
    } else {
      mode = "purple_guide_gte6h_food_alcohol";
      femaleWC = Math.max(1, Math.ceil(nF / 75));
      maleWC = Math.max(1, Math.ceil(nM / 400));
      urinals = Math.max(1, Math.ceil(nM / 100));
    }
    const totalWC = femaleWC + maleWC;
    const d = Math.max(1, num(days, ANCHOR.D0));
    // Portable WC rental + servicing (~$110 base + $55/day) + urinal bank (~$60 base + $30/day)
    const costFloor = totalWC * (110 + 55 * d) + urinals * (60 + 30 * d);
    return {
      mode,
      female_wc: femaleWC,
      male_wc: maleWC,
      urinals,
      total_wc: totalWC,
      units: totalWC + urinals,
      costFloor,
      source: "UK Purple Guide / HSG195 (thepurpleguide.co.uk/sanitation, Jan 2026; dover.gov.uk SanitaryFacilities)",
    };
  }

  /**
   * Optional capacity step blocks (Oscar's 2026-12-30 review):
   *   extra_blocks = ceil(max(0, N - included_capacity) / block_size)
   *   extra_cost   = extra_blocks * package_price
   * Disabled by default (package_price = 0) so fictional quote prices are never silently added.
   */
  function computeCapacityBlocks(N, cfg) {
    if (!cfg || !cfg.enabled) {
      return { enabled: false, included_capacity: null, block_size: null, package_price: 0, extra_blocks: 0, extra_cost: 0 };
    }
    const cap = Math.max(0, num(cfg.included_capacity, ANCHOR.N0));
    const block = Math.max(1, num(cfg.block_size, 5000));
    const price = Math.max(0, num(cfg.package_price, 0));
    const excess = Math.max(0, N - cap);
    const extraBlocks = excess > 0 ? Math.ceil(excess / block) : 0;
    return {
      enabled: true,
      included_capacity: cap,
      block_size: block,
      package_price: price,
      extra_blocks: extraBlocks,
      extra_cost: extraBlocks * price,
      note: "Verify written vendor quotes before budgeting; sample block prices are fictional.",
    };
  }

  /**
   * Dynamic Template Selector: picks the closest template from TEMPLATE_BANK by event_type x attendance N,
   * clamps within-template scaling to the template's valid range, and emits out-of-range / draft warnings.
   */
  // Transition zone between the preset curve (<=15k structure) and the commercial Grade D curve.
  // Log-space smoothstep blend: weight 0 at/below 10,000, weight 1 at/above 25,000, 0.5 at sqrt(10k*25k) = 15,811.
  const BLEND_ZONE = { lo: 10000, hi: 25000 };
  const BLEND_MID = Math.sqrt(BLEND_ZONE.lo * BLEND_ZONE.hi);

  function commercialWeight(N) {
    if (N <= BLEND_ZONE.lo) return 0;
    if (N >= BLEND_ZONE.hi) return 1;
    const t = Math.log(N / BLEND_ZONE.lo) / Math.log(BLEND_ZONE.hi / BLEND_ZONE.lo);
    return t * t * (3 - 2 * t);
  }

  function isFestivalType(t) {
    return t === "multiday_camping" || t === "city" || t === "remote_city" || t === "homegrown";
  }

  /**
   * Dynamic Template Selector.
   * Picks the closest template by log-distance from N to each candidate's reference attendance
   * (<5k: 2,500; 5k-15k: 7,888 anchor; merged 15k+ commercial: 45,000 reference).
   * Inside the 10k-25k transition the preset and commercial curves are blended (see scaleDepartments);
   * the closest pick switches to the commercial template at the blend midpoint (15,811), where its weight is 0.5.
   * Homegrown has no data above 15,000; its commercial side is the city curve (most snapshots, 10).
   */
  function selectTemplate(ctx) {
    const N = Math.max(1, num(ctx.N, ANCHOR.N0));
    const eventType = normalizeEventType(ctx.event_type);
    const w = isFestivalType(eventType) ? commercialWeight(N) : 0;
    let pool = TEMPLATE_BANK.filter((t) => t.event_type === eventType);
    if (eventType === "homegrown") {
      pool = pool.concat(TEMPLATE_BANK.filter((t) => t.event_type === "city" && t.mode === "empirical_grade_d"));
    }
    let tpl;
    if (eventType === "homegrown" && w >= 0.5) {
      tpl = pool.find((t) => t.event_type === "city");
    } else {
      const own = pool.filter((t) => t.event_type === eventType && !(t.mode === "empirical_grade_d" && w < 0.5));
      const cands = own.length ? own : pool;
      tpl = cands.reduce((best, t) => (Math.abs(Math.log(N / t.reference_n)) < Math.abs(Math.log(N / best.reference_n)) - 1e-12 ? t : best), cands[0]);
      if (w >= 0.5 && isFestivalType(eventType)) {
        tpl = pool.find((t) => t.mode === "empirical_grade_d") || tpl;
      }
    }
    const fallback = eventType === "homegrown" && tpl.event_type === "city";
    if (fallback) {
      tpl = Object.assign({}, tpl, {
        status: "draft",
        confidence: "low",
        n_snapshots: 0,
        evidence_grade: "NO_DATA_FOUND",
        data_source: "Homegrown commercial side: no homegrown data; fallback to " + tpl.id + " (" + tpl.data_source + ")",
      });
    }

    const warnings = [];
    let outOfRange = false;
    let nClamped = N;
    let profitBlocked = false;
    let profitBlockReason = null;

    if (tpl.mode === "empirical_grade_d" || (isFestivalType(eventType) && w > 0)) {
      if (N > CALIBRATED_RANGE_LARGE.max) {
        outOfRange = true;
        nClamped = CALIBRATED_RANGE_LARGE.max;
        profitBlocked = true;
        profitBlockReason = "Attendance " + N + " is above the calibrated Grade D maximum (76,000). Costs are held at the 76,000 level while revenue keeps growing, so net, margin and P(profit) are blocked.";
        warnings.push("Attendance " + N + " exceeds calibrated Grade D maximum (76,000); costs held at 76,000 and net / P(profit) blocked — add capacity_blocks or written vendor quotes for >76k scale.");
      } else if (N < CALIBRATED_RANGE_LARGE.min && w >= 1) {
        warnings.push("Attendance " + N + " is below the calibrated Grade D range (20,000-76,000); commercial curve evaluated below its fitted range inside the 10k-25k transition.");
      }
    }
    if (tpl.mode === "draft_non_festival") {
      if (N < tpl.calibrated_min || N > tpl.calibrated_max) {
        outOfRange = true;
        nClamped = Math.max(tpl.calibrated_min, Math.min(tpl.calibrated_max, N));
        warnings.push("Attendance " + N + " outside draft " + eventType + " range (" + tpl.calibrated_min + "-" + tpl.calibrated_max + "); clamped at " + nClamped + ".");
      }
      if (N > tpl.calibrated_max) {
        profitBlocked = true;
        profitBlockReason = "Attendance " + N + " is above the draft " + eventType + " range; costs are held at " + tpl.calibrated_max + " while revenue keeps growing, so net, margin and P(profit) are blocked.";
      }
      warnings.push("Placeholder template (" + tpl.id + "): " + eventType + " uses the multiday_camping festival cost curve; presets_v2 is not loaded at runtime. Low confidence.");
    } else if (tpl.size_band === "<5k") {
      warnings.push("Draft <5k template (n=0 empirical snapshots below 20k); low-end fixed shares (0.05-0.35) are unsourced assumptions.");
    }

    if (eventType === "homegrown" && N > 15000) {
      outOfRange = true;
      warnings.unshift("Attendance " + N + " exceeds the homegrown template range (<=15,000); falling back to the city commercial curve with low confidence.");
    }
    if (tpl.size_band === "<5k") {
      outOfRange = true;
      warnings[warnings.length - 1] = "Attendance " + N + " is below the 5,000 attendance range of the preset template. " + warnings[warnings.length - 1];
    }
    if (w > 0 && w < 1) {
      warnings.push("Transition zone 10,000-25,000: preset and commercial curves blended in log space (commercial weight " + w.toFixed(2) + ").");
    }

    // Days and stages adjust costs within the commercial curve.
    if (w > 0) {
      const dd = ctx.show_days != null ? Number(ctx.show_days) : ANCHOR.D0;
      const ss = ctx.stages != null ? Number(ctx.stages) : ANCHOR.S0;
      if (dd < 1 || dd > 5 || ss < 2 || ss > 7) {
        outOfRange = true;
        warnings.push("Days (" + dd + ") or stages (" + ss + ") are outside the observed Grade D range (1-5 days, 2-7 stages).");
      }
    }

    if (tpl.status === "draft" && tpl.size_band !== "<5k" && !fallback && tpl.mode !== "draft_non_festival") {
      warnings.push("Draft template (" + tpl.id + ", confidence=" + tpl.confidence + ", n=" + tpl.n_snapshots + " snapshots): " + tpl.data_source + ".");
    }

    for (let i = 0; i < warnings.length; i++) {
      if (warnings[i].indexOf("Attendance ") === 0 || warnings[i].indexOf("Days (") === 0) warnings[i] = "out_of_range: " + warnings[i];
    }

    return {
      template: tpl,
      fallback: fallback,
      commercial_weight: w,
      event_type: eventType,
      size_band: tpl.size_band,
      n_requested: N,
      n_clamped: nClamped,
      out_of_range: outOfRange,
      profit_blocked: profitBlocked,
      profit_block_reason: profitBlockReason,
      warnings,
    };
  }

  /**
   * Scale department dollars via the selected Template Bank entry.
   * - At Master Budget anchor (N=7888, D=3, S=3, multiday_camping, no preset): exact identity (delta=0).
   * - At N=7888 for any preset: exact 0.0% preset distortion and continuous ticketing across 7887/7888/7889.
   * - For N > 15,000 on music festivals (city, multiday_camping, remote_city): uses unanchored Grade D
   *   within-template scaling, blended with the preset curve over 10,000-25,000 and held at 76,000 above that.
   */
  function scaleDepartments(baseDeptsAtN0, ctx) {
    const N = Math.max(1, num(ctx.N, ANCHOR.N0));
    const N0 = num(ctx.N0, ANCHOR.N0);
    const days = Math.max(1, num(ctx.show_days, ANCHOR.D0));
    const stages = Math.max(1, num(ctx.stages, ANCHOR.S0));
    const hoursPerDay = num(ctx.hours_per_day, ANCHOR.hoursPerDay);
    const revenue = Math.max(0, num(ctx.revenue, 0));
    const hasPreset = !!ctx.hasPreset;
    const paramTable = ctx.paramsOverride || LARGE_TEMPLATE_PARAMS;

    // Separate attendance definitions (defaulting cleanly to N)
    const paidTickets = Math.max(0, num(ctx.paid_tickets, N));
    const comps = Math.max(0, num(ctx.comps, 0));
    const uniqueAttendees = Math.max(1, num(ctx.unique_attendees, paidTickets + comps));
    const peakOccupancy = Math.max(1, num(ctx.peak_occupancy, uniqueAttendees));

    const sel = selectTemplate({ N: uniqueAttendees, event_type: ctx.event_type, template_id: ctx.template_id || null, show_days: days, stages: stages });
    const tpl = sel.template;
    const isCamping = sel.event_type === "multiday_camping" || sel.event_type === "remote_city";
    const san = sanitationFloor(peakOccupancy, days, hoursPerDay, isCamping);
    const cm = nfpaCrowdManagers(peakOccupancy);
    const med = purpleGuideMedicalTier(peakOccupancy);
    const regStaffFloor = cm * 35 * Math.min(12, hoursPerDay) * days + med.costFloor;
    const capBlocks = computeCapacityBlocks(peakOccupancy, ctx.capacity_blocks);

    const baseMeta = {
      version: "calibration_v2_template_bank",
      experimental: true,
      selected_template: tpl.id,
      fallback: sel.fallback,
      commercial_weight: Number(sel.commercial_weight.toFixed(4)),
      blend_zone: isFestivalType(sel.event_type) ? [BLEND_ZONE.lo, BLEND_ZONE.hi] : null,
      placeholder: tpl.mode === "draft_non_festival",
      profit_blocked: sel.profit_blocked,
      profit_block_reason: sel.profit_block_reason,
      net_calibrated: false,
      low_end_fixed_shares: {
        status: "assumption",
        sourced: false,
        note: "Fixed-cost shares 0.05-0.35 used below N=7,888 are unsourced modelling assumptions.",
        shares: LOW_END_FIXED_SHARE,
      },
      experimental_warning: "Experimental calibration. Costs use Grade D estimates; revenue still uses Master Budget pricing, so net and profit probability are not reliable above 15,000.",
      show_days: days,
      stages: stages,
      event_type: sel.event_type,
      size_band: tpl.size_band,
      status: tpl.status,
      confidence: tpl.confidence,
      evidence_grade: tpl.evidence_grade,
      n_snapshots: tpl.n_snapshots,
      data_source: tpl.data_source,
      calibrated_range: [tpl.calibrated_min, tpl.calibrated_max],
      out_of_range: sel.out_of_range,
      n_requested: sel.n_requested,
      n_clamped: sel.n_clamped,
      attendance_basis: {
        paid_tickets: paidTickets,
        comps,
        unique_attendees: uniqueAttendees,
        peak_occupancy: peakOccupancy,
      },
      capacity_blocks: capBlocks,
      regulatory: {
        nfpa_crowd_managers: cm,
        medical_tier: med.tier,
        medical_label: med.label,
        medical_cost_floor: med.costFloor,
        staff_regulatory_floor: regStaffFloor,
        sanitation: san,
      },
      k2_note: "K2 break-even ticket remains on the Master Budget definition by default so workbook reconciliation is preserved.",
      warnings: sel.warnings.slice(),
    };

    // Exact Master Budget anchor identity: return rawAtN unchanged
    if (!hasPreset && uniqueAttendees === N0 && days === ANCHOR.D0 && stages === ANCHOR.S0 && sel.event_type === "multiday_camping" && !capBlocks.enabled) {
      return {
        departments: Object.assign({}, ctx.rawAtN || baseDeptsAtN0),
        meta: Object.assign({ at_anchor: true }, baseMeta),
      };
    }

    const dRatio = days / ANCHOR.D0;
    const sRatio = stages / ANCHOR.S0;
    const out = {};
    const w = sel.commercial_weight;

    function presetCurve(nEff) {
      const res = {};
      const nRatio = nEff / N0;
      for (const deptId of Object.keys(BASE_DEPTS)) {
        const baseVal = num(baseDeptsAtN0[deptId], BASE_DEPTS[deptId]);
        let nMult;
        if (nEff < N0) {
          // Below N0 the fixed shares are unsourced assumptions (see LOW_END_FIXED_SHARE).
          const fLow = LOW_END_FIXED_SHARE[deptId] != null ? LOW_END_FIXED_SHARE[deptId] : 0.20;
          nMult = fLow + (1 - fLow) * nRatio;
        } else {
          nMult = nRatio;
        }
        res[deptId] = baseVal * nMult;
      }
      return res;
    }

    function commercialCurve(nEval, rev, paid) {
      const res = {};
      const nScale = nEval / N_REF_LARGE;
      const calcType = sel.event_type === "homegrown" ? "city" : sel.event_type;
      for (const deptId of Object.keys(LARGE_TEMPLATE_PARAMS)) {
        const p = paramTable[deptId] || LARGE_TEMPLATE_PARAMS[deptId];
        if (deptId === "annual_ops") {
          res.annual_ops = num(baseDeptsAtN0.annual_ops, BASE_DEPTS.annual_ops) * (nEval / N0);
          continue;
        }
        const base = p.baseByType && p.baseByType[calcType] != null ? p.baseByType[calcType] : p.basePool;
        let scaled = base * Math.pow(nScale, p.bWithin) * Math.pow(dRatio, p.cDays || 0) * Math.pow(sRatio, p.dStages || 0);
        if (deptId === "ticketing") {
          const ccFloor = 0.03 * rev + 2.5 * paid;
          scaled = 0.5 * scaled + 0.5 * ccFloor;
        }
        res[deptId] = scaled;
      }
      return res;
    }

    if (tpl.mode === "draft_non_festival") {
      Object.assign(out, presetCurve(sel.n_clamped));
    } else if (w <= 0) {
      Object.assign(out, presetCurve(uniqueAttendees));
    } else {
      // Above 76,000 the commercial curve is held at 76,000 (revenue scaled proportionally for ticketing).
      const frozen = uniqueAttendees > CALIBRATED_RANGE_LARGE.max;
      const nEval = frozen ? CALIBRATED_RANGE_LARGE.max : uniqueAttendees;
      const ratio = nEval / uniqueAttendees;
      const comm = commercialCurve(nEval, revenue * ratio, paidTickets * ratio);
      if (w >= 1) {
        Object.assign(out, comm);
      } else {
        const pre = presetCurve(uniqueAttendees);
        for (const deptId of Object.keys(BASE_DEPTS)) {
          const a = pre[deptId], b = comm[deptId];
          out[deptId] = a > 0 && b > 0 ? Math.exp((1 - w) * Math.log(a) + w * Math.log(b)) : (1 - w) * a + w * b;
        }
      }
    }

    // Add optional capacity step blocks if explicitly enabled with a quote price
    if (capBlocks.enabled && capBlocks.extra_cost > 0) {
      out.site = (out.site || 0) + capBlocks.extra_cost;
    }

    // Diagnostic regulatory floor warnings (never silently overriding lean presets at N=7,888)
    if (out.staff < regStaffFloor) {
      baseMeta.warnings.push("Staff budget ($" + Math.round(out.staff).toLocaleString("en-US") + ") is below NFPA 101 + Purple Guide Tier " + med.tier + " guidance ($" + Math.round(regStaffFloor).toLocaleString("en-US") + ").");
    }
    if (out.site < san.costFloor) {
      baseMeta.warnings.push("Site budget ($" + Math.round(out.site).toLocaleString("en-US") + ") is below Purple Guide sanitation guidance ($" + Math.round(san.costFloor).toLocaleString("en-US") + ").");
    }

    return {
      departments: out,
      meta: Object.assign({ at_anchor: false }, baseMeta),
    };
  }

  /**
   * Finite-sample Conformalized Quantile Regression (CQR) quantile index:
   * rank = ceil((n + 1) * (1 - alpha)), clamped to [0, n - 1] (0-indexed).
   */
  function conformalQuantile(scores, alpha) {
    const a = num(alpha, CQR_CALIBRATION_SCORES.alpha);
    const sorted = scores.slice().sort((x, y) => x - y);
    const n = sorted.length;
    if (!n) return 0;
    const rank = Math.ceil((n + 1) * (1 - a));
    const idx = Math.max(0, Math.min(n - 1, rank - 1));
    return sorted[idx];
  }

  /**
   * Signed log-scale CQR conformity score using the raw MC [P10, P90] band:
   * E_i = max(ln(p10_i / y_i), ln(y_i / p90_i)).
   */
  function cqrLogScore(rawBand, actual) {
    if (!(actual > 0) || !(rawBand.p10 > 0) || !(rawBand.p90 > 0)) return 0;
    return Math.max(Math.log(rawBand.p10 / actual), Math.log(actual / rawBand.p90));
  }

  /**
   * Apply conformal margin derived from conformalQuantile(scores, alpha) to a raw MC [p10, p50, p90] band.
   * Positive dollar metrics use log-scale CQR: [p10 * exp(-q), p90 * exp(+q)].
   * Signed net uses an uncalibrated heuristic margin (explicitly labeled uncalibrated_residual).
   */
  function conformalizeBand(rawBand, detValue, metricKey, overrideScoresOrQ, alphaOverride) {
    const alpha = num(alphaOverride, CQR_CALIBRATION_SCORES.alpha);
    const isSigned = metricKey === "net";
    let q;
    if (Array.isArray(overrideScoresOrQ)) {
      q = Math.max(0, conformalQuantile(overrideScoresOrQ, alpha));
    } else if (typeof overrideScoresOrQ === "number" && Number.isFinite(overrideScoresOrQ)) {
      q = Math.max(0, overrideScoresOrQ);
    } else if (!isSigned && CQR_CALIBRATION_SCORES.scores[metricKey]) {
      q = Math.max(0, conformalQuantile(CQR_CALIBRATION_SCORES.scores[metricKey], alpha));
    } else {
      q = Math.max(0, conformalQuantile(CQR_CALIBRATION_SCORES.scores.total_expenses, alpha));
    }

    if (!isSigned && rawBand.p10 > 0 && rawBand.p90 > 0) {
      const mult = Math.exp(q);
      return {
        p10: rawBand.p10 / mult,
        p50: rawBand.p50,
        p90: rawBand.p90 * mult,
        conformal_mode: "log_cqr",
        conformal_alpha: alpha,
        conformal_q: q,
        conformal_mult: mult,
      };
    }

    const scale = Math.max(Math.abs(num(detValue, rawBand.p50)), Math.abs(rawBand.p90 - rawBand.p10) * 0.5);
    const margin = q * scale;
    return {
      p10: rawBand.p10 - margin,
      p50: rawBand.p50,
      p90: rawBand.p90 + margin,
      conformal_mode: "uncalibrated_residual",
      conformal_alpha: alpha,
      conformal_q: q,
      conformal_margin: margin,
      note: "Net profit/loss has no audited calibration series; margin uses total_expenses q as an uncalibrated residual proxy.",
    };
  }

  const api = {
    ANCHOR,
    N_REF_LARGE,
    CALIBRATED_RANGE_LARGE,
    BASE_DEPTS,
    LOW_END_FIXED_SHARE,
    LARGE_TEMPLATE_PARAMS,
    TEMPLATE_BANK,
    BLEND_ZONE,
    BLEND_MID,
    commercialWeight,
    CQR_CALIBRATION_SCORES,
    PRESET_TYPE_MAP,
    mapPresetType,
    normalizeEventType,
    selectTemplate,
    nfpaCrowdManagers,
    purpleGuideMedicalTier,
    sanitationFloor,
    computeCapacityBlocks,
    scaleDepartments,
    conformalQuantile,
    cqrLogScore,
    conformalizeBand,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.CalibrationV2 = api;
})(typeof window !== "undefined" ? window : globalThis);
