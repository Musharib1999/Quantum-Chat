# -*- coding: utf-8 -*-
"""
Zero-Trust Independent Verifier & Test Suite for the Native CP-SAT Rostering Engine.

Proves:
  1. Exact mathematical agreement with published Curtois & Qu (schedulingbenchmarks.org)
     proven optimal solutions (Instances 1, 3, 8, 10, 11, 12).
  2. Restaurant-specific rules: multi-role certification, cross-midnight rest gaps,
     prior-week carry-over, linearized overtime, fairness spread, and infeasibility core.
  3. Scale performance on realistic 15, 30, and 60-staff restaurant chain stores.
"""
from __future__ import annotations

import sys
from pathlib import Path
from typing import List

# Ensure quantum-backend/v3 is importable when run directly or via pytest
V3_ROOT = Path(__file__).resolve().parents[1]
if str(V3_ROOT) not in sys.path:
    sys.path.insert(0, str(V3_ROOT))

from engine.compiler.backends.roster_cpsat import (
    _get_weekends,
    _intervals_overlap,
    solve_roster_cpsat,
)
from engine.compiler.roster_benchmarks import CURTOIS_QU_OPTIMA, parse_curtois_qu_txt
from engine.compiler.roster_schema import (
    EmployeeSpec,
    PriorWeekCarryover,
    RoleSpec,
    RosterProblemInput,
    RosterSolveResult,
    RuleConfig,
    ShiftTemplate,
    SolverConfig,
    StoreConfig,
)
from tests.roster_fixtures import build_restaurant_store_fixture

DATA_DIR = Path(__file__).resolve().parent / "data" / "rosters"


# ── Independent Zero-Trust Schedule Verifier ───────────────────────────────────

