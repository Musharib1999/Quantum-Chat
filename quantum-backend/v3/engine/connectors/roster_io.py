# -*- coding: utf-8 -*-
"""
Deterministic CSV & Multi-Sheet Excel (.xlsx) Importer, Row-Level Validator,
Sample Template Generator, and Publish-Ready Exporter for Restaurant Rostering (P0).
"""
from __future__ import annotations

import csv
import io
import re
from typing import Any, Dict, List, Optional, Tuple

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from pydantic import BaseModel

from ..compiler.roster_schema import (
    DemandBucket,
    EmployeeSpec,
    PriorWeekCarryover,
    RoleSpec,
    RosterProblemInput,
    RosterSolveResult,
    RuleConfig,
    ShiftCoverRequirement,
    ShiftPreference,
    ShiftTemplate,
    SolverConfig,
    StoreConfig,
)

DAY_NAME_MAP = {
    "mon": 0, "monday": 0, "0": 0,
    "tue": 1, "tues": 1, "tuesday": 1, "1": 1,
    "wed": 2, "wednesday": 2, "2": 2,
    "thu": 3, "thur": 3, "thurs": 3, "thursday": 3, "3": 3,
    "fri": 4, "friday": 4, "4": 4,
    "sat": 5, "saturday": 5, "5": 5,
    "sun": 6, "sunday": 6, "6": 6,
}
DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


class RowValidationError(BaseModel):
    sheet: str
    row: int
    field: str
    message: str


def parse_time_to_minutes(raw: Any) -> int:
    """
    Parse time values like '08:00', '17:30', '01:00+1', '25:00', or integer minutes (480).
    """
    if raw is None or str(raw).strip() == "":
        raise ValueError("Empty time value")
    s = str(raw).strip()
    if re.fullmatch(r"-?\d+", s):
        return int(s)
    m = re.fullmatch(r"(\d{1,2}):(\d{2})(?:\s*\+\s*(\d+))?", s)
    if m:
        hh, mm = int(m.group(1)), int(m.group(2))
        extra_days = int(m.group(3)) if m.group(3) else 0
        if mm < 0 or mm >= 60:
            raise ValueError(f"Invalid minutes in '{s}'")
        return extra_days * 1440 + hh * 60 + mm
    raise ValueError(f"Unrecognized time format '{s}' (expected HH:MM, HH:MM+1, or minutes)")


def format_minutes_to_hhmm(mins: int) -> str:
    day_offset = mins // 1440
    rem = mins % 1440
    hh, mm = rem // 60, rem % 60
    return f"{hh:02d}:{mm:02d}+1" if day_offset > 0 else f"{hh:02d}:{mm:02d}"


def parse_day_index(raw: Any, horizon_days: int = 7) -> int:
    s = str(raw).strip().lower()
    if s in DAY_NAME_MAP:
        d = DAY_NAME_MAP[s]
    elif re.fullmatch(r"\d+", s):
        d = int(s)
    else:
        raise ValueError(f"Invalid day '{raw}' (use Mon..Sun or 0..{horizon_days - 1})")
    if d < 0 or d >= horizon_days:
        raise ValueError(f"Day {d} out of horizon range 0..{horizon_days - 1}")
    return d


def _split_list(raw: Any) -> List[str]:
    if raw is None:
        return []
    s = str(raw).strip()
    if not s:
        return []
    return [tok.strip() for tok in re.split(r"[|;,]", s) if tok.strip()]


def _parse_bool(raw: Any, default: bool = False) -> bool:
    if raw is None or str(raw).strip() == "":
        return default
    return str(raw).strip().lower() in ("1", "true", "yes", "y")


def _parse_float(raw: Any, default: Optional[float] = None) -> Optional[float]:
    if raw is None or str(raw).strip() == "":
        return default
    return float(str(raw).strip())


def _parse_int(raw: Any, default: Optional[int] = None) -> Optional[int]:
    if raw is None or str(raw).strip() == "":
        return default
    return int(round(float(str(raw).strip())))


