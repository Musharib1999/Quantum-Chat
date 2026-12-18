# -*- coding: utf-8 -*-
"""
Native Google OR-Tools CP-SAT PQC Migration Roadmap Optimizer + Zero-Trust Verifier.

Schedules PQC migration projects across planning quarters to maximize total
HNDL risk reduction subject to:
  - Per-quarter budget caps
  - Per-quarter downtime window caps
  - Per-quarter engineering team capacity caps
  - Project precedence dependencies (prerequisite must finish before dependent starts)
  - Hard regulatory deadlines (project must finish on or before deadline_quarter)
"""
from __future__ import annotations

import time
from typing import Dict, List, Tuple

from ortools.sat.python import cp_model

from .schema import (
    RoadmapOptimizerRequest,
    RoadmapOptimizerResult,
    ScheduledMigrationProject,
)


def verify_roadmap_independently(
    req: RoadmapOptimizerRequest,
    res: RoadmapOptimizerResult,
) -> List[str]:
    """Zero-trust post-solve verifier checking every budget, capacity, downtime, dependency & deadline rule."""
    violations: List[str] = []
    if not res.feasible:
        return ["Result marked infeasible."]

    Q = req.horizon_quarters
    budgets = (
        req.budget_per_quarter_usd
        if len(req.budget_per_quarter_usd) == Q
        else [req.budget_per_quarter_usd[0]] * Q
    )
    proj_map = {p.id: p for p in req.projects}
    sched_map = {s.project_id: s for s in res.scheduled_projects}

    spend_q = {q: 0.0 for q in range(1, Q + 1)}
    cap_q = {q: 0 for q in range(1, Q + 1)}
    down_q = {q: 0.0 for q in range(1, Q + 1)}

    for s in res.scheduled_projects:
        p = proj_map.get(s.project_id)
        if not p:
            violations.append(f"Unknown scheduled project '{s.project_id}'")
            continue
        if s.start_quarter < 1 or s.end_quarter > Q:
            violations.append(f"Project '{p.id}' outside horizon 1..{Q}: {s.start_quarter}..{s.end_quarter}")
        if s.end_quarter - s.start_quarter + 1 != p.duration_quarters:
            violations.append(f"Project '{p.id}' duration mismatch")
        if p.deadline_quarter is not None and s.end_quarter > p.deadline_quarter:
            violations.append(f"Project '{p.id}' missed deadline Q{p.deadline_quarter} (ended Q{s.end_quarter})")
        for dep_id in p.depends_on:
            if dep_id not in sched_map:
                violations.append(f"Project '{p.id}' scheduled without prerequisite '{dep_id}'")
            elif sched_map[dep_id].end_quarter >= s.start_quarter:
                violations.append(
                    f"Project '{p.id}' starts Q{s.start_quarter} before prerequisite '{dep_id}' ends Q{sched_map[dep_id].end_quarter}"
                )
        for q in range(s.start_quarter, s.end_quarter + 1):
            spend_q[q] += p.cost_usd / p.duration_quarters
            cap_q[q] += p.team_capacity_units
            down_q[q] += p.downtime_hours / p.duration_quarters

    for q in range(1, Q + 1):
        if spend_q[q] > budgets[q - 1] + 1e-2:
            violations.append(f"Q{q} spend ${spend_q[q]:.2f} exceeds budget ${budgets[q - 1]:.2f}")
        if cap_q[q] > req.max_team_capacity_per_quarter:
            violations.append(f"Q{q} capacity {cap_q[q]} exceeds max {req.max_team_capacity_per_quarter}")
        if down_q[q] > req.max_downtime_per_quarter_hours + 1e-2:
            violations.append(f"Q{q} downtime {down_q[q]:.2f}h exceeds max {req.max_downtime_per_quarter_hours}h")

    return violations