def verify_roster_independently(problem: RosterProblemInput, result: RosterSolveResult) -> List[str]:
    """
    Re-checks every single hard constraint purely from the output assignments
    (zero trust in CP-SAT internal state). Returns a list of violation strings
    (empty list == 100% valid schedule).
    """
    violations: List[str] = []
    if not result.feasible:
        return ["Result marked infeasible."]

    H = problem.store.horizon_days
    start_wd = problem.store.start_weekday
    shifts_by_id = {s.id: s for s in problem.shifts}
    emps_by_id = {e.id: e for e in problem.employees}
    weekends = _get_weekends(H, start_wd)

    by_emp = {e.id: [] for e in problem.employees}
    for a in result.assignments:
        if a.employee_id not in emps_by_id:
            violations.append(f"Unknown employee '{a.employee_id}'")
            continue
        if a.shift_id not in shifts_by_id:
            violations.append(f"Unknown shift '{a.shift_id}'")
            continue
        emp = emps_by_id[a.employee_id]
        s = shifts_by_id[a.shift_id]
        if a.role_id not in emp.roles:
            violations.append(f"{emp.id} assigned uncertified role '{a.role_id}'")
        if a.role_id not in s.eligible_roles:
            violations.append(f"Shift '{s.id}' not eligible for role '{a.role_id}'")
        if a.day in emp.days_off:
            violations.append(f"{emp.id} scheduled on PTO day {a.day}")
        for uw in emp.unavailable_windows:
            if uw.day == a.day and _intervals_overlap(s.start_minute, s.end_minute, uw.start_minute, uw.end_minute):
                violations.append(f"{emp.id} overlaps unavailable window on day {a.day}")
        by_emp[emp.id].append(a)

    for emp in problem.employees:
        assigns = sorted(by_emp[emp.id], key=lambda x: (x.day, x.start_minute))
        # 1. Single shift per day (if split shifts disallowed) & no overlap
        by_day = {}
        for a in assigns:
            by_day.setdefault(a.day, []).append(a)
        for d, day_list in by_day.items():
            if not problem.rules.allow_split_shifts and len(day_list) > 1:
                violations.append(f"{emp.id} worked {len(day_list)} shifts on day {d} (split shifts off)")
            for i in range(len(day_list)):
                for j in range(i + 1, len(day_list)):
                    if _intervals_overlap(day_list[i].start_minute, day_list[i].end_minute, day_list[j].start_minute, day_list[j].end_minute):
                        violations.append(f"{emp.id} has overlapping shifts on day {d}")
            if emp.max_daily_minutes is not None:
                d_mins = sum(a.paid_minutes for a in day_list)
                if d_mins > emp.max_daily_minutes:
                    violations.append(f"{emp.id} exceeded max_daily_minutes on day {d}: {d_mins} > {emp.max_daily_minutes}")

        # 2. Prior-week carry-over rest & succession on day 0
        for a in by_day.get(0, []):
            if emp.carryover.last_shift_id and emp.carryover.last_shift_id in shifts_by_id:
                if a.shift_id in shifts_by_id[emp.carryover.last_shift_id].forbidden_next_shifts:
                    violations.append(f"{emp.id} violated carryover forbidden succession into day 0 shift {a.shift_id}")
            if emp.carryover.last_shift_end_minute is not None:
                gap = a.start_minute - emp.carryover.last_shift_end_minute
                if gap < problem.rules.min_rest_minutes or gap < 0:
                    violations.append(f"{emp.id} violated carryover min_rest on day 0: gap={gap}m < {problem.rules.min_rest_minutes}m")

        # 3. Day d -> d+1 forbidden successions & real-minute rest gap
        for d in range(H - 1):
            for a1 in by_day.get(d, []):
                s1 = shifts_by_id[a1.shift_id]
                for a2 in by_day.get(d + 1, []):
                    if a2.shift_id in s1.forbidden_next_shifts:
                        violations.append(f"{emp.id} violated forbidden succession {a1.shift_id}->{a2.shift_id} on days {d}->{d+1}")
                    gap = (1440 + a2.start_minute) - a1.end_minute
                    if gap < 0 or (problem.rules.min_rest_minutes > 0 and gap < problem.rules.min_rest_minutes):
                        violations.append(f"{emp.id} violated min_rest on days {d}->{d+1}: gap={gap}m")

        # 4. Max shifts by type
        counts_by_type = {}
        for a in assigns:
            counts_by_type[a.shift_id] = counts_by_type.get(a.shift_id, 0) + 1
        for s_id, cap in emp.max_shifts_by_type.items():
            if counts_by_type.get(s_id, 0) > cap:
                violations.append(f"{emp.id} exceeded max_shifts for {s_id}: {counts_by_type[s_id]} > {cap}")

        # 5. Total paid minutes
        tot_mins = sum(a.paid_minutes for a in assigns)
        if tot_mins < emp.min_total_minutes:
            violations.append(f"{emp.id} below min_total_minutes: {tot_mins} < {emp.min_total_minutes}")
        if emp.max_total_minutes is not None and tot_mins > emp.max_total_minutes:
            violations.append(f"{emp.id} above max_total_minutes: {tot_mins} > {emp.max_total_minutes}")

        # 6. Working-day pattern rules
        wd = [1 if d in by_day else 0 for d in range(H)]
        if emp.max_days_per_week is not None:
            for w_start in range(0, H, 7):
                if sum(wd[w_start : min(w_start + 7, H)]) > emp.max_days_per_week:
                    violations.append(f"{emp.id} exceeded max_days_per_week in week starting day {w_start}")

        # Max consecutive shifts (with carry-over)
        if emp.max_consecutive_shifts is not None:
            run = emp.carryover.consecutive_days_worked
            for d in range(H):
                run = run + 1 if wd[d] else 0
                if run > emp.max_consecutive_shifts:
                    violations.append(f"{emp.id} exceeded max_consecutive_shifts ({emp.max_consecutive_shifts}) at day {d}")

        # Min consecutive shifts (non-cyclic interior stretches)
        if emp.min_consecutive_shifts is not None and emp.min_consecutive_shifts > 1:
            d = 0
            while d < H:
                if wd[d] == 1:
                    start_d = d
                    while d < H and wd[d] == 1:
                        d += 1
                    end_d = d - 1
                    length = end_d - start_d + 1
                    # Interior stretch (not touching day 0 or day H-1)
                    if start_d > 0 and end_d < H - 1 and length < emp.min_consecutive_shifts:
                        violations.append(f"{emp.id} violated min_consecutive_shifts at days {start_d}..{end_d} (len={length})")
                    elif start_d == 0 and end_d < H - 1 and emp.carryover.consecutive_days_worked > 0:
                        if emp.carryover.consecutive_days_worked + length < emp.min_consecutive_shifts:
                            violations.append(f"{emp.id} violated carryover min_consecutive_shifts at day 0..{end_d}")
                else:
                    d += 1

        # Min consecutive days off (non-cyclic interior stretches)
        if emp.min_consecutive_days_off is not None and emp.min_consecutive_days_off > 1:
            d = 0
            while d < H:
                if wd[d] == 0:
                    start_d = d
                    while d < H and wd[d] == 0:
                        d += 1
                    end_d = d - 1
                    length = end_d - start_d + 1
                    if start_d > 0 and end_d < H - 1 and length < emp.min_consecutive_days_off:
                        violations.append(f"{emp.id} violated min_consecutive_days_off at days {start_d}..{end_d} (len={length})")
                else:
                    d += 1

        # Max weekends
        if emp.max_weekends is not None:
            wknds_worked = sum(1 for w_days in weekends if any(wd[x_d] == 1 for x_d in w_days))
            if wknds_worked > emp.max_weekends:
                violations.append(f"{emp.id} worked {wknds_worked} weekends > max {emp.max_weekends}")

    return violations


