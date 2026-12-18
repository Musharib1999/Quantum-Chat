# -*- coding: utf-8 -*-
"""
End-to-End Verification Suite for Phase 3 Restaurant Rostering I/O & APIs:
  1. Multi-sheet .xlsx template generation -> import -> CP-SAT solve -> verify -> export (.xlsx + CSVs)
  2. Raw CSV import with human-readable times (HH:MM, HH:MM+1) & day names (Mon..Sun)
  3. Structured row-level validation errors on malformed data
  4. Full FastAPI TestClient round-trip across /engine/roster/{template,import,validate,solve,export}
"""
from __future__ import annotations

import base64
import csv
import io
import sys
from pathlib import Path

from openpyxl import load_workbook

V3_ROOT = Path(__file__).resolve().parents[1]
if str(V3_ROOT) not in sys.path:
    sys.path.insert(0, str(V3_ROOT))

from engine.compiler.backends.roster_cpsat import solve_roster_cpsat
from engine.connectors.roster_io import (
    export_coverage_csv,
    export_roster_grid_csv,
    export_roster_xlsx,
    generate_sample_xlsx_from_problem,
    import_roster_from_csvs,
    import_roster_from_xlsx,
)
from tests.roster_fixtures import build_restaurant_store_fixture
from tests.test_roster_cpsat import verify_roster_independently


def test_xlsx_full_roundtrip_30_staff():
    """Generate 30-staff .xlsx -> import -> solve to OPTIMAL -> verify 0 viols -> export .xlsx & CSV."""
    seed_prob = build_restaurant_store_fixture(num_employees=30, seed=42, max_time_seconds=15.0)
    xlsx_bytes = generate_sample_xlsx_from_problem(seed_prob)
    assert len(xlsx_bytes) > 4000

    imported_prob, errs = import_roster_from_xlsx(xlsx_bytes, solver_dict={"max_time_seconds": 15.0, "num_workers": 8})
    assert errs == [], f"Unexpected import errors: {errs}"
    assert imported_prob is not None
    assert len(imported_prob.employees) == 30
    assert len(imported_prob.shifts) == 4
    assert len(imported_prob.demand_buckets) == len(seed_prob.demand_buckets)

    res = solve_roster_cpsat(imported_prob)
    assert res.feasible
    assert res.status == "OPTIMAL"
    viols = verify_roster_independently(imported_prob, res)
    assert viols == [], f"Independent verifier found violations: {viols[:5]}"

    # Export publish-ready CSV grid
    grid_csv = export_roster_grid_csv(imported_prob, res)
    grid_rows = list(csv.reader(io.StringIO(grid_csv)))
    assert grid_rows[0][:3] == ["Employee ID", "Name", "Roles"]
    assert len(grid_rows) == 31  # 1 header + 30 employees

    # Export Coverage Audit CSV
    cov_csv = export_coverage_csv(imported_prob, res)
    cov_rows = list(csv.reader(io.StringIO(cov_csv)))
    assert cov_rows[0] == ["Day", "Interval / Shift", "Role", "Required", "Assigned", "Under", "Over", "Status"]
    assert len(cov_rows) == 1 + len(imported_prob.demand_buckets)

    # Export multi-sheet publish-ready .xlsx
    out_xlsx = export_roster_xlsx(imported_prob, res)
    wb = load_workbook(io.BytesIO(out_xlsx))
    assert wb.sheetnames == ["Weekly Schedule", "Coverage Audit", "KPI Summary"]
    print(
        f"  [PASS] 30-staff .xlsx round-trip: status={res.status} | time={res.solve_time_ms:.1f} ms | "
        f"cov={res.kpis.coverage_pct}% | labor=${res.kpis.total_labor_cost:.2f} | export={len(out_xlsx)} bytes"
    )


def test_csv_import_and_solve():
    """Import human-friendly CSVs (Mon..Sun, 17:00-01:00+1) and solve with 0 violations."""
    shifts_csv = "\n".join([
        "id,name,start_time,end_time,unpaid_break_minutes,eligible_roles,is_undesirable",
        "OPEN,Opening,08:00,16:00,30,cook|server,FALSE",
        "CLOSE,Closing,17:00,01:00+1,30,cook|server,TRUE",
    ])
    employees_csv = "\n".join([
        "id,name,roles,hourly_wage,min_weekly_hours,max_weekly_hours,overtime_threshold_hours,max_consecutive_days,days_off",
        "E1,Chef Maya,cook,21.0,15,40,40,5,Mon",
        "E2,Chef Liam,cook,20.0,15,40,40,5,Tue",
        "E3,Sam,server|cook,16.5,15,40,40,5,",
        "E4,Nadia,server,15.5,15,40,40,5,Wed",
    ])
    demand_csv = "\n".join([
        "day,start_time,end_time,role_id,required,weight_under,weight_over",
        "Mon,08:00,16:00,cook,1,100,5",
        "Mon,17:00,24:00,cook,1,100,5",
        "Tue,08:00,16:00,server,1,100,5",
        "Tue,17:00,24:00,server,1,100,5",
    ])
    availability_csv = "\n".join([
        "employee_id,day,kind,shift_id,weight",
        "E3,Mon,avoid,CLOSE,10",
    ])
    prob, errs = import_roster_from_csvs(
        employees_csv=employees_csv,
        shifts_csv=shifts_csv,
        demand_csv=demand_csv,
        availability_csv=availability_csv,
        rules_dict={"min_rest_minutes": 600, "weight_labor_cost": 1.0, "weight_fairness": 10},
    )
    assert errs == [], f"Unexpected CSV errors: {errs}"
    assert prob is not None
    res = solve_roster_cpsat(prob)
    assert res.feasible and res.status == "OPTIMAL"
    assert verify_roster_independently(prob, res) == []
    print(f"  [PASS] CSV human-format import & solve: status={res.status} | time={res.solve_time_ms:.1f} ms")