def _read_csv_dicts(csv_text: str) -> List[Dict[str, str]]:
    reader = csv.DictReader(io.StringIO(csv_text.strip()))
    rows: List[Dict[str, str]] = []
    for row in reader:
        cleaned = {(k or "").strip().lower(): (v or "").strip() for k, v in row.items() if k is not None}
        if any(cleaned.values()):
            rows.append(cleaned)
    return rows


def _read_xlsx_sheet_dicts(wb, sheet_name: str) -> Optional[List[Dict[str, Any]]]:
    matched = None
    for name in wb.sheetnames:
        if name.strip().lower() == sheet_name.lower():
            matched = name
            break
    if not matched:
        return None
    ws = wb[matched]
    all_rows = list(ws.iter_rows(values_only=True))
    if not all_rows:
        return []
    headers = [str(h or "").strip().lower() for h in all_rows[0]]
    out: List[Dict[str, Any]] = []
    for row_vals in all_rows[1:]:
        if all(v is None or str(v).strip() == "" for v in row_vals):
            continue
        item = {headers[i]: (row_vals[i] if i < len(row_vals) else None) for i in range(len(headers)) if headers[i]}
        out.append(item)
    return out


# ── Core Row-Level Builder & Validator ─────────────────────────────────────────

def build_roster_from_tables(
    employee_rows: List[Dict[str, Any]],
    shift_rows: List[Dict[str, Any]],
    demand_rows: List[Dict[str, Any]],
    availability_rows: Optional[List[Dict[str, Any]]] = None,
    store_dict: Optional[Dict[str, Any]] = None,
    rules_dict: Optional[Dict[str, Any]] = None,
    solver_dict: Optional[Dict[str, Any]] = None,
) -> Tuple[Optional[RosterProblemInput], List[RowValidationError]]:
    """
    Validate and assemble tabular rows into a canonical RosterProblemInput.
    Returns (problem, errors). If errors is non-empty, problem is None.
    """
    errors: List[RowValidationError] = []
    store = StoreConfig(**(store_dict or {}))
    rules = RuleConfig(**(rules_dict or {}))
    solver_cfg = SolverConfig(**(solver_dict or {}))
    H = store.horizon_days

    # 1. Shifts
    shifts: List[ShiftTemplate] = []
    shift_ids_seen = set()
    role_ids_discovered = set()

    if not shift_rows:
        errors.append(RowValidationError(sheet="Shifts", row=1, field="table", message="Shifts table is empty."))

    for idx, r in enumerate(shift_rows, start=2):
        sid = str(r.get("id") or r.get("shift_id") or "").strip()
        if not sid:
            errors.append(RowValidationError(sheet="Shifts", row=idx, field="id", message="Missing shift id."))
            continue
        if sid in shift_ids_seen:
            errors.append(RowValidationError(sheet="Shifts", row=idx, field="id", message=f"Duplicate shift id '{sid}'."))
            continue
        shift_ids_seen.add(sid)
        try:
            start_m = parse_time_to_minutes(r.get("start_time", r.get("start_minute")))
            end_m = parse_time_to_minutes(r.get("end_time", r.get("end_minute")))
            brk = _parse_int(r.get("unpaid_break_minutes", r.get("break_minutes")), 0) or 0
            elig = _split_list(r.get("eligible_roles", r.get("roles"))) or ["staff"]
            forbid = _split_list(r.get("forbidden_next_shifts"))
            undes = _parse_bool(r.get("is_undesirable", r.get("undesirable")), False)
            role_ids_discovered.update(elig)
            shifts.append(
                ShiftTemplate(
                    id=sid,
                    name=str(r.get("name") or sid).strip(),
                    start_minute=start_m,
                    end_minute=end_m,
                    unpaid_break_minutes=brk,
                    eligible_roles=elig,
                    forbidden_next_shifts=forbid,
                    is_undesirable=undes,
                )
            )
        except Exception as e:
            errors.append(RowValidationError(sheet="Shifts", row=idx, field="shift", message=str(e)))

    # 2. Employees
    employees: List[EmployeeSpec] = []
    emp_ids_seen = set()
    emp_by_id: Dict[str, EmployeeSpec] = {}

    if not employee_rows:
        errors.append(RowValidationError(sheet="Employees", row=1, field="table", message="Employees table is empty."))

    for idx, r in enumerate(employee_rows, start=2):
        eid = str(r.get("id") or r.get("employee_id") or "").strip()
        if not eid:
            errors.append(RowValidationError(sheet="Employees", row=idx, field="id", message="Missing employee id."))
            continue
        if eid in emp_ids_seen:
            errors.append(RowValidationError(sheet="Employees", row=idx, field="id", message=f"Duplicate employee id '{eid}'."))
            continue
        emp_ids_seen.add(eid)
        try:
            emp_roles = _split_list(r.get("roles", r.get("role"))) or ["staff"]
            if role_ids_discovered:
                unknown = [rl for rl in emp_roles if rl not in role_ids_discovered]
                if unknown:
                    errors.append(
                        RowValidationError(
                            sheet="Employees",
                            row=idx,
                            field="roles",
                            message=f"Unknown role(s) {unknown} not present in Shifts eligible_roles.",
                        )
                    )
                    continue
            wage = _parse_float(r.get("hourly_wage", r.get("wage")), 0.0) or 0.0
            min_h = _parse_float(r.get("min_weekly_hours", r.get("min_hours")), 0.0) or 0.0
            max_h = _parse_float(r.get("max_weekly_hours", r.get("max_hours")), None)
            ot_h = _parse_float(r.get("overtime_threshold_hours", r.get("ot_threshold_hours")), None)
            ot_mult = _parse_float(r.get("overtime_multiplier", r.get("ot_multiplier")), 1.5) or 1.5
            max_daily_h = _parse_float(r.get("max_daily_hours"), None)
            max_days = _parse_int(r.get("max_days_per_week"), None)
            max_consec = _parse_int(r.get("max_consecutive_shifts", r.get("max_consecutive_days")), None)
            days_off_raw = _split_list(r.get("days_off", r.get("pto_days")))
            days_off = [parse_day_index(d, H) for d in days_off_raw]

            co_end_raw = r.get("carryover_last_end_minute")
            co_end = int(round(float(co_end_raw))) if co_end_raw is not None and str(co_end_raw).strip() != "" else None
            co_days = _parse_int(r.get("carryover_consecutive_days"), 0) or 0

            emp = EmployeeSpec(
                id=eid,
                name=str(r.get("name") or eid).strip(),
                roles=emp_roles,
                hourly_wage=wage,
                overtime_threshold_minutes=int(round(ot_h * 60)) if ot_h is not None else None,
                overtime_multiplier=ot_mult,
                min_total_minutes=int(round(min_h * 60)),
                max_total_minutes=int(round(max_h * 60)) if max_h is not None else None,
                max_daily_minutes=int(round(max_daily_h * 60)) if max_daily_h is not None else None,
                max_days_per_week=max_days,
                max_consecutive_shifts=max_consec,
                days_off=sorted(set(days_off)),
                carryover=PriorWeekCarryover(
                    last_shift_end_minute=co_end,
                    consecutive_days_worked=co_days,
                ),
            )
            employees.append(emp)
            emp_by_id[eid] = emp
        except Exception as e:
            errors.append(RowValidationError(sheet="Employees", row=idx, field="employee", message=str(e)))

    # 3. Optional Availability / Preferences rows
    for idx, r in enumerate(availability_rows or [], start=2):
        eid = str(r.get("employee_id") or r.get("id") or "").strip()
        if eid not in emp_by_id:
            errors.append(RowValidationError(sheet="Availability", row=idx, field="employee_id", message=f"Unknown employee '{eid}'."))
            continue
        try:
            d = parse_day_index(r.get("day"), H)
            kind = str(r.get("kind") or r.get("type") or "pto").strip().lower()
            sid = str(r.get("shift_id") or "").strip()
            wt = _parse_int(r.get("weight"), 5) or 5
            if kind in ("pto", "off", "day_off"):
                if d not in emp_by_id[eid].days_off:
                    emp_by_id[eid].days_off.append(d)
            elif kind in ("avoid", "shift_off"):
                if sid not in shift_ids_seen:
                    raise ValueError(f"Unknown shift_id '{sid}'")
                emp_by_id[eid].shift_off_requests.append(ShiftPreference(day=d, shift_id=sid, weight=wt))
            elif kind in ("prefer", "shift_on"):
                if sid not in shift_ids_seen:
                    raise ValueError(f"Unknown shift_id '{sid}'")
                emp_by_id[eid].shift_on_requests.append(ShiftPreference(day=d, shift_id=sid, weight=wt))
        except Exception as e:
            errors.append(RowValidationError(sheet="Availability", row=idx, field="availability", message=str(e)))

    # 4. Demand (supports hourly buckets OR shift-level cover)
    demand_buckets: List[DemandBucket] = []
    shift_cover: List[ShiftCoverRequirement] = []
    for idx, r in enumerate(demand_rows, start=2):
        try:
            d = parse_day_index(r.get("day"), H)
            role_id = str(r.get("role_id") or r.get("role") or "staff").strip()
            if role_ids_discovered and role_id not in role_ids_discovered:
                raise ValueError(f"Unknown role '{role_id}' in Demand")
            req = _parse_int(r.get("required", r.get("required_count")), 0) or 0
            w_under = _parse_int(r.get("weight_under"), 100) or 100
            w_over = _parse_int(r.get("weight_over"), 4) or 4

            sid = str(r.get("shift_id") or "").strip()
            if sid:
                if sid not in shift_ids_seen:
                    raise ValueError(f"Unknown shift_id '{sid}' in Demand")
                shift_cover.append(
                    ShiftCoverRequirement(
                        day=d, shift_id=sid, role_id=role_id, required=req, weight_under=w_under, weight_over=w_over
                    )
                )
            else:
                b_start = parse_time_to_minutes(r.get("start_time", r.get("start_minute")))
                b_end = parse_time_to_minutes(r.get("end_time", r.get("end_minute")))
                demand_buckets.append(
                    DemandBucket(
                        day=d,
                        start_minute=b_start,
                        end_minute=b_end,
                        role_id=role_id,
                        required=req,
                        weight_under=w_under,
                        weight_over=w_over,
                        forecast_sales=_parse_float(r.get("forecast_sales"), None),
                    )
                )
        except Exception as e:
            errors.append(RowValidationError(sheet="Demand", row=idx, field="demand", message=str(e)))

    if errors:
        return None, errors

    roles = [RoleSpec(id=rid, name=rid.replace("_", " ").title()) for rid in sorted(role_ids_discovered or {"staff"})]
    problem = RosterProblemInput(
        store=store,
        roles=roles,
        shifts=shifts,
        employees=employees,
        shift_cover=shift_cover,
        demand_buckets=demand_buckets,
        rules=rules,
        solver=solver_cfg,
    )
    return problem, []


