# -*- coding: utf-8 -*-
"""
Realistic synthetic restaurant-chain store roster generator for P0 benchmarking
and testing (15, 30, 50, and 80 staff × 7 days × 4-6 roles, hourly lunch/dinner
rush demand curves, cross-midnight closing shifts, wages + weekly OT, carry-over,
and closing/weekend fairness).
"""
from __future__ import annotations

import random
from typing import List

from engine.compiler.roster_schema import (
    DemandBucket,
    EmployeeSpec,
    PriorWeekCarryover,
    RoleSpec,
    RosterProblemInput,
    RuleConfig,
    ShiftPreference,
    ShiftTemplate,
    SolverConfig,
    StoreConfig,
)


def build_restaurant_store_fixture(
    num_employees: int = 30,
    seed: int = 42,
    max_time_seconds: float = 15.0,
    weight_fairness: int = 15,
) -> RosterProblemInput:
    """
    Build a realistic medium-to-large restaurant store 7-day weekly roster.
    Roles: cook, server, host, manager (plus bartender/dish for >= 45 staff).
    Shifts:
      - OPEN:   08:00-16:00 (480m, 30m unpaid break -> 450m paid)
      - MID:    11:00-19:00 (480m, 30m unpaid break -> 450m paid)
      - DINNER: 15:00-23:00 (480m, 30m unpaid break -> 450m paid)
      - CLOSE:  17:00-01:00 (480m, 30m unpaid break -> 450m paid, cross-midnight, undesirable)
    """
    rng = random.Random(seed)
    include_extra_roles = num_employees >= 45

    roles = [
        RoleSpec(id="cook", name="Line Cook"),
        RoleSpec(id="server", name="Server"),
        RoleSpec(id="host", name="Host"),
        RoleSpec(id="manager", name="Shift Manager"),
    ]
    if include_extra_roles:
        roles.extend([
            RoleSpec(id="bartender", name="Bartender"),
            RoleSpec(id="dish", name="Dishwasher"),
        ])

    role_ids = [r.id for r in roles]

    shifts = [
        ShiftTemplate(
            id="OPEN",
            name="Opening (08:00-16:00)",
            start_minute=8 * 60,
            end_minute=16 * 60,
            unpaid_break_minutes=30,
            eligible_roles=role_ids,
            is_undesirable=False,
        ),
        ShiftTemplate(
            id="MID",
            name="Mid Peak (11:00-19:00)",
            start_minute=11 * 60,
            end_minute=19 * 60,
            unpaid_break_minutes=30,
            eligible_roles=role_ids,
            is_undesirable=False,
        ),
        ShiftTemplate(
            id="DINNER",
            name="Dinner (15:00-23:00)",
            start_minute=15 * 60,
            end_minute=23 * 60,
            unpaid_break_minutes=30,
            eligible_roles=role_ids,
            is_undesirable=False,
        ),
        ShiftTemplate(
            id="CLOSE",
            name="Closing (17:00-01:00)",
            start_minute=17 * 60,
            end_minute=25 * 60,  # Cross-midnight! Ends 01:00 next day
            unpaid_break_minutes=30,
            eligible_roles=role_ids,
            is_undesirable=True,
        ),
    ]

    # Distribute staff realistically across roles with cross-training (~25% dual-role)
    if include_extra_roles:
        role_weights = ["server"] * 34 + ["cook"] * 26 + ["host"] * 12 + ["bartender"] * 10 + ["dish"] * 10 + ["manager"] * 8
    else:
        role_weights = ["server"] * 42 + ["cook"] * 30 + ["host"] * 16 + ["manager"] * 12

    wage_by_role = {
        "cook": 19.5,
        "server": 15.0,
        "host": 14.5,
        "manager": 28.0,
        "bartender": 18.0,
        "dish": 14.0,
    }

    employees: List[EmployeeSpec] = []
    # Guarantee minimum managers/cooks/servers/hosts
    mandatory_roles = ["manager", "manager", "manager", "cook", "cook", "cook", "server", "server", "server", "host", "host"]
    if include_extra_roles:
        mandatory_roles += ["bartender", "bartender", "dish", "dish"]

    for i in range(num_employees):
        primary = mandatory_roles[i] if i < len(mandatory_roles) else rng.choice(role_weights)
        emp_roles = [primary]
        # Cross-trained staff (~25%)
        if primary == "server" and rng.random() < 0.30:
            emp_roles.append("host")
        elif primary == "host" and rng.random() < 0.25:
            emp_roles.append("server")
        elif primary == "cook" and include_extra_roles and rng.random() < 0.25:
            emp_roles.append("dish")
        elif primary == "manager":
            emp_roles.append("host")

        is_full_time = rng.random() < 0.65 or primary == "manager"
        min_mins = 1800 if is_full_time else 900  # 30h FT, 15h PT
        max_mins = 2700 if is_full_time else 1800  # 45h FT (5h OT allowed), 30h PT

        # 0-2 PTO days off
        pto_days = rng.sample(range(7), k=rng.choice([0, 0, 1, 1, 2]))

        # Realistic prior-week carry-over for ~30% of staff
        carryover = PriorWeekCarryover()
        if rng.random() < 0.30:
            worked_close_sun = rng.random() < 0.35
            carryover = PriorWeekCarryover(
                last_shift_end_minute=60 if worked_close_sun else -120,  # 01:00 Mon vs 22:00 Sun
                consecutive_days_worked=rng.choice([1, 2, 3, 4]),
            )

        # Soft shift-off preferences (1-2 per employee)
        off_reqs = [
            ShiftPreference(day=rng.randrange(7), shift_id=rng.choice(["OPEN", "CLOSE"]), weight=8)
            for _ in range(rng.choice([0, 1, 2]))
        ]

        employees.append(
            EmployeeSpec(
                id=f"EMP_{i + 1:03d}",
                name=f"{primary.title()} #{i + 1}",
                roles=emp_roles,
                hourly_wage=round(wage_by_role[primary] + rng.uniform(-1.0, 2.5), 2),
                overtime_threshold_minutes=2400,  # 40h/week
                overtime_multiplier=1.5,
                min_total_minutes=min_mins,
                max_total_minutes=max_mins,
                max_daily_minutes=600,  # 10h/day
                max_days_per_week=6 if is_full_time else 4,
                max_consecutive_shifts=5,
                carryover=carryover,
                days_off=sorted(pto_days),
                shift_off_requests=off_reqs,
            )
        )

    # Scale hourly demand buckets proportionally to store size (Fri/Sat dinner rush 1.4x)
    scale = num_employees / 30.0
    demand_buckets: List[DemandBucket] = []

    # Key 2-hour demand blocks across 08:00-24:00 (8 blocks/day × 7 days × roles)
    # Using 2-hour buckets keeps demand realistic while exercising overlapping shifts
    blocks = [
        (8 * 60, 10 * 60, 0.45),   # Breakfast/Prep
        (10 * 60, 12 * 60, 0.70),  # Early Lunch
        (12 * 60, 14 * 60, 1.00),  # Lunch Rush
        (14 * 60, 16 * 60, 0.65),  # Afternoon lull
        (16 * 60, 18 * 60, 0.85),  # Early Dinner
        (18 * 60, 20 * 60, 1.25),  # Prime Dinner Rush
        (20 * 60, 22 * 60, 1.05),  # Late Dinner
        (22 * 60, 24 * 60, 0.55),  # Late Night / Closing
    ]
    base_role_demand = {
        "server": 4.0,
        "cook": 3.0,
        "host": 1.2,
        "manager": 1.0,
        "bartender": 1.5,
        "dish": 1.2,
    }

    for day in range(7):
        is_peak_day = day in (4, 5)  # Friday & Saturday
        day_mult = 1.35 if is_peak_day else (1.10 if day == 6 else 1.0)
        for b_start, b_end, tod_mult in blocks:
            for r in roles:
                if r.id == "manager":
                    req = max(1, round(1.0 * (scale ** 0.5)))
                else:
                    req = max(1, round(base_role_demand[r.id] * scale * tod_mult * day_mult))
                demand_buckets.append(
                    DemandBucket(
                        day=day,
                        start_minute=b_start,
                        end_minute=b_end,
                        role_id=r.id,
                        required=req,
                        weight_under=120,
                        weight_over=4,
                    )
                )

    return RosterProblemInput(
        store=StoreConfig(
            store_id=f"bistro_{num_employees}",
            name=f"Bistro Chain Store ({num_employees} Staff)",
            horizon_days=7,
            start_weekday=0,
        ),
        roles=roles,
        shifts=shifts,
        employees=employees,
        demand_buckets=demand_buckets,
        rules=RuleConfig(
            min_rest_minutes=600,  # 10 hours real-minute rest (blocks CLOSE -> OPEN/MID automatically)
            allow_split_shifts=False,
            weight_labor_cost=1.0,
            weight_preferences=1.0,
            weight_fairness=weight_fairness,
        ),
        solver=SolverConfig(
            max_time_seconds=max_time_seconds,
            num_workers=8,
            random_seed=seed,
        ),
    )
