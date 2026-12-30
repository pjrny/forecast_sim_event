/**
 * Calibration v2 — opt-in size- and type-aware cost scaling + finite-sample CQR band calibration.
 * Default Master Budget mode (calibrationV2 !== true) is 100% untouched.
 * At the Master Budget anchor (N0=7888, show_days=3, stages=3, event_type="multiday_camping", no preset),
 * every department multiplier equals 1.0000 exactly so workbook reconciliation is preserved.
 *
 * Key design invariants:
 * 1. Preset multipliers (dept_mult, line_mult, line_rate, line_per_head, adders) are applied ONCE at N0=7888
 *    inside BudgetEngine before calling scaleDepartments(), so per-head preset lines are never double-scaled.
 * 2. Above N0 (N >= 7888): hierarchical-shrinkage power-law scaling (N/N0)^b * (D/D0)^c * (S/S0)^d fitted on
 *    n=17 Grade D real-festival snapshots, anchored against Grade A IRS Form 990 totals ($218k to $62.2M).
 * 3. Below N0 (N < 7888): fixed-plus-variable floor curve f_low + (1 - f_low)*(N/N0) (continuous at 1.0 at N0)
 *    plus regulatory step-wise floors (NFPA 101 crowd managers, UK Purple Guide 5-tier medical cover,
 *    CIEH/Purple Guide portable sanitation) so small events (N < 5k) do not collapse to near-zero expenses.
 * 4. Log-scale Conformalized Quantile Regression (CQR; Romano et al. 2019) for positive dollar metrics:
 *    E_i = max(ln(P10_i / y_i), ln(y_i / P90_i)), expanding [P10, P90] -> [P10 * exp(-q), P90 * exp(+q)].
 *    Avoids double-counting raw MC width and keeps P10 strictly positive with narrow P90/P10 ratios.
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

  // Fixed-cost floor shares below N0 (N < 7888): nMult = fLow + (1 - fLow) * (N / N0).
  // Guarantees exact 1.0000 continuity at N = N0 and prevents implausible 95% cost collapse at N = 1,000.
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

  // Fitted via leave-one-out validated hierarchical shrinkage (lambda = 3) against preset-at-N0 bases
  // (so preset multipliers apply exactly once) with days and stages included consistently with the shipped engine.
  const PARAMS = {
    talent: { form: "power_law_stages", bPool: 1.573, bByType: { city: 1.590, multiday_camping: 1.545, remote_city: 1.564, homegrown: 1.573 }, cDays: 0.0, dStages: 0.15, grade: "D+A" },
    production: { form: "power_law_days_stages", bPool: 1.455, bByType: { city: 1.448, multiday_camping: 1.415, remote_city: 1.530, homegrown: 1.455 }, cDays: 0.172, dStages: 0.20, grade: "D+A" },
    site: { form: "stepwise_sanitation_power", bPool: 1.455, bByType: { city: 1.448, multiday_camping: 1.431, remote_city: 1.506, homegrown: 1.455 }, cDays: 0.366, dStages: 0.0, grade: "B+D" },
    staff: { form: "stepwise_nfpa_medical_power", bPool: 1.420, bByType: { city: 1.423, multiday_camping: 1.401, remote_city: 1.440, homegrown: 1.420 }, cDays: 0.455, dStages: 0.0, grade: "A/B+D" },
    marketing: { form: "power_law", bPool: 1.434, bByType: { city: 1.431, multiday_camping: 1.435, remote_city: 1.440, homegrown: 1.434 }, cDays: 0.0, dStages: 0.0, grade: "D" },
    ticketing: { form: "per_head_pct_rev", bPool: 1.421, bByType: { city: 1.436, multiday_camping: 1.406, remote_city: 1.405, homegrown: 1.421 }, cDays: 0.0, dStages: 0.0, grade: "B/C+D" },
    misc: { form: "power_law", bPool: 1.275, bByType: { city: 1.323, multiday_camping: 1.271, remote_city: 1.155, homegrown: 1.275 }, cDays: 0.0, dStages: 0.0, grade: "D" },
    pre_production: { form: "power_law", bPool: 1.509, bByType: { city: 1.477, multiday_camping: 1.497, remote_city: 1.678, homegrown: 1.509 }, cDays: 0.0, dStages: 0.0, grade: "D" },
    annual_ops: { form: "stepwise_insurance_tax", bPool: 1.0, bByType: { city: 1.0, multiday_camping: 1.0, remote_city: 1.0, homegrown: 1.0 }, cDays: 0.0, dStages: 0.0, grade: "A/B" },
  };

  // Log-scale CQR quantiles (for positive dollar metrics) and additive relative margin (for signed net),
  // calibrated via finite-sample ceil((n+1)(1-alpha))/n at alpha = 0.20 (target ~80% coverage).
  const CQR_DEFAULTS = {
    alpha: 0.20,
    n_cal: 17,
    q_rel: {
      total_expenses: 0.350,
      talent: 0.348,
      revenue: 0.366,
      ticket_revenue: 0.252,
      net: 0.350,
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
    if (s === "remote_city" || s === "camping") return "remote_city";
    return "multiday_camping";
  }

  /**
   * Scale preset-at-N0 department totals for Calibration v2.
   * Guarantees exact identity (delta = 0) at (N = N0, show_days = 3, stages = 3, multiday_camping, no preset).
   */
  function scaleDepartments(baseDeptsAtN0, ctx) {
    const N = Math.max(1, num(ctx.N, ANCHOR.N0));
    const N0 = num(ctx.N0, ANCHOR.N0);
    const days = Math.max(1, num(ctx.show_days, ANCHOR.D0));
    const stages = Math.max(1, num(ctx.stages, ANCHOR.S0));
    const hoursPerDay = num(ctx.hours_per_day, ANCHOR.hoursPerDay);
    const eventType = normalizeEventType(ctx.event_type);
    const revenue = Math.max(0, num(ctx.revenue, 0));
    const hasPreset = !!ctx.hasPreset;
    const paramTable = ctx.paramsOverride || PARAMS;

    // Exact Master Budget anchor identity: return rawAtN (or baseDeptsAtN0) unchanged
    if (!hasPreset && N === N0 && days === ANCHOR.D0 && stages === ANCHOR.S0 && eventType === "multiday_camping") {
      return {
        departments: Object.assign({}, ctx.rawAtN || baseDeptsAtN0),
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
      const p = paramTable[deptId] || PARAMS[deptId];
      const baseVal = num(baseDeptsAtN0[deptId], BASE_DEPTS[deptId] || 0);
      const b = p.bByType && p.bByType[eventType] != null ? p.bByType[eventType] : p.bPool;

      let nMult;
      if (N < N0) {
        const fLow = LOW_END_FIXED_SHARE[deptId] != null ? LOW_END_FIXED_SHARE[deptId] : 0.20;
        nMult = fLow + (1 - fLow) * nRatio;
      } else {
        nMult = Math.pow(nRatio, b);
      }

      let scaled = baseVal * nMult * Math.pow(dRatio, p.cDays || 0) * Math.pow(sRatio, p.dStages || 0);

      if (deptId === "site") {
        const san = sanitationFloor(N, days, hoursPerDay);
        scaled = Math.max(scaled, san.costFloor);
      } else if (deptId === "staff") {
        const cm = nfpaCrowdManagers(N);
        const med = purpleGuideMedicalTier(N);
        const regFloor = cm * 35 * Math.min(12, hoursPerDay) * days + med.costFloor;
        scaled = Math.max(scaled, regFloor);
      } else if (deptId === "ticketing") {
        // Blend empirical scaling with dynamic revenue-based fee floor (3% CC + $2.50/head)
        const ccFloor = 0.03 * revenue + 2.5 * N;
        scaled = 0.5 * scaled + 0.5 * ccFloor;
      } else if (deptId === "annual_ops") {
        // Minimum insurance/permits/admin floor for small events (scaled gently for lean presets)
        const presetScale = Math.min(1, Math.max(0.5, baseVal / BASE_DEPTS.annual_ops));
        scaled = Math.max(scaled, 7500 * presetScale);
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
   * rank = ceil((n + 1) * (1 - alpha)), clamped to [0, n - 1] (0-indexed).
   */
  function conformalQuantile(scores, alpha) {
    const a = num(alpha, CQR_DEFAULTS.alpha);
    const sorted = scores.slice().sort((x, y) => x - y);
    const n = sorted.length;
    if (!n) return 0;
    const rank = Math.ceil((n + 1) * (1 - a));
    const idx = Math.max(0, Math.min(n - 1, rank - 1));
    return sorted[idx];
  }

  /**
   * Signed log-scale CQR conformity score for strictly positive dollar metrics:
   * E_i = max(ln(p10_i / y_i), ln(y_i / p90_i)).
   */
  function cqrLogScore(rawBand, actual) {
    if (!(actual > 0) || !(rawBand.p10 > 0) || !(rawBand.p90 > 0)) return 0;
    return Math.max(Math.log(rawBand.p10 / actual), Math.log(actual / rawBand.p90));
  }

  /**
   * Apply conformal margin to a raw MC [p10, p50, p90] band.
   * Positive dollar metrics use log-scale multiplicative CQR: [p10 * exp(-q), p90 * exp(+q)].
   * Signed net uses additive margin scaled on detValue / band half-width.
   */
  function conformalizeBand(rawBand, detValue, metricKey, overrideQRel) {
    const q = overrideQRel != null ? overrideQRel : (CQR_DEFAULTS.q_rel[metricKey] != null ? CQR_DEFAULTS.q_rel[metricKey] : 0.35);
    const isSigned = metricKey === "net";
    if (!isSigned && rawBand.p10 > 0 && rawBand.p90 > 0) {
      const mult = Math.exp(q);
      const lo = rawBand.p10 / mult;
      const hi = rawBand.p90 * mult;
      return {
        p10: lo,
        p50: rawBand.p50,
        p90: hi,
        conformal_mode: "log_cqr",
        conformal_q: q,
        conformal_mult: mult,
      };
    }
    const scale = Math.max(Math.abs(num(detValue, rawBand.p50)), Math.abs(rawBand.p90 - rawBand.p10) * 0.5);
    const margin = q * scale;
    const lo = rawBand.p10 - margin;
    const hi = rawBand.p90 + margin;
    return {
      p10: isSigned ? lo : Math.max(0, lo),
      p50: rawBand.p50,
      p90: hi,
      conformal_mode: "additive_cqr",
      conformal_q: q,
      conformal_margin: margin,
    };
  }

  const api = {
    ANCHOR,
    BASE_DEPTS,
    LOW_END_FIXED_SHARE,
    PARAMS,
    CQR_DEFAULTS,
    nfpaCrowdManagers,
    purpleGuideMedicalTier,
    sanitationFloor,
    eventbriteFeeBenchmark,
    scaleDepartments,
    conformalQuantile,
    cqrLogScore,
    conformalizeBand,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.CalibrationV2 = api;
})(typeof window !== "undefined" ? window : globalThis);
