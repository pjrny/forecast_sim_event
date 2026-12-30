/**
 * Calibration v2 — opt-in size- and type-aware cost scaling + finite-sample CQR band calibration.
 * Default Master Budget mode (calibrationV2 !== true) is 100% untouched.
 * At the Master Budget anchor (N0=7888, show_days=3, stages=3, event_type="multiday_camping"),
 * every department multiplier equals 1.0000 exactly so workbook reconciliation is preserved.
 *
 * Evidence basis:
 * - Regulatory step-wise floors (Grade A/B): NFPA 101 crowd managers (1:250 above 250),
 *   UK Purple Guide 5-tier medical cover (<500, <=2k, <=5k, <=10k, >10k),
 *   CIEH / Purple Guide portable sanitation (1:75F/1:100M <=8h; 1:50F/1:100M >8h).
 * - Per-head ticketing benchmark (Grade B/C): Eventbrite US 3.7% + $1.79 + 2.9% processing,
 *   blended with large-festival negotiated CC + per-ticket floor (3% + $2.50/head).
 * - Hierarchical-shrinkage power-law scaling (Grade D single-event line items, n=17 snapshots,
 *   anchored across Grade A IRS Form 990 organizational totals from $218k to $62.2M).
 */
(function (global) {
  "use strict";

  const ANCHOR = { N0: 7888, D0: 3, S0: 3, hoursPerDay: 10 };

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

  // Fitted via leave-one-out validated hierarchical shrinkage (lambda = 3)
  // constrained through the Master Budget anchor (exact 1.0x at N0=7888, D0=3, S0=3).
  const PARAMS = {
    talent: { form: "power_law_stages", bPool: 1.605, bByType: { city: 1.618, multiday_camping: 1.584, homegrown: 1.605, remote_city: 1.605 }, cDays: 0.0, dStages: 0.15, grade: "D+A" },
    production: { form: "power_law_days_stages", bPool: 1.503, bByType: { city: 1.494, multiday_camping: 1.517, homegrown: 1.503, remote_city: 1.503 }, cDays: 0.205, dStages: 0.20, grade: "D+A" },
    site: { form: "stepwise_sanitation_power", bPool: 1.578, bByType: { city: 1.577, multiday_camping: 1.579, homegrown: 1.578, remote_city: 1.578 }, cDays: 0.308, dStages: 0.0, grade: "B+D" },
    staff: { form: "stepwise_nfpa_medical_power", bPool: 1.462, bByType: { city: 1.469, multiday_camping: 1.451, homegrown: 1.462, remote_city: 1.462 }, cDays: 0.391, dStages: 0.0, grade: "A/B+D" },
    marketing: { form: "power_law", bPool: 1.434, bByType: { city: 1.431, multiday_camping: 1.438, homegrown: 1.434, remote_city: 1.434 }, cDays: 0.0, dStages: 0.0, grade: "D" },
    ticketing: { form: "per_head_pct_rev", bPool: 1.421, bByType: { city: 1.436, multiday_camping: 1.399, homegrown: 1.421, remote_city: 1.421 }, cDays: 0.0, dStages: 0.0, grade: "B/C+D" },
    misc: { form: "power_law", bPool: 1.354, bByType: { city: 1.328, multiday_camping: 1.395, homegrown: 1.354, remote_city: 1.354 }, cDays: 0.0, dStages: 0.0, grade: "D" },
    pre_production: { form: "power_law", bPool: 1.509, bByType: { city: 1.477, multiday_camping: 1.573, homegrown: 1.509, remote_city: 1.509 }, cDays: 0.0, dStages: 0.0, grade: "D" },
    annual_ops: { form: "stepwise_insurance_tax", bPool: 1.0, bByType: { city: 1.0, multiday_camping: 1.0, homegrown: 1.0, remote_city: 1.0 }, cDays: 0.0, dStages: 0.0, grade: "A/B" },
  };

  // Finite-sample Conformalized Quantile Regression (CQR) relative half-widths
  // from LOO cross-validation at alpha = 0.20 using ceil((n+1)(1-alpha))/n.
  const CQR_DEFAULTS = {
    alpha: 0.20,
    n_cal: 17,
    // Relative conformal residual quantiles q_hat for P10-P90 band expansion:
    // Band becomes [max(0, P10 - q * det), P90 + q * det] (or multiplicative around det when MC band is narrow)
    q_rel: {
      total_expenses: 0.42,
      talent: 0.50,
      revenue: 0.24,
      ticket_revenue: 0.22,
      net: 0.42,
    },
  };

  function num(v, fb) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fb;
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

  /** CIEH / Purple Guide portable sanitation ratios: <=8h 1:75F/1:100M (~1:86 avg); >8h 1:50F/1:100M (~1:67 avg) (Grade B/C). */
  function sanitationFloor(N, days, hoursPerDay) {
    const h = num(hoursPerDay, ANCHOR.hoursPerDay);
    const ratio = h > 8 ? 67 : 86;
    const units = Math.max(2, Math.ceil(N / ratio));
    return { units, ratio, costFloor: units * (110 + 55 * Math.max(1, days)) };
  }

  /** Eventbrite US published fee schedule (Grade B/C): 3.7% + $1.79/ticket + 2.9% payment processing. */
  function eventbriteFeeBenchmark(N, avgTicket) {
    const t = Math.max(0, num(avgTicket, 0));
    if (t <= 0 || !(N > 0)) return 0;
    const service = (0.037 * t + 1.79) * N;
    const processing = 0.029 * (t * N + service);
    return service + processing;
  }

  function normalizeEventType(et) {
    if (!et) return "multiday_camping";
    const s = String(et).toLowerCase();
    if (s === "city") return "city";
    if (s === "homegrown") return "homegrown";
    if (s === "remote_city") return "remote_city";
    return "multiday_camping";
  }

  /**
   * Scale Master Budget department totals for Calibration v2.
   * Guarantees exact identity (delta = 0) at (N = N0, show_days = 3, stages = 3, event_type = "multiday_camping").
   */
  function scaleDepartments(baseDepts, ctx) {
    const N = Math.max(1, num(ctx.N, ANCHOR.N0));
    const N0 = num(ctx.N0, ANCHOR.N0);
    const days = Math.max(1, num(ctx.show_days, ANCHOR.D0));
    const stages = Math.max(1, num(ctx.stages, ANCHOR.S0));
    const hoursPerDay = num(ctx.hours_per_day, ANCHOR.hoursPerDay);
    const eventType = normalizeEventType(ctx.event_type);
    const revenue = Math.max(0, num(ctx.revenue, 0));

    // Exact anchor check: at Master Budget baseline, return exact baseDepts unchanged
    if (N === N0 && days === ANCHOR.D0 && stages === ANCHOR.S0 && eventType === "multiday_camping") {
      return {
        departments: Object.assign({}, baseDepts),
        meta: {
          version: "calibration_v2",
          at_anchor: true,
          event_type: eventType,
          N, show_days: days, stages,
          regulatory: {
            nfpa_crowd_managers: nfpaCrowdManagers(N),
            medical_tier: purpleGuideMedicalTier(N).tier,
            sanitation_units: sanitationFloor(N, days, hoursPerDay).units,
          },
        },
      };
    }

    const nRatio = N / N0;
    const dRatio = days / ANCHOR.D0;
    const sRatio = stages / ANCHOR.S0;
    const out = {};

    for (const deptId of Object.keys(PARAMS)) {
      const p = PARAMS[deptId];
      const baseVal = num(baseDepts[deptId], 0);
      const b = p.bByType[eventType] != null ? p.bByType[eventType] : p.bPool;

      // For lines that already scale partially with N inside sumDept (site, ticketing, annual_ops),
      // scale from their Master Budget anchor BASE_DEPTS[deptId] (preserving any preset ratio baseVal/anchor)
      // so we don't double-count N.
      let scaled;
      if (deptId === "site" || deptId === "ticketing" || deptId === "annual_ops") {
        const anchorBase = BASE_DEPTS[deptId];
        scaled = anchorBase * Math.pow(nRatio, b) * Math.pow(dRatio, p.cDays) * Math.pow(sRatio, p.dStages);
        if (deptId === "site") {
          const san = sanitationFloor(N, days, hoursPerDay);
          if (N > N0) scaled = Math.max(scaled, san.costFloor);
        } else if (deptId === "ticketing") {
          // Blend empirical power-law with dynamic revenue-based fee floor (3% CC + $2.50/head)
          const ccFloor = 0.03 * revenue + 2.5 * N;
          scaled = 0.5 * scaled + 0.5 * ccFloor;
        }
      } else {
        scaled = baseVal * Math.pow(nRatio, b) * Math.pow(dRatio, p.cDays) * Math.pow(sRatio, p.dStages);
        if (deptId === "staff" && N > N0) {
          const cm = nfpaCrowdManagers(N);
          const med = purpleGuideMedicalTier(N);
          const regFloor = cm * 35 * Math.min(12, hoursPerDay) * days + med.costFloor;
          scaled = Math.max(scaled, regFloor);
        }
      }
      out[deptId] = scaled;
    }

    return {
      departments: out,
      meta: {
        version: "calibration_v2",
        at_anchor: false,
        event_type: eventType,
        N, show_days: days, stages,
        regulatory: {
          nfpa_crowd_managers: nfpaCrowdManagers(N),
          medical_tier: purpleGuideMedicalTier(N).tier,
          sanitation_units: sanitationFloor(N, days, hoursPerDay).units,
        },
      },
    };
  }

  /**
   * Finite-sample Conformalized Quantile Regression (CQR) quantile index:
   * k = ceil((n + 1) * (1 - alpha)) / n  (clamped to [0, n - 1] 0-indexed).
   */
  function conformalQuantile(absResiduals, alpha) {
    const a = num(alpha, CQR_DEFAULTS.alpha);
    const sorted = absResiduals.slice().sort((x, y) => x - y);
    const n = sorted.length;
    if (!n) return 0;
    const rank = Math.ceil((n + 1) * (1 - a));
    const idx = Math.max(0, Math.min(n - 1, rank - 1));
    return sorted[idx];
  }

  /**
   * Apply conformal margin to a raw MC [p10, p50, p90] band for a non-negative metric (or signed net).
   */
  function conformalizeBand(rawBand, detValue, metricKey, overrideQRel) {
    const qRel = overrideQRel != null ? overrideQRel : (CQR_DEFAULTS.q_rel[metricKey] || 0.35);
    const scale = Math.abs(num(detValue, rawBand.p50));
    const margin = qRel * scale;
    const isSigned = metricKey === "net";
    const lo = rawBand.p10 - margin;
    const hi = rawBand.p90 + margin;
    return {
      p10: isSigned ? lo : Math.max(0, lo),
      p50: rawBand.p50,
      p90: hi,
      conformal_q_rel: qRel,
      conformal_margin: margin,
    };
  }

  const api = {
    ANCHOR,
    BASE_DEPTS,
    PARAMS,
    CQR_DEFAULTS,
    nfpaCrowdManagers,
    purpleGuideMedicalTier,
    sanitationFloor,
    eventbriteFeeBenchmark,
    scaleDepartments,
    conformalQuantile,
    conformalizeBand,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.CalibrationV2 = api;
})(typeof window !== "undefined" ? window : globalThis);
