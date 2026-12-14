# -*- coding: utf-8 -*-
"""
Native Google OR-Tools CP-SAT Restaurant & Workforce Rostering Engine (P0).

Zero-LLM, deterministic constraint-programming solver supporting:
  - Multi-role certification pruning x[e, d, s, r]
  - Exact minute-interval overlap & cross-midnight rest gaps
  - Prior-week carry-over (rest gap + consecutive days tail)
  - Weekly/daily paid hours, linearized overtime, max days/week, max weekends
  - Non-cyclic min/max consecutive shifts & min consecutive days off
  - Shift-level cover AND hourly/interval demand buckets (under/over penalties)
  - Shift-on / shift-off preferences & linear minimax fairness on undesirable shifts
  - Automatic Infeasibility Core extraction via CP-SAT AddAssumptions
"""
from __future__ import annotations

import math
import time
from typing import Dict, List, Optional, Tuple

from ortools.sat.python import cp_model

from ..roster_schema import (
    CoverageResult,
    EmployeeSummary,
    InfeasibilityConflict,
    RosterAssignment,
    RosterKPIs,
    RosterProblemInput,
    RosterSolveResult,
    ShiftTemplate,
)


def _intervals_overlap(a_start: int, a_end: int, b_start: int, b_end: int) -> bool:
    return a_start < b_end and b_start < a_end


def _shift_covers_bucket(shift: ShiftTemplate, b_start: int, b_end: int) -> bool:
    """True if shift overlaps at least half of the demand bucket interval."""
    overlap = min(shift.end_minute, b_end) - max(shift.start_minute, b_start)
    return overlap > 0 and overlap * 2 >= (b_end - b_start)


def _get_weekends(horizon_days: int, start_weekday: int) -> List[List[int]]:
    """
    Group Saturday (weekday=5) and Sunday (weekday=6) into weekend buckets.
    """
    weekends: List[List[int]] = []
    d = 0
    while d < horizon_days:
        wd = (start_weekday + d) % 7
        if wd == 5:
            pair = [d]
            if d + 1 < horizon_days:
                pair.append(d + 1)
            weekends.append(pair)
            d += 2
        elif wd == 6:
            weekends.append([d])
            d += 1
        else:
            d += 1
    return weekends


