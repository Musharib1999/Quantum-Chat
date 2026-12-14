# -*- coding: utf-8 -*-
"""
Deterministic parser for Curtois & Qu (2014) Staff Scheduling Benchmarks
(schedulingbenchmarks.org Instances 1-24, plain-text .txt format).

Published exact optimal / best-known objective values are stored alongside
so our test suite can prove exact mathematical fidelity against external
academic ground truth.
"""
from __future__ import annotations

from pathlib import Path
from typing import Dict, List, Optional

from .roster_schema import (
    EmployeeSpec,
    RoleSpec,
    RosterProblemInput,
    RuleConfig,
    ShiftCoverRequirement,
    ShiftPreference,
    ShiftTemplate,
    SolverConfig,
    StoreConfig,
)

# Published exact optimal objective values from schedulingbenchmarks.org (Curtois & Qu)
CURTOIS_QU_OPTIMA: Dict[str, int] = {
    "Instance1": 607,
    "Instance2": 828,
    "Instance3": 1001,
    "Instance4": 1716,
    "Instance5": 1143,
    "Instance6": 1950,
    "Instance7": 1056,
    "Instance8": 1300,
    "Instance9": 439,
    "Instance10": 4631,
    "Instance11": 3443,
    "Instance12": 4040,
    "Instance13": 1348,
}


def parse_curtois_qu_txt(
    path: str | Path,
    max_time_seconds: float = 30.0,
    num_workers: int = 8,
) -> RosterProblemInput:
    """
    Parse an official Curtois & Qu InstanceN.txt file into a canonical RosterProblemInput.
    """
    p = Path(path)
    raw_lines = p.read_text(encoding="utf-8").splitlines()

    section: Optional[str] = None
    horizon_days: int = 14
    shifts: List[ShiftTemplate] = []
    employees_by_id: Dict[str, EmployeeSpec] = {}
    employee_order: List[str] = []
    shift_cover: List[ShiftCoverRequirement] = []

    for line in raw_lines:
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        if s.startswith("SECTION_"):
            section = s
            continue

        if section == "SECTION_HORIZON":
            horizon_days = int(s)

        elif section == "SECTION_SHIFTS":
            # ShiftID, Length in mins, Shifts which cannot follow this shift | separated
            parts = [x.strip() for x in s.split(",")]
            shift_id = parts[0]
            length_mins = int(parts[1])
            forbidden = [x.strip() for x in parts[2].split("|") if x.strip()] if len(parts) > 2 else []
            # Curtois & Qu models rest via explicit forbidden_next_shifts, not wall-clock minutes.
            shifts.append(
                ShiftTemplate(
                    id=shift_id,
                    name=shift_id,
                    start_minute=0,
                    end_minute=max(1, min(1440, length_mins)),
                    length_minutes=length_mins,
                    unpaid_break_minutes=0,
                    eligible_roles=["staff"],
                    forbidden_next_shifts=forbidden,
                )
            )

        elif section == "SECTION_STAFF":
            # ID, MaxShifts, MaxTotalMinutes, MinTotalMinutes, MaxConsecutiveShifts,
            # MinConsecutiveShifts, MinConsecutiveDaysOff, MaxWeekends
            parts = [x.strip() for x in s.split(",")]
            emp_id = parts[0]
            max_shifts_map: Dict[str, int] = {}
            if parts[1]:
                for item in parts[1].split("|"):
                    item = item.strip()
                    if "=" in item:
                        k, v = item.split("=", 1)
                        max_shifts_map[k.strip()] = int(v.strip())
            max_total_mins = int(parts[2])
            min_total_mins = int(parts[3])
            max_consec = int(parts[4])
            min_consec = int(parts[5])
            min_off = int(parts[6])
            max_weekends = int(parts[7])

            emp = EmployeeSpec(
                id=emp_id,
                name=emp_id,
                roles=["staff"],
                min_total_minutes=min_total_mins,
                max_total_minutes=max_total_mins,
                max_consecutive_shifts=max_consec,
                min_consecutive_shifts=min_consec,
                min_consecutive_days_off=min_off,
                max_weekends=max_weekends,
                max_shifts_by_type=max_shifts_map,
            )
            employees_by_id[emp_id] = emp
            employee_order.append(emp_id)

        elif section == "SECTION_DAYS_OFF":
            # EmployeeID, DayIndexes...
            parts = [x.strip() for x in s.split(",") if x.strip()]
            emp_id = parts[0]
            if emp_id in employees_by_id:
                employees_by_id[emp_id].days_off.extend(int(d) for d in parts[1:])

        elif section == "SECTION_SHIFT_ON_REQUESTS":
            # EmployeeID, Day, ShiftID, Weight
            parts = [x.strip() for x in s.split(",")]
            emp_id = parts[0]
            if emp_id in employees_by_id:
                employees_by_id[emp_id].shift_on_requests.append(
                    ShiftPreference(day=int(parts[1]), shift_id=parts[2], weight=int(parts[3]))
                )

        elif section == "SECTION_SHIFT_OFF_REQUESTS":
            # EmployeeID, Day, ShiftID, Weight
            parts = [x.strip() for x in s.split(",")]
            emp_id = parts[0]
            if emp_id in employees_by_id:
                employees_by_id[emp_id].shift_off_requests.append(
                    ShiftPreference(day=int(parts[1]), shift_id=parts[2], weight=int(parts[3]))
                )

        elif section == "SECTION_COVER":
            # Day, ShiftID, Requirement, Weight for under, Weight for over
            parts = [x.strip() for x in s.split(",")]
            shift_cover.append(
                ShiftCoverRequirement(
                    day=int(parts[0]),
                    shift_id=parts[1],
                    role_id="staff",
                    required=int(parts[2]),
                    weight_under=int(parts[3]),
                    weight_over=int(parts[4]),
                )
            )

    return RosterProblemInput(
        store=StoreConfig(
            store_id=p.stem,
            name=f"Curtois & Qu {p.stem}",
            horizon_days=horizon_days,
            start_weekday=0,
        ),
        roles=[RoleSpec(id="staff", name="Staff")],
        shifts=shifts,
        employees=[employees_by_id[eid] for eid in employee_order],
        shift_cover=shift_cover,
        rules=RuleConfig(
            min_rest_minutes=0,  # Enforced explicitly via forbidden_next_shifts in Curtois & Qu
            allow_split_shifts=False,
            weight_labor_cost=0.0,
            weight_preferences=1.0,
            weight_fairness=0,
        ),
        solver=SolverConfig(
            max_time_seconds=max_time_seconds,
            num_workers=num_workers,
            random_seed=42,
        ),
    )
