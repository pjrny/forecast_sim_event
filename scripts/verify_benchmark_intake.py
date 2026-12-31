#!/usr/bin/env python3
"""verify_benchmark_intake: the Excel benchmark intake (benchmark.v1) end to end.
1) Blank template regenerates, matches presets_model.json enums, has the 4 tabs and header columns.
2) Every workbook in intake/festival_benchmarks/incoming validates and evaluates; the blank template is ignored.
3) Deterministic: two runs give identical results. Parity: same settings as data/snapshots/<id>.json give the
   exact same engine numbers as snapshot_eval.js (max |diff| = 0).
4) Rejects bad workbooks: email text, bad enum, value without source_status, wrong file name.
5) No email/phone text in any intake file.
"""
import json, os, re, shutil, subprocess, sys, tempfile
from openpyxl import load_workbook

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import benchmark_schema as B  # noqa: E402

fails = 0
def ok(c, m):
    global fails
    print(("PASS " if c else "FAIL ") + m)
    if not c:
        fails += 1

def run_eval(d, extra=()):
    p = subprocess.run([sys.executable, os.path.join(ROOT, "scripts/eval_benchmark_excel.py"), "--dir", os.path.relpath(d, ROOT), "--json-only", *extra], capture_output=True, text=True, cwd=ROOT)
    last = p.stdout.strip().splitlines()[-1] if p.stdout.strip() else "[]"
    return p.returncode, json.loads(last), p.stdout

subprocess.run([sys.executable, os.path.join(ROOT, "scripts/build_benchmark_template.py"), "--blank-only"], check=True, capture_output=True, cwd=ROOT)
tpl = os.path.join(ROOT, "intake/festival_benchmarks/festival_benchmark_template.xlsx")
wb = load_workbook(tpl)
ok(wb.sheetnames == ["Instructions", "1_Festival_Decisions", "2_Simulator_Settings", "3_Actual_Results"], "template has the 4 tabs")
ok(wb["Instructions"]["B4"].value == B.TEMPLATE_VERSION, "template_version " + B.TEMPLATE_VERSION)
pm = json.load(open(os.path.join(ROOT, "presets_model.json")))
ok(sorted(pm["event_types"]) == sorted(B.PRESET_TYPES), "preset types match presets_model.json")
for k, (title, headers, fields, _) in B.SHEETS.items():
    ws = wb[title]
    ok([ws.cell(row=4, column=c).value for c in range(1, 7)] == headers, title + " headers")
    ok(len([r for r in range(5, ws.max_row + 1) if ws.cell(row=r, column=1).value]) == len(fields), title + " has %d keys" % len(fields))

inc = os.path.join(ROOT, "intake/festival_benchmarks/incoming")
files = sorted(f for f in os.listdir(inc) if f.endswith(".xlsx"))
ok(len(files) >= 3, "%d workbooks in incoming/" % len(files))
code, s1, _ = run_eval(inc)
ok(code == 0 and len(s1) == len(files) and all(x["valid"] for x in s1), "all incoming workbooks valid")
code2, s2, _ = run_eval(inc)
ok(json.dumps(s1, sort_keys=True) == json.dumps(s2, sort_keys=True), "deterministic (two runs identical)")
for x in s1:
    ok(x["mape_pct"] is not None and x["n_scored"] > 0, x["file"] + " scored %d metrics" % x["n_scored"])
res = os.path.join(ROOT, "intake/festival_benchmarks/results")
for f in files:
    p = os.path.join(res, f[:-5] + ".json")
    if os.path.exists(p):
        d = json.load(open(p))
        par = d.get("parity_with_snapshot_eval")
        if par:
            ok(par["max_abs_diff"] == 0 and par["fields"] > 0, f + " parity with snapshot_eval (%d fields, max diff %s)" % (par["fields"], par["max_abs_diff"]))

tmp = tempfile.mkdtemp(dir=ROOT)
try:
    src = os.path.join(inc, files[0])
    shutil.copy(tpl, os.path.join(tmp, "festival_benchmark_template.xlsx"))
    def bad(mut, name, msg):
        dst = os.path.join(tmp, name)
        shutil.copy(src, dst)
        w = load_workbook(dst); mut(w); w.save(dst)
        c, s, out = run_eval(tmp)
        hit = [x for x in s if x["file"] == name]
        ok(c == 1 and hit and not hit[0]["valid"], "rejects " + msg)
        os.remove(dst)
    m = re.match(r"(\d{4})_(.+)_benchmark", files[0])
    good = files[0]
    bad(lambda w: w["1_Festival_Decisions"].__setitem__("E5", "contact x@y.org"), good, "email text")
    bad(lambda w: w["2_Simulator_Settings"].__setitem__("C5", "rave"), good, "unknown preset_type")
    bad(lambda w: w["3_Actual_Results"].__setitem__("D5", None), good, "value without source_status")
    bad(lambda w: None, "bonnaroo.xlsx", "wrong file name")
    c, s, _ = run_eval(tmp)
    ok(c == 0 and s == [], "blank template in the folder is ignored")
finally:
    shutil.rmtree(tmp)

pii = re.compile(r"[\w.+-]+@[\w-]+\.[a-z]{2,}|\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b", re.I)
for dp, _, fs in os.walk(os.path.join(ROOT, "intake")):
    for f in fs:
        p = os.path.join(dp, f)
        if f.endswith(".xlsx"):
            w = load_workbook(p, data_only=True)
            txt = " ".join(str(v) for ws in w.worksheets for row in ws.iter_rows(values_only=True) for v in row if isinstance(v, str))
        elif f.endswith((".md", ".json", ".csv")):
            txt = open(p).read()
        else:
            continue
        ok(not pii.search(txt), os.path.relpath(p, ROOT) + " has no email/phone text")
print("verify_benchmark_intake: " + ("PASS" if not fails else "FAIL (%d)" % fails))
sys.exit(1 if fails else 0)