def test_row_level_validation_errors():
    """Confirm malformed CSV rows produce structured sheet/row/field errors."""
    shifts_csv = "\n".join([
        "id,start_time,end_time,eligible_roles",
        "OPEN,08:00,16:00,cook|server",
        "BAD_TIME,25:99,16:00,cook",
    ])
    employees_csv = "\n".join([
        "id,name,roles,min_weekly_hours,max_weekly_hours",
        "E1,Alice,cook,30,40",
        "E1,Duplicate Alice,cook,20,40",
        "E2,Bob,astronaut,20,40",
        "E3,Cara,server,45,30",
    ])
    demand_csv = "\n".join([
        "day,start_time,end_time,role_id,required",
        "Mon,08:00,16:00,cook,1",
    ])
    prob, errs = import_roster_from_csvs(employees_csv, shifts_csv, demand_csv)
    assert prob is None
    assert len(errs) >= 4
    sheets = {e.sheet for e in errs}
    assert "Shifts" in sheets and "Employees" in sheets
    print(f"  [PASS] Row-level validation caught {len(errs)} error(s) cleanly.")


def test_fastapi_engine_roster_endpoints():
    """Verify live FastAPI /engine/roster/{template,import,validate,solve,export} endpoints."""
    from fastapi.testclient import TestClient
    from engine.app import app

    client = TestClient(app)

    # 1. GET /engine/roster/template
    r_tpl = client.get("/engine/roster/template?num_employees=15")
    assert r_tpl.status_code == 200, r_tpl.text
    tpl_data = r_tpl.json()
    assert tpl_data["format"] == "xlsx" and tpl_data["content_base64"]

    # 2. POST /engine/roster/import
    r_imp = client.post("/engine/roster/import", json={"xlsx_base64": tpl_data["content_base64"]})
    assert r_imp.status_code == 200, r_imp.text
    imp_data = r_imp.json()
    assert imp_data["valid"] is True and imp_data["problem"] is not None

    # 3. POST /engine/roster/validate
    r_val = client.post("/engine/roster/validate", json=imp_data["problem"])
    assert r_val.status_code == 200, r_val.text
    assert r_val.json()["valid"] is True
    assert r_val.json()["summary"]["employees"] == 15

    # 4. POST /engine/roster/solve
    r_sol = client.post("/engine/roster/solve", json=imp_data["problem"])
    assert r_sol.status_code == 200, r_sol.text
    sol_data = r_sol.json()
    assert sol_data["feasible"] is True
    assert sol_data["status"] == "OPTIMAL"

    # 5. POST /engine/roster/export (xlsx + csv)
    r_exp_xlsx = client.post(
        "/engine/roster/export",
        json={"problem": imp_data["problem"], "result": sol_data, "format": "xlsx"},
    )
    assert r_exp_xlsx.status_code == 200, r_exp_xlsx.text
    raw_xlsx = base64.b64decode(r_exp_xlsx.json()["content_base64"])
    wb = load_workbook(io.BytesIO(raw_xlsx))
    assert wb.sheetnames == ["Weekly Schedule", "Coverage Audit", "KPI Summary"]

    r_exp_csv = client.post(
        "/engine/roster/export",
        json={"problem": imp_data["problem"], "result": sol_data, "format": "csv"},
    )
    assert r_exp_csv.status_code == 200, r_exp_csv.text
    assert "Employee ID,Name,Roles" in r_exp_csv.json()["content"]
    print(
        f"  [PASS] FastAPI /engine/roster/* full 5-step pipeline: "
        f"15-staff solved to {sol_data['status']} in {sol_data['solve_time_ms']:.1f} ms"
    )


if __name__ == "__main__":
    print("=== Phase 3 Restaurant Rostering I/O & API End-to-End Tests ===")
    test_xlsx_full_roundtrip_30_staff()
    test_csv_import_and_solve()
    test_row_level_validation_errors()
    test_fastapi_engine_roster_endpoints()
    print("\nALL PHASE 3 I/O & API TESTS PASSED.")