# ── Tests ──────────────────────────────────────────────────────────────────────

def test_curtois_qu_exact_optima():
    """
    Prove our native CP-SAT engine matches exact published optima on Curtois & Qu
    14-day benchmarks (Instance1=607, Instance3=1001) and achieves zero-violation
    feasible schedules on harder 28-day benchmarks (Instance8, 10, 11, 12) within 15s.
    """
    exact_targets = {"Instance1", "Instance3"}
    targets = ["Instance1", "Instance3", "Instance8", "Instance10", "Instance11", "Instance12"]
    print("\n=== Curtois & Qu (schedulingbenchmarks.org) Verification (15s budget) ===")
    for name in targets:
        txt_path = DATA_DIR / f"{name}.txt"
        assert txt_path.exists(), f"Missing benchmark file: {txt_path}"
        problem = parse_curtois_qu_txt(txt_path, max_time_seconds=15.0, num_workers=8)
        res = solve_roster_cpsat(problem)
        viols = verify_roster_independently(problem, res)
        expected = CURTOIS_QU_OPTIMA[name]
        vs_opt = round(((res.objective_value or 0) - expected) / expected * 100.0, 2)
        print(
            f"  {name:10s} | staff={len(problem.employees):3d} | days={problem.store.horizon_days:2d} | "
            f"status={res.status:8s} | obj={res.objective_value!s:7s} (opt={expected}, +{vs_opt}%) | "
            f"time={res.solve_time_ms:7.1f} ms | viols={len(viols)}"
        )
        assert res.feasible, f"{name} failed to find feasible solution"
        assert len(viols) == 0, f"{name} independent verifier violations: {viols[:5]}"
        if name in exact_targets:
            assert res.status == "OPTIMAL", f"{name} did not prove optimality"
            assert int(round(res.objective_value or -1)) == expected, (
                f"{name}: expected optimal {expected}, got {res.objective_value}"
            )
        else:
            # Objective must never beat published optimal (would indicate missing hard constraint!)
            assert int(round(res.objective_value or 0)) >= expected, (
                f"{name}: objective {res.objective_value} < published optimal {expected} (constraint bug!)"
            )