def import_roster_from_csvs(
    employees_csv: str,
    shifts_csv: str,
    demand_csv: str,
    availability_csv: Optional[str] = None,
    store_dict: Optional[Dict[str, Any]] = None,
    rules_dict: Optional[Dict[str, Any]] = None,
    solver_dict: Optional[Dict[str, Any]] = None,
) -> Tuple[Optional[RosterProblemInput], List[RowValidationError]]:
    return build_roster_from_tables(
        employee_rows=_read_csv_dicts(employees_csv),
        shift_rows=_read_csv_dicts(shifts_csv),
        demand_rows=_read_csv_dicts(demand_csv),
        availability_rows=_read_csv_dicts(availability_csv) if availability_csv else None,
        store_dict=store_dict,
        rules_dict=rules_dict,
        solver_dict=solver_dict,
    )


def import_roster_from_xlsx(
    xlsx_bytes: bytes,
    store_dict: Optional[Dict[str, Any]] = None,
    rules_dict: Optional[Dict[str, Any]] = None,
    solver_dict: Optional[Dict[str, Any]] = None,
) -> Tuple[Optional[RosterProblemInput], List[RowValidationError]]:
    wb = load_workbook(io.BytesIO(xlsx_bytes), data_only=True)
    emp_rows = _read_xlsx_sheet_dicts(wb, "Employees")
    shf_rows = _read_xlsx_sheet_dicts(wb, "Shifts")
    dem_rows = _read_xlsx_sheet_dicts(wb, "Demand")
    avail_rows = _read_xlsx_sheet_dicts(wb, "Availability")
    rule_rows = _read_xlsx_sheet_dicts(wb, "Rules")

    missing_errors: List[RowValidationError] = []
    if emp_rows is None:
        missing_errors.append(RowValidationError(sheet="Employees", row=1, field="sheet", message="Missing 'Employees' sheet."))
    if shf_rows is None:
        missing_errors.append(RowValidationError(sheet="Shifts", row=1, field="sheet", message="Missing 'Shifts' sheet."))
    if dem_rows is None:
        missing_errors.append(RowValidationError(sheet="Demand", row=1, field="sheet", message="Missing 'Demand' sheet."))
    if missing_errors:
        return None, missing_errors

    merged_rules = dict(rules_dict or {})
    if rule_rows:
        for rr in rule_rows:
            k = str(rr.get("key") or rr.get("rule") or "").strip()
            v = rr.get("value")
            if k and v is not None and k not in merged_rules:
                merged_rules[k] = v

    return build_roster_from_tables(
        employee_rows=emp_rows or [],
        shift_rows=shf_rows or [],
        demand_rows=dem_rows or [],
        availability_rows=avail_rows,
        store_dict=store_dict,
        rules_dict=merged_rules,
        solver_dict=solver_dict,
    )