def _build_and_solve(
    problem: RosterProblemInput,
    diagnostic_mode: bool = False,
) -> Tuple[
    cp_model.CpSolver,
    int,
    Dict[Tuple[int, int, str, str], cp_model.IntVar],
    Dict[Tuple[int, int, str], cp_model.IntVar],
    Dict[Tuple[int, int], cp_model.IntVar],
    Dict[int, List[cp_model.IntVar]],
    List[Tuple[str, Optional[str], str, str, cp_model.IntVar]],
    int,
    int,
    int,
    int,
]:
    """
    Build the CP-SAT model and solve it.
    When diagnostic_mode=True, hard employee/rule constraints are gated with
    assumption literals so CP-SAT can extract SufficientAssumptionsForInfeasibility.
    """
    model = cp_model.CpModel()
    H = problem.store.horizon_days
    start_wd = problem.store.start_weekday
    shifts_by_id: Dict[str, ShiftTemplate] = {s.id: s for s in problem.shifts}
    shift_ids = [s.id for s in problem.shifts]
    employees = problem.employees
    rules = problem.rules

    # Determine integer objective scaling: 1 if all objective weights are exact integers
    # and labor cost is disabled; 100 otherwise (preserves cents precision).
    needs_scale = (
        rules.weight_labor_cost > 0.0
        or abs(rules.weight_preferences - round(rules.weight_preferences)) > 1e-9
    )
    obj_scale = 100 if needs_scale else 1

    # Track assumption literals in diagnostic_mode:
    # (rule_id, employee_id, rule_type, human_message, literal_var)
    assumptions: List[Tuple[str, Optional[str], str, str, cp_model.IntVar]] = []

    def make_assumption(rule_id: str, emp_id: Optional[str], rule_type: str, msg: str) -> Optional[cp_model.IntVar]:
        if not diagnostic_mode:
            return None
        lit = model.NewBoolVar(f"assump_{len(assumptions)}_{rule_id}")
        assumptions.append((rule_id, emp_id, rule_type, msg, lit))
        return lit

    def add_gated(ct, lit: Optional[cp_model.IntVar]) -> None:
        if lit is not None:
            ct.OnlyEnforceIf(lit)

    # ── 1. Decision Variables x[e_idx, d, s_id, role_id] ───────────────────────
    x: Dict[Tuple[int, int, str, str], cp_model.IntVar] = {}
    num_vars = 0

    for e_idx, emp in enumerate(employees):
        emp_roles = set(emp.roles)
        days_off_set = set(emp.days_off)
        unavail_by_day: Dict[int, List[Tuple[int, int]]] = {}
        for uw in emp.unavailable_windows:
            unavail_by_day.setdefault(uw.day, []).append((uw.start_minute, uw.end_minute))

        for d in range(H):
            for s in problem.shifts:
                if emp.max_shifts_by_type.get(s.id, 1) == 0:
                    continue
                if not diagnostic_mode:
                    if d in days_off_set:
                        continue
                    if emp.max_daily_minutes is not None and s.paid_minutes > emp.max_daily_minutes:
                        continue
                    # Unavailable window check (including cross-midnight spill into d+1)
                    blocked_win = False
                    for u_start, u_end in unavail_by_day.get(d, []):
                        if _intervals_overlap(s.start_minute, s.end_minute, u_start, u_end):
                            blocked_win = True
                            break
                    if not blocked_win and s.end_minute > 1440 and d + 1 < H:
                        for u_start, u_end in unavail_by_day.get(d + 1, []):
                            if _intervals_overlap(0, s.end_minute - 1440, u_start, u_end):
                                blocked_win = True
                                break
                    if blocked_win:
                        continue
                    # Prior-week carry-over on day 0
                    if d == 0:
                        if emp.carryover.last_shift_id and emp.carryover.last_shift_id in shifts_by_id:
                            if s.id in shifts_by_id[emp.carryover.last_shift_id].forbidden_next_shifts:
                                continue
                        if emp.carryover.last_shift_end_minute is not None:
                            gap = s.start_minute - emp.carryover.last_shift_end_minute
                            if gap < rules.min_rest_minutes or gap < 0:
                                continue

                valid_roles = [r for r in s.eligible_roles if r in emp_roles]
                for r in valid_roles:
                    x[(e_idx, d, s.id, r)] = model.NewBoolVar(f"x_{e_idx}_{d}_{s.id}_{r}")
                    num_vars += 1

    # Helper booleans: worked_shift[e, d, s] and worked_day[e, d]
    worked_shift: Dict[Tuple[int, int, str], cp_model.IntVar] = {}
    worked_day: Dict[Tuple[int, int], cp_model.IntVar] = {}

    for e_idx, emp in enumerate(employees):
        for d in range(H):
            day_shift_vars: List[cp_model.IntVar] = []
            for s in problem.shifts:
                role_vars = [
                    x[(e_idx, d, s.id, r)]
                    for r in s.eligible_roles
                    if (e_idx, d, s.id, r) in x
                ]
                if not role_vars:
                    continue
                if len(role_vars) == 1:
                    ws = role_vars[0]
                else:
                    ws = model.NewBoolVar(f"ws_{e_idx}_{d}_{s.id}")
                    model.Add(sum(role_vars) == ws)
                    num_vars += 1
                worked_shift[(e_idx, d, s.id)] = ws
                day_shift_vars.append(ws)

            wd_var = model.NewBoolVar(f"wd_{e_idx}_{d}")
            num_vars += 1
            worked_day[(e_idx, d)] = wd_var

            if not day_shift_vars:
                model.Add(wd_var == 0)
            elif not rules.allow_split_shifts:
                model.Add(sum(day_shift_vars) == wd_var)
            else:
                model.Add(sum(day_shift_vars) >= wd_var)
                for ws in day_shift_vars:
                    model.Add(ws <= wd_var)
                # Same-day overlap & minimum rest between split shifts
                present_shifts = [s for s in problem.shifts if (e_idx, d, s.id) in worked_shift]
                for i in range(len(present_shifts)):
                    for j in range(i + 1, len(present_shifts)):
                        s1, s2 = present_shifts[i], present_shifts[j]
                        if s1.start_minute > s2.start_minute:
                            s1, s2 = s2, s1
                        if _intervals_overlap(s1.start_minute, s1.end_minute, s2.start_minute, s2.end_minute):
                            model.Add(worked_shift[(e_idx, d, s1.id)] + worked_shift[(e_idx, d, s2.id)] <= 1)

    # ── 2. Hard Constraints (with diagnostic assumption gating if enabled) ─────
    weekends = _get_weekends(H, start_wd)
    ot_vars_by_emp: Dict[int, List[cp_model.IntVar]] = {}

    for e_idx, emp in enumerate(employees):
        emp_label = emp.name or emp.id

        # Diagnostic-mode explicit PTO / unavailable / carry-over / daily-max enforcement
        if diagnostic_mode:
            if emp.days_off:
                lit_pto = make_assumption(
                    f"pto_{emp.id}",
                    emp.id,
                    "days_off",
                    f"Employee {emp_label}: PTO / unavailable days ({len(emp.days_off)} day(s))",
                )
                for d in emp.days_off:
                    if 0 <= d < H:
                        add_gated(model.Add(worked_day[(e_idx, d)] == 0), lit_pto)
            if emp.carryover.last_shift_end_minute is not None or emp.carryover.last_shift_id:
                lit_co = make_assumption(
                    f"carryover_{emp.id}",
                    emp.id,
                    "prior_week_carryover",
                    f"Employee {emp_label}: prior-week rest / succession carry-over on Day 0",
                )
                for s in problem.shifts:
                    if (e_idx, 0, s.id) not in worked_shift:
                        continue
                    violates_co = False
                    if emp.carryover.last_shift_id and emp.carryover.last_shift_id in shifts_by_id:
                        if s.id in shifts_by_id[emp.carryover.last_shift_id].forbidden_next_shifts:
                            violates_co = True
                    if emp.carryover.last_shift_end_minute is not None:
                        gap = s.start_minute - emp.carryover.last_shift_end_minute
                        if gap < rules.min_rest_minutes or gap < 0:
                            violates_co = True
                    if violates_co:
                        add_gated(model.Add(worked_shift[(e_idx, 0, s.id)] == 0), lit_co)

        # 2a. Forbidden shift successions & real-minute rest gap (day d -> d+1)
        lit_rest = make_assumption(
            f"rest_{emp.id}",
            emp.id,
            "min_rest_and_successions",
            f"Employee {emp_label}: minimum rest ({rules.min_rest_minutes / 60:.1f}h) & forbidden shift successions",
        )
        for d in range(H - 1):
            for s1 in problem.shifts:
                if (e_idx, d, s1.id) not in worked_shift:
                    continue
                for s2 in problem.shifts:
                    if (e_idx, d + 1, s2.id) not in worked_shift:
                        continue
                    forbidden_succ = s2.id in s1.forbidden_next_shifts
                    gap_mins = (1440 + s2.start_minute) - s1.end_minute
                    violates_rest = gap_mins < 0 or (rules.min_rest_minutes > 0 and gap_mins < rules.min_rest_minutes)
                    if forbidden_succ or violates_rest:
                        add_gated(
                            model.AddBoolOr([worked_shift[(e_idx, d, s1.id)].Not(), worked_shift[(e_idx, d + 1, s2.id)].Not()]),
                            lit_rest,
                        )

        # 2b. Max shifts per shift type
        for s_id, cap in emp.max_shifts_by_type.items():
            if cap <= 0:
                continue
            s_vars = [worked_shift[(e_idx, d, s_id)] for d in range(H) if (e_idx, d, s_id) in worked_shift]
            if s_vars:
                lit_ms = make_assumption(
                    f"max_shift_{emp.id}_{s_id}",
                    emp.id,
                    "max_shifts_by_type",
                    f"Employee {emp_label}: max {cap} shift(s) of type '{s_id}'",
                )
                add_gated(model.Add(sum(s_vars) <= cap), lit_ms)

        # 2c. Total paid minutes (min / max)
        total_min_terms = [
            shifts_by_id[s_id].paid_minutes * ws
            for d in range(H)
            for s_id in shift_ids
            if (e_idx, d, s_id) in worked_shift
            for ws in [worked_shift[(e_idx, d, s_id)]]
        ]
        total_min_expr = sum(total_min_terms) if total_min_terms else 0
        if emp.min_total_minutes > 0:
            lit_min_m = make_assumption(
                f"min_mins_{emp.id}",
                emp.id,
                "min_total_minutes",
                f"Employee {emp_label}: minimum total hours ({emp.min_total_minutes / 60:.1f}h)",
            )
            add_gated(model.Add(total_min_expr >= emp.min_total_minutes), lit_min_m)
        if emp.max_total_minutes is not None:
            lit_max_m = make_assumption(
                f"max_mins_{emp.id}",
                emp.id,
                "max_total_minutes",
                f"Employee {emp_label}: maximum total hours ({emp.max_total_minutes / 60:.1f}h)",
            )
            add_gated(model.Add(total_min_expr <= emp.max_total_minutes), lit_max_m)

        # 2d. Max daily minutes (especially relevant when split shifts are enabled)
        if emp.max_daily_minutes is not None and (rules.allow_split_shifts or diagnostic_mode):
            lit_daily = make_assumption(
                f"max_daily_{emp.id}",
                emp.id,
                "max_daily_minutes",
                f"Employee {emp_label}: max daily hours ({emp.max_daily_minutes / 60:.1f}h)",
            )
            for d in range(H):
                d_terms = [
                    shifts_by_id[s_id].paid_minutes * worked_shift[(e_idx, d, s_id)]
                    for s_id in shift_ids
                    if (e_idx, d, s_id) in worked_shift
                ]
                if d_terms:
                    add_gated(model.Add(sum(d_terms) <= emp.max_daily_minutes), lit_daily)

        # 2e. Max days per 7-day week
        if emp.max_days_per_week is not None:
            lit_wkd = make_assumption(
                f"max_days_wk_{emp.id}",
                emp.id,
                "max_days_per_week",
                f"Employee {emp_label}: max {emp.max_days_per_week} working days/week",
            )
            for w_start in range(0, H, 7):
                w_end = min(w_start + 7, H)
                add_gated(
                    model.Add(sum(worked_day[(e_idx, d)] for d in range(w_start, w_end)) <= emp.max_days_per_week),
                    lit_wkd,
                )

        # 2f. Max consecutive shifts (with prior-week carry-over tail)
        if emp.max_consecutive_shifts is not None:
            k_max = emp.max_consecutive_shifts
            lit_max_c = make_assumption(
                f"max_consec_{emp.id}",
                emp.id,
                "max_consecutive_shifts",
                f"Employee {emp_label}: max {k_max} consecutive working days",
            )
            c0 = emp.carryover.consecutive_days_worked
            if c0 > 0:
                rem = k_max - c0
                if rem <= 0:
                    add_gated(model.Add(worked_day[(e_idx, 0)] == 0), lit_max_c)
                elif rem < H:
                    add_gated(
                        model.Add(sum(worked_day[(e_idx, d)] for d in range(0, rem + 1)) <= rem),
                        lit_max_c,
                    )
            for d in range(0, H - k_max):
                add_gated(
                    model.AddBoolOr([worked_day[(e_idx, d + j)].Not() for j in range(k_max + 1)]),
                    lit_max_c,
                )

        # 2g. Min consecutive shifts (exact non-cyclic pure SAT clause formulation)
        if emp.min_consecutive_shifts is not None and emp.min_consecutive_shifts > 1:
            m_on = emp.min_consecutive_shifts
            lit_min_c = make_assumption(
                f"min_consec_{emp.id}",
                emp.id,
                "min_consecutive_shifts",
                f"Employee {emp_label}: min {m_on} consecutive working days",
            )
            c0 = emp.carryover.consecutive_days_worked
            if 0 < c0 < m_on:
                for L in range(0, m_on - c0):
                    if L < H:
                        add_gated(
                            model.AddBoolOr(
                                [worked_day[(e_idx, j)].Not() for j in range(L)] + [worked_day[(e_idx, L)]]
                            ),
                            lit_min_c,
                        )
            for L in range(1, m_on):
                for d in range(1, H - L):
                    # Forbid off(d-1), on(d..d+L-1), off(d+L) via native SAT clause
                    add_gated(
                        model.AddBoolOr(
                            [worked_day[(e_idx, d - 1)]]
                            + [worked_day[(e_idx, d + j)].Not() for j in range(L)]
                            + [worked_day[(e_idx, d + L)]]
                        ),
                        lit_min_c,
                    )

        # 2h. Min consecutive days off (exact non-cyclic pure SAT clause formulation)
        if emp.min_consecutive_days_off is not None and emp.min_consecutive_days_off > 1:
            m_off = emp.min_consecutive_days_off
            lit_min_off = make_assumption(
                f"min_off_{emp.id}",
                emp.id,
                "min_consecutive_days_off",
                f"Employee {emp_label}: min {m_off} consecutive days off",
            )
            for L in range(1, m_off):
                for d in range(1, H - L):
                    # Forbid on(d-1), off(d..d+L-1), on(d+L) via native SAT clause
                    add_gated(
                        model.AddBoolOr(
                            [worked_day[(e_idx, d - 1)].Not()]
                            + [worked_day[(e_idx, d + j)] for j in range(L)]
                            + [worked_day[(e_idx, d + L)].Not()]
                        ),
                        lit_min_off,
                    )

        # 2i. Max weekends worked
        if emp.max_weekends is not None and weekends:
            lit_wknd = make_assumption(
                f"max_wknd_{emp.id}",
                emp.id,
                "max_weekends",
                f"Employee {emp_label}: max {emp.max_weekends} weekend(s) worked",
            )
            wk_vars: List[cp_model.IntVar] = []
            for w_idx, w_days in enumerate(weekends):
                wk = model.NewBoolVar(f"wk_{e_idx}_{w_idx}")
                num_vars += 1
                model.AddMaxEquality(wk, [worked_day[(e_idx, wd_day)] for wd_day in w_days])
                wk_vars.append(wk)
            add_gated(model.Add(sum(wk_vars) <= emp.max_weekends), lit_wknd)

        # 2j. Weekly overtime variables (for labor cost objective)
        ot_vars_by_emp[e_idx] = []
        if (
            not diagnostic_mode
            and rules.weight_labor_cost > 0.0
            and emp.hourly_wage > 0.0
            and emp.overtime_threshold_minutes is not None
            and emp.overtime_multiplier > 1.0
        ):
            for w_idx, w_start in enumerate(range(0, H, 7)):
                w_end = min(w_start + 7, H)
                wk_terms = [
                    shifts_by_id[s_id].paid_minutes * worked_shift[(e_idx, d, s_id)]
                    for d in range(w_start, w_end)
                    for s_id in shift_ids
                    if (e_idx, d, s_id) in worked_shift
                ]
                max_possible = sum(
                    shifts_by_id[s_id].paid_minutes
                    for d in range(w_start, w_end)
                    for s_id in shift_ids
                    if (e_idx, d, s_id) in worked_shift
                )
                ot_v = model.NewIntVar(0, max(0, max_possible), f"ot_{e_idx}_{w_idx}")
                num_vars += 1
                if wk_terms:
                    model.Add(ot_v >= sum(wk_terms) - emp.overtime_threshold_minutes)
                else:
                    model.Add(ot_v == 0)
                ot_vars_by_emp[e_idx].append(ot_v)

    # ── 3. Soft Objective Terms (skipped in diagnostic_mode) ───────────────────
    obj_terms = []
    obj_const = 0

    if not diagnostic_mode:
        # 3a. Shift-level cover (Curtois & Qu / fixed-shift rosters)
        for idx_c, cov in enumerate(problem.shift_cover):
            assigned_vars = [
                x[(e_idx, cov.day, cov.shift_id, cov.role_id)]
                for e_idx in range(len(employees))
                if (e_idx, cov.day, cov.shift_id, cov.role_id) in x
            ]
            under = model.NewIntVar(0, cov.required, f"under_sc_{idx_c}")
            over = model.NewIntVar(0, len(employees), f"over_sc_{idx_c}")
            num_vars += 2
            model.Add((sum(assigned_vars) if assigned_vars else 0) + under - over == cov.required)
            if cov.weight_under > 0:
                obj_terms.append(int(cov.weight_under * obj_scale) * under)
            if cov.weight_over > 0:
                obj_terms.append(int(cov.weight_over * obj_scale) * over)

        # 3b. Hourly / interval role demand buckets (Restaurant chains)
        for idx_b, bucket in enumerate(problem.demand_buckets):
            covering_shifts = [
                s.id
                for s in problem.shifts
                if bucket.role_id in s.eligible_roles
                and _shift_covers_bucket(s, bucket.start_minute, bucket.end_minute)
            ]
            assigned_vars = [
                x[(e_idx, bucket.day, s_id, bucket.role_id)]
                for e_idx in range(len(employees))
                for s_id in covering_shifts
                if (e_idx, bucket.day, s_id, bucket.role_id) in x
            ]
            under = model.NewIntVar(0, bucket.required, f"under_db_{idx_b}")
            over = model.NewIntVar(0, len(employees), f"over_db_{idx_b}")
            num_vars += 2
            model.Add((sum(assigned_vars) if assigned_vars else 0) + under - over == bucket.required)
            if bucket.weight_under > 0:
                obj_terms.append(int(bucket.weight_under * obj_scale) * under)
            if bucket.weight_over > 0:
                obj_terms.append(int(bucket.weight_over * obj_scale) * over)

        # 3c. Employee shift-on / shift-off preferences
        if rules.weight_preferences > 0.0:
            for e_idx, emp in enumerate(employees):
                for req in emp.shift_on_requests:
                    if req.weight <= 0 or req.day >= H:
                        continue
                    w_int = int(round(req.weight * rules.weight_preferences * obj_scale))
                    if (e_idx, req.day, req.shift_id) in worked_shift:
                        obj_const += w_int
                        obj_terms.append(-w_int * worked_shift[(e_idx, req.day, req.shift_id)])
                    else:
                        obj_const += w_int
                for req in emp.shift_off_requests:
                    if req.weight <= 0 or req.day >= H:
                        continue
                    w_int = int(round(req.weight * rules.weight_preferences * obj_scale))
                    if (e_idx, req.day, req.shift_id) in worked_shift:
                        obj_terms.append(w_int * worked_shift[(e_idx, req.day, req.shift_id)])

        # 3d. Labor cost + weekly overtime
        if rules.weight_labor_cost > 0.0:
            for e_idx, emp in enumerate(employees):
                if emp.hourly_wage <= 0.0:
                    continue
                for d in range(H):
                    for s_id in shift_ids:
                        if (e_idx, d, s_id) not in worked_shift:
                            continue
                        dollars = (shifts_by_id[s_id].paid_minutes / 60.0) * emp.hourly_wage
                        cost_int = int(round(dollars * rules.weight_labor_cost * obj_scale))
                        if cost_int != 0:
                            obj_terms.append(cost_int * worked_shift[(e_idx, d, s_id)])
                # Extra overtime premium per minute
                if emp.overtime_multiplier > 1.0 and ot_vars_by_emp.get(e_idx):
                    extra_per_min = (emp.hourly_wage * (emp.overtime_multiplier - 1.0)) / 60.0
                    # Scale per-minute OT carefully: round(extra_per_min * weight * obj_scale)
                    # Note: if extra_per_min * scale < 1, multiply by 60 inside linear expr?
                    # With obj_scale=100, $10/hr * 0.5 / 60 = $0.0833/min -> 8.33 cents/min -> 8.
                    ot_coef = int(round(extra_per_min * rules.weight_labor_cost * obj_scale))
                    if ot_coef > 0:
                        for ot_v in ot_vars_by_emp[e_idx]:
                            obj_terms.append(ot_coef * ot_v)

        # 3e. Fairness: minimize (max - min) undesirable shifts per role
        if rules.weight_fairness > 0:
            undesirable_ids = {s.id for s in problem.shifts if s.is_undesirable}
            for role in problem.roles:
                eligible_emps = [e_idx for e_idx, emp in enumerate(employees) if role.id in emp.roles]
                if len(eligible_emps) < 2:
                    continue
                u_max = model.NewIntVar(0, H, f"fair_max_{role.id}")
                u_min = model.NewIntVar(0, H, f"fair_min_{role.id}")
                num_vars += 2
                has_any_undesirable = False
                for e_idx in eligible_emps:
                    u_terms = []
                    for d in range(H):
                        is_wknd = ((start_wd + d) % 7) in (5, 6)
                        for s_id in shift_ids:
                            if (e_idx, d, s_id, role.id) in x and (s_id in undesirable_ids or is_wknd):
                                u_terms.append(x[(e_idx, d, s_id, role.id)])
                    if u_terms:
                        has_any_undesirable = True
                        u_sum = sum(u_terms)
                        model.Add(u_sum <= u_max)
                        model.Add(u_sum >= u_min)
                    else:
                        model.Add(u_min == 0)
                if has_any_undesirable:
                    obj_terms.append(int(rules.weight_fairness * obj_scale) * (u_max - u_min))

        if obj_terms or obj_const != 0:
            model.Minimize(obj_const + (sum(obj_terms) if obj_terms else 0))
    else:
        # Diagnostic mode: enforce all assumption literals
        model.AddAssumptions([a[4] for a in assumptions])

    num_constraints = len(model.Proto().constraints)

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = (
        min(10.0, problem.solver.max_time_seconds) if diagnostic_mode else problem.solver.max_time_seconds
    )
    solver.parameters.num_search_workers = problem.solver.num_workers
    solver.parameters.random_seed = problem.solver.random_seed

    status = solver.Solve(model)
    return (
        solver,
        status,
        x,
        worked_shift,
        worked_day,
        ot_vars_by_emp,
        assumptions,
        obj_scale,
        obj_const,
        num_vars,
        num_constraints,
    )