def optimize_pqc_roadmap(req: RoadmapOptimizerRequest) -> RoadmapOptimizerResult:
    """Solve the PQC migration roadmap scheduling problem natively with CP-SAT."""
    t0 = time.perf_counter()
    Q = req.horizon_quarters
    if not req.budget_per_quarter_usd:
        budgets = [0.0] * Q
    elif len(req.budget_per_quarter_usd) == 1:
        budgets = [req.budget_per_quarter_usd[0]] * Q
    else:
        budgets = list(req.budget_per_quarter_usd[:Q]) + [req.budget_per_quarter_usd[-1]] * max(0, Q - len(req.budget_per_quarter_usd))

    model = cp_model.CpModel()
    projects = req.projects
    proj_idx_by_id = {p.id: idx for idx, p in enumerate(projects)}

    # start[(p_idx, q)] == 1 iff project p starts in quarter q (1..Q)
    start: Dict[Tuple[int, int], cp_model.IntVar] = {}
    selected: Dict[int, cp_model.IntVar] = {}

    for p_idx, p in enumerate(projects):
        max_start = Q - p.duration_quarters + 1
        if p.deadline_quarter is not None:
            max_start = min(max_start, p.deadline_quarter - p.duration_quarters + 1)

        s_vars = []
        for q in range(1, max_start + 1):
            v = model.NewBoolVar(f"start_{p_idx}_q{q}")
            start[(p_idx, q)] = v
            s_vars.append(v)

        sel = model.NewBoolVar(f"sel_{p_idx}")
        selected[p_idx] = sel
        if s_vars:
            model.Add(sum(s_vars) == sel)
        else:
            model.Add(sel == 0)

    # 1. Precedence dependencies: dep must finish strictly before p starts
    for p_idx, p in enumerate(projects):
        for dep_id in p.depends_on:
            if dep_id not in proj_idx_by_id:
                continue
            d_idx = proj_idx_by_id[dep_id]
            dep = projects[d_idx]
            model.Add(selected[p_idx] <= selected[d_idx])
            # For every valid start q of p, dep must start in some q_d <= q - dep.duration_quarters
            for q in range(1, Q + 1):
                if (p_idx, q) not in start:
                    continue
                valid_dep_starts = [
                    start[(d_idx, q_d)]
                    for q_d in range(1, q - dep.duration_quarters + 1)
                    if (d_idx, q_d) in start
                ]
                if valid_dep_starts:
                    model.Add(start[(p_idx, q)] <= sum(valid_dep_starts))
                else:
                    model.Add(start[(p_idx, q)] == 0)

    # 2. Quarterly budget, team capacity, and downtime constraints
    COST_SCALE = 100  # cents
    DOWN_SCALE = 10   # tenths of an hour

    for q in range(1, Q + 1):
        budget_terms = []
        cap_terms = []
        down_terms = []
        for p_idx, p in enumerate(projects):
            # Active in quarter q if started in [q - dur + 1 .. q]
            active_vars = [
                start[(p_idx, q_s)]
                for q_s in range(max(1, q - p.duration_quarters + 1), q + 1)
                if (p_idx, q_s) in start
            ]
            if not active_vars:
                continue
            active_sum = sum(active_vars)
            q_cost_cents = int(round((p.cost_usd / p.duration_quarters) * COST_SCALE))
            q_down_tenths = int(round((p.downtime_hours / p.duration_quarters) * DOWN_SCALE))
            budget_terms.append(q_cost_cents * active_sum)
            cap_terms.append(p.team_capacity_units * active_sum)
            down_terms.append(q_down_tenths * active_sum)

        if budget_terms:
            model.Add(sum(budget_terms) <= int(round(budgets[q - 1] * COST_SCALE)))
        if cap_terms:
            model.Add(sum(cap_terms) <= req.max_team_capacity_per_quarter)
        if down_terms:
            model.Add(sum(down_terms) <= int(round(req.max_downtime_per_quarter_hours * DOWN_SCALE)))

    # 3. Objective: maximize risk reduction (primary) + small bonus for earlier completion (secondary)
    obj_terms = []
    for p_idx, p in enumerate(projects):
        risk_int = int(round(p.risk_reduction * 1000))
        for q in range(1, Q + 1):
            if (p_idx, q) not in start:
                continue
            # Slight preference for earlier start to reduce HNDL exposure window
            early_bonus = (Q - q + 1)
            obj_terms.append((risk_int * 100 + early_bonus) * start[(p_idx, q)])

    if obj_terms:
        model.Maximize(sum(obj_terms))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = req.max_time_seconds
    solver.parameters.num_search_workers = 8
    solver.parameters.random_seed = 42
    status = solver.Solve(model)
    solve_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        status_name = solver.StatusName(status)
        return RoadmapOptimizerResult(
            status=status_name if status_name in ("OPTIMAL", "FEASIBLE", "INFEASIBLE") else "UNKNOWN",
            feasible=False,
            solve_time_ms=solve_ms,
            total_risk_reduced=0.0,
            total_risk_available=round(sum(p.risk_reduction for p in projects), 2),
            risk_reduction_pct=0.0,
            total_cost_usd=0.0,
            deferred_project_ids=[p.id for p in projects],
        )

    scheduled: List[ScheduledMigrationProject] = []
    deferred: List[str] = []
    spend_q: Dict[int, float] = {q: 0.0 for q in range(1, Q + 1)}
    cap_q: Dict[int, int] = {q: 0 for q in range(1, Q + 1)}

    for p_idx, p in enumerate(projects):
        started_q = None
        for q in range(1, Q + 1):
            if (p_idx, q) in start and solver.Value(start[(p_idx, q)]) == 1:
                started_q = q
                break
        if started_q is None:
            deferred.append(p.id)
        else:
            end_q = started_q + p.duration_quarters - 1
            scheduled.append(
                ScheduledMigrationProject(
                    project_id=p.id,
                    asset_id=p.asset_id,
                    title=p.title,
                    start_quarter=started_q,
                    end_quarter=end_q,
                    cost_usd=p.cost_usd,
                    risk_reduction=p.risk_reduction,
                    met_deadline=(p.deadline_quarter is None or end_q <= p.deadline_quarter),
                )
            )
            for q in range(started_q, end_q + 1):
                spend_q[q] = round(spend_q[q] + p.cost_usd / p.duration_quarters, 2)
                cap_q[q] += p.team_capacity_units

    scheduled.sort(key=lambda s: (s.start_quarter, -s.risk_reduction, s.project_id))
    total_avail = round(sum(p.risk_reduction for p in projects), 2)
    total_red = round(sum(s.risk_reduction for s in scheduled), 2)
    total_cost = round(sum(s.cost_usd for s in scheduled), 2)
    pct = round((total_red / total_avail) * 100.0, 2) if total_avail > 0 else 100.0

    res = RoadmapOptimizerResult(
        status="OPTIMAL" if status == cp_model.OPTIMAL else "FEASIBLE",
        feasible=True,
        solve_time_ms=solve_ms,
        total_risk_reduced=total_red,
        total_risk_available=total_avail,
        risk_reduction_pct=pct,
        total_cost_usd=total_cost,
        scheduled_projects=scheduled,
        deferred_project_ids=deferred,
        quarterly_spend_usd=spend_q,
        quarterly_capacity_used=cap_q,
    )
    res.verifier_violations = verify_roadmap_independently(req, res)
    return res