def validate_roster_problem(problem: RosterProblemInput) -> List[RowValidationError]:
    """Semantic validation on an already-parsed RosterProblemInput."""
    errors: List[RowValidationError] = []
    role_ids = {r.id for r in problem.roles}
    shift_ids = {s.id for s in problem.shifts}
    H = problem.store.horizon_days

    for idx, emp in enumerate(problem.employees, start=1):
        for r in emp.roles:
            if r not in role_ids:
                errors.append(RowValidationError(sheet="Employees", row=idx, field="roles", message=f"Unknown role '{r}'."))
        for d in emp.days_off:
            if d < 0 or d >= H:
                errors.append(RowValidationError(sheet="Employees", row=idx, field="days_off", message=f"Day {d} out of horizon 0..{H - 1}."))
    for idx, b in enumerate(problem.demand_buckets, start=1):
        if b.role_id not in role_ids:
            errors.append(RowValidationError(sheet="Demand", row=idx, field="role_id", message=f"Unknown role '{b.role_id}'."))
        if b.day >= H:
            errors.append(RowValidationError(sheet="Demand", row=idx, field="day", message=f"Day {b.day} out of horizon."))
    for idx, c in enumerate(problem.shift_cover, start=1):
        if c.shift_id not in shift_ids:
            errors.append(RowValidationError(sheet="Demand", row=idx, field="shift_id", message=f"Unknown shift '{c.shift_id}'."))
    return errors


