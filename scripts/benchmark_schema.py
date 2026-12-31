"""benchmark.v1 — single source of truth for the Festival Benchmark Excel intake.

Used by scripts/build_benchmark_template.py (writes the blank template + filled examples) and
scripts/eval_benchmark_excel.py (parses, validates, evaluates). Enum values mirror presets_model.json;
build_benchmark_template.py re-reads presets_model.json and fails if they drift.
"""
TEMPLATE_VERSION = "benchmark.v1"
STATUS_DECISION = ["sourced", "assumed", "unknown"]
STATUS_SETTING = ["sourced", "assumed"]
STATUS_ACTUAL = ["sourced", "assumed", "unknown"]
PRESET_TYPES = ["multiday_camping", "city", "homegrown", "remote_city"]
LINEUP = ["0", "50", "100"]
YES_NO_UNKNOWN = ["yes", "no", "unknown"]
ON_OFF = ["on", "off"]
VENUE_TYPES = ["greenfield_farm", "fairground", "urban_park", "festival_grounds", "stadium_arena", "clear_span_hall", "remote_site", "other"]
TALENT_TIERS = ["local", "regional", "national", "major-headliner", "unknown"]
OUTCOME = ["held", "partially_held", "cancelled", "unknown"]
CONFIDENCE = ["high", "medium", "low"]
GRADES = ["A", "B", "C", "D", "F"]

# (key, label, kind, allowed/format, required)
DECISIONS = [
    ("festival_name", "Festival name", "text", "Public festival name", True),
    ("slug", "File slug", "text", "lowercase-dashes, e.g. lovers-friends", True),
    ("year", "Edition year", "int", "YYYY", True),
    ("edition_note", "Edition note", "text", "e.g. 17th annual", False),
    ("festival_type", "Festival type (simulator preset)", "enum:PRESET_TYPES", "|".join(PRESET_TYPES), True),
    ("city", "City", "text", "City name", False),
    ("state_region", "State / region", "text", "e.g. TN", False),
    ("country", "Country", "text", "ISO-2, e.g. US", False),
    ("venue_type", "Venue type", "enum:VENUE_TYPES", "|".join(VENUE_TYPES), False),
    ("site_size_acres", "Site size (acres)", "num", "number", False),
    ("show_days", "Show days", "int", "integer >= 1 (scheduled days)", True),
    ("attendance", "Attendance (per day peak / unique)", "num", "number of people", True),
    ("capacity", "Capacity", "num", "number of people", False),
    ("sold_out", "Sold out?", "enum:YES_NO_UNKNOWN", "yes|no|unknown", False),
    ("ticket_ga_price", "GA ticket price (multi-day pass, face, USD)", "num", "USD", True),
    ("ticket_ga_early_price", "GA early / presale price", "num", "USD", False),
    ("ticket_ga_plus_price", "GA+ price", "num", "USD", False),
    ("ticket_vip_price", "VIP price (per person)", "num", "USD", False),
    ("ticket_platinum_price", "Platinum / top tier price", "num", "USD", False),
    ("ticket_day_pass_price", "Single-day pass price", "num", "USD", False),
    ("ticket_blended_effective", "Blended effective ticket (all tiers)", "num", "USD", False),
    ("camping", "Camping offered?", "enum:YES_NO_UNKNOWN", "yes|no|unknown", True),
    ("camping_fee", "Camping fee per camper (0 = included)", "num", "USD", False),
    ("camping_share", "Share of attendees camping", "num", "fraction 0-1", False),
    ("lineup_status_at_onsale", "Lineup known at on-sale (%)", "enum:LINEUP", "0|50|100", False),
    ("headliner_tier", "Headliner tier", "enum:TALENT_TIERS", "|".join(TALENT_TIERS), False),
    ("headliner_count", "Number of headliners", "int", "integer", False),
    ("act_count", "Total acts", "int", "integer", False),
    ("talent_budget", "Talent budget (decided / reported)", "num", "USD", False),
    ("rfid", "RFID / cashless wristbands", "enum:YES_NO_UNKNOWN", "yes|no|unknown", False),
    ("sponsors", "Sponsorship approach", "text", "short text (no contact details)", False),
    ("fnb_model", "Food & beverage model", "text", "e.g. vendor rev share, own bars", False),
    ("merch_model", "Merch model", "text", "short text", False),
    ("parking_transport", "Parking / transport", "text", "short text", False),
    ("site_ops", "Site & ops choices", "text", "short text", False),
    ("safety_weather_plan", "Safety / weather plan", "text", "short text", False),
    ("outcome_status", "What happened", "enum:OUTCOME", "|".join(OUTCOME), True),
    ("source_report", "Research source", "text", "report name / folder (no personal names)", True),
    ("muse_report_date", "Research date", "text", "YYYY-MM-DD", False),
]