def solve_roster_cpsat(problem: RosterProblemInput) -> RosterSolveResult:
    """
    Solve a RosterProblemInput natively with Google OR-Tools CP-SAT.
    Returns structured assignments, KPIs, coverage breakdown, optimality gap,
    and (if INFEASIBLE) human-readable conflicting rules via Sufficient Assumptions.
    """
    t0 = time.perf_counter()
    (
        solver,
        status,
        x,
        worked_shift,
        worked_day,
        ot_vars_by_emp,
        _,
        obj_scale,
        _,
        num_vars,
        num_constraints,
    ) = _build_and_solve(problem, diagnostic_mode=False)

    solve_time_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    status_name = solver.StatusName(status)

    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        conflicts: List[InfeasibilityConflict] = []
        notes: List[str] = []
        if status == cp_model.INFEASIBLE and problem.solver.run_infeasibility_diagnosis:
            diag_solver, diag_status, _, _, _, _, assumptions, _, _, _, _ = _build_and_solve(
                problem, diagnostic_mode=True
            )
            if diag_status == cp_model.INFEASIBLE:
                core_indices = set(diag_solver.SufficientAssumptionsForInfeasibility())
                for rule_id, emp_id, rule_type, msg, lit in assumptions:
                    if lit.Index() in core_indices:
                        conflicts.append(
                            InfeasibilityConflict(
                                rule_id=rule_id,
                                employee_id=emp_id,
                                rule_type=rule_type,
                                message=msg,
                            )
                        )
                if not conflicts:
                    notes.append("Infeasibility caused by structural incompatibility (e.g., no certified staff for required shift).")
        return RosterSolveResult(
            status=status_name if status_name in ("OPTIMAL", "FEASIBLE", "INFEASIBLE", "MODEL_INVALID") else "UNKNOWN",
            feasible=False,
            solve_time_ms=solve_time_ms,
            num_variables=num_vars,
            num_constraints=num_constraints,
            infeasibility_conflicts=conflicts,
            notes=notes,
        )

    # ── Extract Solution & Telemetry ───────────────────────────────────────────
    shifts_by_id = {s.id: s for s in problem.shifts}
    H = problem.store.horizon_days
    start_wd = problem.store.start_weekday
    weekends = _get_weekends(H, start_wd)
    undesirable_ids = {s.id for s in problem.shifts if s.is_undesirable}

    raw_obj = float(solver.ObjectiveValue()) / float(obj_scale)
    raw_bound = float(solver.BestObjectiveBound()) / float(obj_scale)
    if status == cp_model.OPTIMAL:
        gap_pct = 0.0
    elif abs(raw_obj) > 1e-9:
        gap_pct = round(abs(raw_obj - raw_bound) / abs(raw_obj) * 100.0, 4)
    else:
        gap_pct = 0.0 if abs(raw_obj - raw_bound) < 1e-6 else None

    assignments: List[RosterAssignment] = []
    for (e_idx, d, s_id, r_id), var in x.items():
        if solver.Value(var) == 1:
            emp = problem.employees[e_idx]
            s = shifts_by_id[s_id]
            assignments.append(
                RosterAssignment(
                    employee_id=emp.id,
                    employee_name=emp.name or emp.id,
                    day=d,
                    shift_id=s_id,
                    role_id=r_id,
                    start_minute=s.start_minute,
                    end_minute=s.end_minute,
                    paid_minutes=s.paid_minutes,
                )
            )
    assignments.sort(key=lambda a: (a.day, a.start_minute, a.employee_id, a.role_id))

    # Per-employee summary
    employee_summaries: List[EmployeeSummary] = []
    total_paid_mins_all = 0
    total_ot_mins_all = 0
    total_labor_cost_all = 0.0

    for e_idx, emp in enumerate(problem.employees):
        emp_assigns = [a for a in assignments if a.employee_id == emp.id]
        paid_mins = sum(a.paid_minutes for a in emp_assigns)
        # Compute exact weekly overtime from schedule
        ot_mins = 0
        if emp.overtime_threshold_minutes is not None:
            for w_start in range(0, H, 7):
                w_end = min(w_start + 7, H)
                wk_mins = sum(a.paid_minutes for a in emp_assigns if w_start <= a.day < w_end)
                if wk_mins > emp.overtime_threshold_minutes:
                    ot_mins += wk_mins - emp.overtime_threshold_minutes
        reg_mins = paid_mins - ot_mins
        reg_cost = round((reg_mins / 60.0) * emp.hourly_wage, 2)
        ot_cost = round((ot_mins / 60.0) * emp.hourly_wage * emp.overtime_multiplier, 2)
        tot_cost = round(reg_cost + ot_cost, 2)

        undesirable_cnt = sum(
            1
            for a in emp_assigns
            if a.shift_id in undesirable_ids or ((start_wd + a.day) % 7) in (5, 6)
        )
        worked_days_set = {a.day for a in emp_assigns}
        wknd_cnt = sum(1 for w_days in weekends if any(wd in worked_days_set for wd in w_days))

        total_paid_mins_all += paid_mins
        total_ot_mins_all += ot_mins
        total_labor_cost_all += tot_cost

        employee_summaries.append(
            EmployeeSummary(
                employee_id=emp.id,
                employee_name=emp.name or emp.id,
                shifts_worked=len(emp_assigns),
                total_paid_minutes=paid_mins,
                overtime_minutes=ot_mins,
                regular_cost=reg_cost,
                overtime_cost=ot_cost,
                total_cost=tot_cost,
                undesirable_shifts=undesirable_cnt,
                weekends_worked=wknd_cnt,
            )
        )

    # Coverage results
    coverage_results: List[CoverageResult] = []
    total_req = 0
    total_under = 0
    total_over = 0

    for cov in problem.shift_cover:
        assigned = sum(
            1 for a in assignments if a.day == cov.day and a.shift_id == cov.shift_id and a.role_id == cov.role_id
        )
        under = max(0, cov.required - assigned)
        over = max(0, assigned - cov.required)
        total_req += cov.required
        total_under += under
        total_over += over
        coverage_results.append(
            CoverageResult(
                kind="shift",
                day=cov.day,
                role_id=cov.role_id,
                shift_id=cov.shift_id,
                required=cov.required,
                assigned=assigned,
                under=under,
                over=over,
            )
        )

    for b in problem.demand_buckets:
        assigned = sum(
            1
            for a in assignments
            if a.day == b.day
            and a.role_id == b.role_id
            and _shift_covers_bucket(shifts_by_id[a.shift_id], b.start_minute, b.end_minute)
        )
        under = max(0, b.required - assigned)
        over = max(0, assigned - b.required)
        total_req += b.required
        total_under += under
        total_over += over
        coverage_results.append(
            CoverageResult(
                kind="bucket",
                day=b.day,
                role_id=b.role_id,
                start_minute=b.start_minute,
                end_minute=b.end_minute,
                required=b.required,
                assigned=assigned,
                under=under,
                over=over,
            )
        )

    # Preference violations
    assigned_set = {(a.employee_id, a.day, a.shift_id) for a in assignments}
    shift_on_missed = 0
    shift_off_violated = 0
    pref_penalty = 0.0
    for emp in problem.employees:
        for req in emp.shift_on_requests:
            if (emp.id, req.day, req.shift_id) not in assigned_set:
                shift_on_missed += 1
                pref_penalty += req.weight * problem.rules.weight_preferences
        for req in emp.shift_off_requests:
            if (emp.id, req.day, req.shift_id) in assigned_set:
                shift_off_violated += 1
                pref_penalty += req.weight * problem.rules.weight_preferences

    # Fairness spread per role
    fairness_spread: Dict[str, int] = {}
    for role in problem.roles:
        counts = [
            sum(
                1
                for a in assignments
                if a.employee_id == emp.id
                and a.role_id == role.id
                and (a.shift_id in undesirable_ids or ((start_wd + a.day) % 7) in (5, 6))
            )
            for emp in problem.employees
            if role.id in emp.roles
        ]
        if len(counts) >= 2:
            fairness_spread[role.id] = max(counts) - min(counts)

    coverage_pct = round((max(0, total_req - total_under) / total_req) * 100.0, 2) if total_req > 0 else 100.0

    kpis = RosterKPIs(
        total_shifts_assigned=len(assignments),
        total_paid_hours=round(total_paid_mins_all / 60.0, 2),
        total_overtime_hours=round(total_ot_mins_all / 60.0, 2),
        total_labor_cost=round(total_labor_cost_all, 2),
        total_under_coverage=total_under,
        total_over_coverage=total_over,
        coverage_pct=coverage_pct,
        shift_on_missed=shift_on_missed,
        shift_off_violated=shift_off_violated,
        preference_penalty=round(pref_penalty, 2),
        fairness_spread_by_role=fairness_spread,
    )

    return RosterSolveResult(
        status="OPTIMAL" if status == cp_model.OPTIMAL else "FEASIBLE",
        feasible=True,
        objective_value=round(raw_obj, 4),
        best_bound=round(raw_bound, 4),
        optimality_gap_pct=gap_pct,
        solve_time_ms=solve_time_ms,
        num_variables=num_vars,
        num_constraints=num_constraints,
        assignments=assignments,
        employee_summaries=employee_summaries,
        coverage_results=coverage_results,
        kpis=kpis,
    )