# ── Sample Multi-Sheet Excel Template Generator ────────────────────────────────

def build_sample_restaurant_problem(num_employees: int = 30, seed: int = 42) -> RosterProblemInput:
    """
    Build a realistic medium-to-large restaurant chain 7-day sample problem
    (production-safe, zero dependency on tests/).
    """
    import random

    rng = random.Random(seed)
    include_extra = num_employees >= 45
    roles = [
        RoleSpec(id="cook", name="Line Cook"),
        RoleSpec(id="server", name="Server"),
        RoleSpec(id="host", name="Host"),
        RoleSpec(id="manager", name="Shift Manager"),
    ]
    if include_extra:
        roles.extend([
            RoleSpec(id="bartender", name="Bartender"),
            RoleSpec(id="dish", name="Dishwasher"),
        ])
    role_ids = [r.id for r in roles]

    shifts = [
        ShiftTemplate(id="OPEN", name="Opening (08:00-16:00)", start_minute=480, end_minute=960, unpaid_break_minutes=30, eligible_roles=role_ids),
        ShiftTemplate(id="MID", name="Mid Peak (11:00-19:00)", start_minute=660, end_minute=1140, unpaid_break_minutes=30, eligible_roles=role_ids),
        ShiftTemplate(id="DINNER", name="Dinner (15:00-23:00)", start_minute=900, end_minute=1380, unpaid_break_minutes=30, eligible_roles=role_ids),
        ShiftTemplate(id="CLOSE", name="Closing (17:00-01:00)", start_minute=1020, end_minute=1500, unpaid_break_minutes=30, eligible_roles=role_ids, is_undesirable=True),
    ]

    wage_by_role = {"cook": 19.5, "server": 15.0, "host": 14.5, "manager": 28.0, "bartender": 18.0, "dish": 14.0}
    role_pool = (
        ["server"] * 34 + ["cook"] * 26 + ["host"] * 12 + ["bartender"] * 10 + ["dish"] * 10 + ["manager"] * 8
        if include_extra
        else ["server"] * 42 + ["cook"] * 30 + ["host"] * 16 + ["manager"] * 12
    )
    mandatory = ["manager", "manager", "manager", "cook", "cook", "cook", "server", "server", "server", "host", "host"]
    if include_extra:
        mandatory += ["bartender", "bartender", "dish", "dish"]

    employees: List[EmployeeSpec] = []
    for i in range(num_employees):
        primary = mandatory[i] if i < len(mandatory) else rng.choice(role_pool)
        emp_roles = [primary]
        if primary == "server" and rng.random() < 0.30:
            emp_roles.append("host")
        elif primary == "host" and rng.random() < 0.25:
            emp_roles.append("server")
        elif primary == "manager":
            emp_roles.append("host")
        is_ft = rng.random() < 0.65 or primary == "manager"
        pto = sorted(rng.sample(range(7), k=rng.choice([0, 0, 1, 1, 2])))
        employees.append(
            EmployeeSpec(
                id=f"EMP_{i + 1:03d}",
                name=f"{primary.title()} #{i + 1}",
                roles=emp_roles,
                hourly_wage=round(wage_by_role[primary] + rng.uniform(-1.0, 2.5), 2),
                overtime_threshold_minutes=2400,
                overtime_multiplier=1.5,
                min_total_minutes=1800 if is_ft else 900,
                max_total_minutes=2700 if is_ft else 1800,
                max_daily_minutes=600,
                max_days_per_week=6 if is_ft else 4,
                max_consecutive_shifts=5,
                days_off=pto,
            )
        )

    scale = num_employees / 30.0
    blocks = [
        (480, 600, 0.45), (600, 720, 0.70), (720, 840, 1.00), (840, 960, 0.65),
        (960, 1080, 0.85), (1080, 1200, 1.25), (1200, 1320, 1.05), (1320, 1440, 0.55),
    ]
    base_req = {"server": 4.0, "cook": 3.0, "host": 1.2, "manager": 1.0, "bartender": 1.5, "dish": 1.2}
    demand_buckets: List[DemandBucket] = []
    for day in range(7):
        day_mult = 1.35 if day in (4, 5) else (1.10 if day == 6 else 1.0)
        for b_start, b_end, tod in blocks:
            for r in roles:
                req = max(1, round(1.0 * (scale ** 0.5))) if r.id == "manager" else max(1, round(base_req[r.id] * scale * tod * day_mult))
                demand_buckets.append(
                    DemandBucket(day=day, start_minute=b_start, end_minute=b_end, role_id=r.id, required=req, weight_under=120, weight_over=4)
                )

    return RosterProblemInput(
        store=StoreConfig(store_id=f"bistro_{num_employees}", name=f"Bistro Store ({num_employees} Staff)", horizon_days=7),
        roles=roles,
        shifts=shifts,
        employees=employees,
        demand_buckets=demand_buckets,
        rules=RuleConfig(min_rest_minutes=600, allow_split_shifts=False, weight_labor_cost=1.0, weight_preferences=1.0, weight_fairness=15),
        solver=SolverConfig(max_time_seconds=15.0, num_workers=8, random_seed=seed),
    )