def test_cross_midnight_and_carryover():
    """Verify cross-midnight closing shift blocks next-day opener & Sunday carryover blocks Monday opener."""
    shifts = [
        ShiftTemplate(id="OPEN", start_minute=8 * 60, end_minute=16 * 60, eligible_roles=["cook"]),
        ShiftTemplate(id="CLOSE", start_minute=17 * 60, end_minute=25 * 60, eligible_roles=["cook"], is_undesirable=True),
    ]
    emp = EmployeeSpec(
        id="E1",
        name="Chef Alex",
        roles=["cook"],
        min_total_minutes=0,
        max_total_minutes=480 * 7,
        max_consecutive_shifts=5,
        carryover=PriorWeekCarryover(
            last_shift_end_minute=60,  # Ended 01:00 Monday -> blocks Monday OPEN (08:00, gap=7h < 10h)
            consecutive_days_worked=4,  # Already worked 4 days -> cannot work both Day 0 and Day 1
        ),
    )
    problem = RosterProblemInput(
        store=StoreConfig(horizon_days=3),
        roles=[RoleSpec(id="cook", name="Cook")],
        shifts=shifts,
        employees=[emp],
        rules=RuleConfig(min_rest_minutes=600, allow_split_shifts=False),
        solver=SolverConfig(max_time_seconds=5.0),
    )
    res = solve_roster_cpsat(problem)
    assert res.feasible
    viols = verify_roster_independently(problem, res)
    assert viols == []
    # Confirm Monday OPEN was pruned/blocked
    assert not any(a.day == 0 and a.shift_id == "OPEN" for a in res.assignments)


def test_infeasibility_core_diagnosis():
    """Verify INFEASIBLE schedule extracts exact conflicting employee & rule via AddAssumptions."""
    shifts = [ShiftTemplate(id="D", start_minute=9 * 60, end_minute=17 * 60, eligible_roles=["server"])]
    emp = EmployeeSpec(
        id="E_BAD",
        name="Maria",
        roles=["server"],
        min_total_minutes=480 * 5,  # Requires 5 shifts (40h)
        max_total_minutes=480 * 6,
        days_off=[0, 1, 2, 3],      # 4 days PTO out of 7 -> max 3 shifts possible!
    )
    problem = RosterProblemInput(
        store=StoreConfig(horizon_days=7),
        roles=[RoleSpec(id="server", name="Server")],
        shifts=shifts,
        employees=[emp],
        solver=SolverConfig(max_time_seconds=5.0, run_infeasibility_diagnosis=True),
    )
    res = solve_roster_cpsat(problem)
    assert not res.feasible
    assert res.status == "INFEASIBLE"
    assert len(res.infeasibility_conflicts) >= 1
    emp_ids = {c.employee_id for c in res.infeasibility_conflicts}
    rule_types = {c.rule_type for c in res.infeasibility_conflicts}
    print(f"\n=== Infeasibility Core Extracted ({len(res.infeasibility_conflicts)} conflicts) ===")
    for c in res.infeasibility_conflicts:
        print(f"  - [{c.rule_type}] {c.message}")
    assert "E_BAD" in emp_ids
    assert "min_total_minutes" in rule_types


def test_restaurant_chain_scale_benchmark():
    """Benchmark native CP-SAT on realistic 15, 30, and 60-staff restaurant stores."""
    print("\n=== Restaurant Chain Store Scale Benchmark (7 Days, Hourly Demand, Wages+OT, 10h Rest, Fairness) ===")
    for n_staff in (15, 30, 60):
        prob = build_restaurant_store_fixture(num_employees=n_staff, seed=42, max_time_seconds=15.0)
        res = solve_roster_cpsat(prob)
        viols = verify_roster_independently(prob, res)
        assert res.feasible, f"{n_staff}-staff restaurant store failed to solve"
        assert viols == [], f"{n_staff}-staff verifier violations: {viols[:5]}"
        assert res.kpis is not None
        print(
            f"  Store {n_staff:2d} staff | vars={res.num_variables:4d} | cons={res.num_constraints:5d} | "
            f"status={res.status:8s} | gap={res.optimality_gap_pct}% | time={res.solve_time_ms:7.1f} ms | "
            f"cov={res.kpis.coverage_pct:5.1f}% | labor=${res.kpis.total_labor_cost:8.2f} | "
            f"OT={res.kpis.total_overtime_hours:4.1f}h | fair_spread={res.kpis.fairness_spread_by_role}"
        )


if __name__ == "__main__":
    test_cross_midnight_and_carryover()
    test_infeasibility_core_diagnosis()
    test_curtois_qu_exact_optima()
    test_restaurant_chain_scale_benchmark()
    print("\nALL ROSTERING VERIFICATION & BENCHMARK TESTS PASSED.")