SETTINGS = [
    ("preset_type", "Simulator event type preset", "enum:PRESET_TYPES", "|".join(PRESET_TYPES), True),
    ("lineup_status", "Lineup status", "enum:LINEUP", "0|50|100 (0 = talent predicted by the simulator)", True),
    ("N", "Attendance N (K1)", "num", "number > 0", True),
    ("show_days", "Show days", "int", "integer >= 1", True),
    ("camping", "Camping", "enum:ON_OFF", "on|off", True),
    ("ticket_price", "GA ticket price (K7)", "num", "USD", True),
    ("camp_fee", "Camping fee (K6)", "num", "USD (ignored when camping=off)", False),
    ("p_camp", "Share camping (K8)", "num", "fraction 0-1 (blank = preset default)", False),
    ("known_talent_fees", "Known talent fees total", "num", "USD; only with lineup 50/100", False),
    ("rfid", "RFID add-on", "enum:ON_OFF", "on|off", True),
    ("safety_weather", "Safety & weather add-on", "enum:ON_OFF", "off (on not supported in benchmark.v1)", True),
    ("sponsors_booths", "Sponsors & booths add-on", "enum:ON_OFF", "off (on not supported in benchmark.v1)", True),
    ("service_fee_rate", "Service fee rate", "num", "fraction 0-1 (blank = Master Budget 3%)", False),
]

ACTUALS = [
    ("total_revenue", "Total revenue", "num", "USD", False),
    ("ticket_revenue", "Ticket (+ camping) revenue", "num", "USD", False),
    ("ancillary_revenue", "All non-ticket revenue", "num", "USD", False),
    ("sponsorship_revenue", "Sponsorship", "num", "USD", False),
    ("fnb_revenue", "Food & beverage (organizer net)", "num", "USD", False),
    ("merch_revenue", "Merch (net)", "num", "USD", False),
    ("vendor_fee_revenue", "Vendor fees", "num", "USD", False),
    ("parking_revenue", "Parking", "num", "USD", False),
    ("total_expenses", "Total expenses", "num", "USD", False),
    ("talent_cost", "Talent cost", "num", "USD", False),
    ("production_cost", "Production (ex-talent)", "num", "USD", False),
    ("site_cost", "Site / ops", "num", "USD", False),
    ("marketing_cost", "Marketing", "num", "USD", False),
    ("staff_cost", "Staff / security", "num", "USD", False),
    ("ticketing_cost", "Ticketing", "num", "USD", False),
    ("pre_production_cost", "Pre-production", "num", "USD", False),
    ("misc_cost", "Misc", "num", "USD", False),
    ("annual_ops_cost", "Annual ops", "num", "USD", False),
    ("net_profit_loss", "Net profit / loss", "num", "USD (negative = loss)", False),
    ("break_even_attendance", "Break-even attendance", "num", "people (kept, not scored yet: no engine output)", False),
    ("break_even_ticket_price", "Break-even ticket price", "num", "USD per ticket (compared with K2)", False),
    ("break_even_per_head", "Break-even cost per head", "num", "USD", False),
    ("muse_grade", "Research grade", "enum:GRADES", "A|B|C|D|F", False),
    ("muse_confidence", "Research confidence", "enum:CONFIDENCE", "high|medium|low", False),
]

ENUMS = {
    "PRESET_TYPES": PRESET_TYPES, "LINEUP": LINEUP, "YES_NO_UNKNOWN": YES_NO_UNKNOWN, "ON_OFF": ON_OFF,
    "VENUE_TYPES": VENUE_TYPES, "TALENT_TIERS": TALENT_TIERS, "OUTCOME": OUTCOME, "CONFIDENCE": CONFIDENCE, "GRADES": GRADES,
}
SHEETS = {
    "decisions": ("1_Festival_Decisions", ["field_key", "label", "value", "source_status", "source_note_or_url", "allowed_or_format"], DECISIONS, STATUS_DECISION),
    "settings": ("2_Simulator_Settings", ["sim_param", "label", "value_used", "source_status", "mapping_note", "allowed_or_format"], SETTINGS, STATUS_SETTING),
    "actuals": ("3_Actual_Results", ["metric_key", "label", "actual_value", "source_status", "source_note_or_url", "allowed_or_format"], ACTUALS, STATUS_ACTUAL),
}