def generate_sample_xlsx_from_problem(problem: RosterProblemInput) -> bytes:
    """Serialize any RosterProblemInput into a clean, editable multi-sheet .xlsx template."""
    wb = Workbook()
    header_fill = PatternFill(start_color="0F172A", end_color="0F172A", fill_type="solid")
    header_font = Font(color="FFFFFF", bold=True, size=10)

    def style_header(ws):
        for cell in ws[1]:
            cell.fill = header_fill
            cell.font = header_font
            cell.alignment = Alignment(horizontal="center")

    # Sheet 1: Employees
    ws_e = wb.active
    ws_e.title = "Employees"
    ws_e.append([
        "id", "name", "roles", "hourly_wage", "min_weekly_hours", "max_weekly_hours",
        "overtime_threshold_hours", "overtime_multiplier", "max_daily_hours",
        "max_days_per_week", "max_consecutive_days", "days_off",
        "carryover_last_end_minute", "carryover_consecutive_days",
    ])
    for e in problem.employees:
        ws_e.append([
            e.id,
            e.name or e.id,
            "|".join(e.roles),
            e.hourly_wage,
            round(e.min_total_minutes / 60.0, 2),
            round(e.max_total_minutes / 60.0, 2) if e.max_total_minutes is not None else "",
            round(e.overtime_threshold_minutes / 60.0, 2) if e.overtime_threshold_minutes is not None else "",
            e.overtime_multiplier,
            round(e.max_daily_minutes / 60.0, 2) if e.max_daily_minutes is not None else "",
            e.max_days_per_week if e.max_days_per_week is not None else "",
            e.max_consecutive_shifts if e.max_consecutive_shifts is not None else "",
            "|".join(DAY_LABELS[d] if d < 7 else str(d) for d in e.days_off),
            e.carryover.last_shift_end_minute if e.carryover.last_shift_end_minute is not None else "",
            e.carryover.consecutive_days_worked,
        ])
    style_header(ws_e)

    # Sheet 2: Shifts
    ws_s = wb.create_sheet("Shifts")
    ws_s.append(["id", "name", "start_time", "end_time", "unpaid_break_minutes", "eligible_roles", "is_undesirable"])
    for s in problem.shifts:
        ws_s.append([
            s.id,
            s.name or s.id,
            format_minutes_to_hhmm(s.start_minute),
            format_minutes_to_hhmm(s.end_minute),
            s.unpaid_break_minutes,
            "|".join(s.eligible_roles),
            "TRUE" if s.is_undesirable else "FALSE",
        ])
    style_header(ws_s)

    # Sheet 3: Demand
    ws_d = wb.create_sheet("Demand")
    ws_d.append(["day", "start_time", "end_time", "role_id", "required", "weight_under", "weight_over"])
    for b in problem.demand_buckets:
        ws_d.append([
            DAY_LABELS[b.day] if b.day < 7 else str(b.day),
            format_minutes_to_hhmm(b.start_minute),
            format_minutes_to_hhmm(b.end_minute),
            b.role_id,
            b.required,
            b.weight_under,
            b.weight_over,
        ])
    style_header(ws_d)

    # Sheet 4: Rules
    ws_r = wb.create_sheet("Rules")
    ws_r.append(["key", "value"])
    ws_r.append(["min_rest_minutes", problem.rules.min_rest_minutes])
    ws_r.append(["allow_split_shifts", problem.rules.allow_split_shifts])
    ws_r.append(["weight_labor_cost", problem.rules.weight_labor_cost])
    ws_r.append(["weight_preferences", problem.rules.weight_preferences])
    ws_r.append(["weight_fairness", problem.rules.weight_fairness])
    style_header(ws_r)

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


# ── Publish-Ready Exporters (CSV & Multi-Sheet Excel) ──────────────────────────

def export_roster_grid_csv(problem: RosterProblemInput, result: RosterSolveResult) -> str:
    """Publish-ready Employee × Day weekly schedule grid CSV."""
    H = problem.store.horizon_days
    day_cols = [DAY_LABELS[(problem.store.start_weekday + d) % 7] if H <= 7 else f"Day {d + 1}" for d in range(H)]
    summary_by_emp = {s.employee_id: s for s in result.employee_summaries}
    assign_map: Dict[Tuple[str, int], List[str]] = {}
    for a in result.assignments:
        label = f"{a.shift_id} ({format_minutes_to_hhmm(a.start_minute)}-{format_minutes_to_hhmm(a.end_minute)}) [{a.role_id}]"
        assign_map.setdefault((a.employee_id, a.day), []).append(label)

    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["Employee ID", "Name", "Roles", *day_cols, "Shifts", "Paid Hours", "OT Hours", "Labor Cost ($)"])
    for emp in problem.employees:
        sm = summary_by_emp.get(emp.id)
        cells = [" / ".join(assign_map.get((emp.id, d), [])) or "OFF" for d in range(H)]
        writer.writerow([
            emp.id,
            emp.name or emp.id,
            "|".join(emp.roles),
            *cells,
            sm.shifts_worked if sm else 0,
            round(sm.total_paid_minutes / 60.0, 2) if sm else 0.0,
            round(sm.overtime_minutes / 60.0, 2) if sm else 0.0,
            f"{sm.total_cost:.2f}" if sm else "0.00",
        ])
    return out.getvalue()


def export_coverage_csv(problem: RosterProblemInput, result: RosterSolveResult) -> str:
    """Hourly/shift role coverage audit CSV."""
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["Day", "Interval / Shift", "Role", "Required", "Assigned", "Under", "Over", "Status"])
    for c in result.coverage_results:
        day_lbl = DAY_LABELS[(problem.store.start_weekday + c.day) % 7] if problem.store.horizon_days <= 7 else f"Day {c.day + 1}"
        slot = (
            c.shift_id
            if c.kind == "shift"
            else f"{format_minutes_to_hhmm(c.start_minute or 0)}-{format_minutes_to_hhmm(c.end_minute or 0)}"
        )
        status = "UNDER" if c.under > 0 else ("OVER" if c.over > 0 else "EXACT")
        writer.writerow([day_lbl, slot, c.role_id, c.required, c.assigned, c.under, c.over, status])
    return out.getvalue()


def export_roster_xlsx(problem: RosterProblemInput, result: RosterSolveResult) -> bytes:
    """Publish-ready multi-sheet Excel workbook: Weekly Schedule, Coverage Audit, KPI Summary."""
    wb = Workbook()
    header_fill = PatternFill(start_color="0F172A", end_color="0F172A", fill_type="solid")
    header_font = Font(color="FFFFFF", bold=True, size=10)
    warn_fill = PatternFill(start_color="FEE2E2", end_color="FEE2E2", fill_type="solid")

    def style_sheet(ws):
        for cell in ws[1]:
            cell.fill = header_fill
            cell.font = header_font
            cell.alignment = Alignment(horizontal="center")
        for col in ws.columns:
            max_len = max((len(str(c.value or "")) for c in col), default=8)
            ws.column_dimensions[col[0].column_letter].width = min(max_len + 3, 36)

    # Sheet 1: Weekly Schedule
    ws1 = wb.active
    ws1.title = "Weekly Schedule"
    for row in csv.reader(io.StringIO(export_roster_grid_csv(problem, result))):
        ws1.append(row)
    style_sheet(ws1)

    # Sheet 2: Coverage Audit
    ws2 = wb.create_sheet("Coverage Audit")
    for r_idx, row in enumerate(csv.reader(io.StringIO(export_coverage_csv(problem, result))), start=1):
        ws2.append(row)
        if r_idx > 1 and len(row) >= 8 and row[7] == "UNDER":
            for cell in ws2[r_idx]:
                cell.fill = warn_fill
    style_sheet(ws2)

    # Sheet 3: KPI Summary
    ws3 = wb.create_sheet("KPI Summary")
    ws3.append(["Metric", "Value"])
    ws3.append(["Store", problem.store.name])
    ws3.append(["Solver Status", result.status])
    ws3.append(["Optimality Gap (%)", result.optimality_gap_pct if result.optimality_gap_pct is not None else "—"])
    ws3.append(["Solve Time (ms)", result.solve_time_ms])
    if result.kpis:
        ws3.append(["Total Shifts Assigned", result.kpis.total_shifts_assigned])
        ws3.append(["Total Paid Hours", result.kpis.total_paid_hours])
        ws3.append(["Total Overtime Hours", result.kpis.total_overtime_hours])
        ws3.append(["Total Labor Cost ($)", result.kpis.total_labor_cost])
        ws3.append(["Demand Coverage (%)", result.kpis.coverage_pct])
        ws3.append(["Under-Coverage Slots", result.kpis.total_under_coverage])
        ws3.append(["Over-Coverage Slots", result.kpis.total_over_coverage])
        ws3.append(["Fairness Spread by Role", str(result.kpis.fairness_spread_by_role)])
    style_sheet(ws3)

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
