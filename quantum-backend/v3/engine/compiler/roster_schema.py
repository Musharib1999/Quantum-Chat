# -*- coding: utf-8 -*-
"""
Canonical Restaurant & Workforce Rostering Schema (P0).

Unifies:
  1. Real-world medium-to-large restaurant chain rostering (roles, hourly demand
     buckets, wages + weekly overtime, real-minute rest gaps, cross-midnight
     shifts, prior-week carry-over, preferences, and closing/weekend fairness).
  2. Standard academic shift-scheduling benchmarks (Curtois & Qu Instances 1-24).
"""
from __future__ import annotations

from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field, model_validator


class StoreConfig(BaseModel):
    store_id: str = "store_01"
    name: str = "Flagship Store"
    horizon_days: int = Field(default=7, ge=1, le=365)
    start_weekday: int = Field(
        default=0,
        ge=0,
        le=6,
        description="0=Monday .. 6=Sunday. Curtois & Qu benchmarks always start on Monday (0).",
    )
    timezone: str = "UTC"


class RoleSpec(BaseModel):
    id: str
    name: str
    color: Optional[str] = None


class ShiftTemplate(BaseModel):
    """
    A shift definition that can be scheduled on any day d in 0..horizon_days-1.
    Supports cross-midnight shifts (end_minute > 1440, e.g., 17:00-01:30 => 1020..1530).
    """
    id: str
    name: Optional[str] = None
    start_minute: int = Field(default=540, ge=0, le=1439, description="Minutes from 00:00 of the shift's day.")
    end_minute: int = Field(default=1020, ge=1, le=2880, description="End minutes from 00:00 of the shift's day (>1440 for cross-midnight).")
    length_minutes: Optional[int] = Field(
        default=None,
        ge=1,
        description="Explicit paid length in minutes. If omitted, computed as (end_minute - start_minute - unpaid_break_minutes).",
    )
    unpaid_break_minutes: int = Field(default=0, ge=0, le=240)
    eligible_roles: List[str] = Field(default_factory=lambda: ["staff"])
    forbidden_next_shifts: List[str] = Field(
        default_factory=list,
        description="Shift IDs that cannot be worked on day d+1 after working this shift on day d.",
    )
    is_undesirable: bool = Field(
        default=False,
        description="Tag closing / late-night / undesirable shifts for fairness spread balancing.",
    )

    @model_validator(mode="after")
    def _validate_times(self) -> "ShiftTemplate":
        if self.end_minute <= self.start_minute:
            raise ValueError(f"Shift '{self.id}': end_minute ({self.end_minute}) must exceed start_minute ({self.start_minute}).")
        if self.length_minutes is None:
            paid = self.end_minute - self.start_minute - self.unpaid_break_minutes
            if paid <= 0:
                raise ValueError(f"Shift '{self.id}': paid duration must be > 0.")
            self.length_minutes = paid
        return self

    @property
    def paid_minutes(self) -> int:
        return int(self.length_minutes or (self.end_minute - self.start_minute - self.unpaid_break_minutes))


class UnavailableWindow(BaseModel):
    day: int = Field(ge=0)
    start_minute: int = Field(default=0, ge=0, le=1439)
    end_minute: int = Field(default=1440, ge=1, le=2880)


class ShiftPreference(BaseModel):
    day: int = Field(ge=0)
    shift_id: str
    weight: int = Field(default=1, ge=0)


class PriorWeekCarryover(BaseModel):
    """
    Carry-over state from the end of the previous week (before day 0 00:00).
    """
    last_shift_end_minute: Optional[int] = Field(
        default=None,
        description="Minute offset relative to day 0 00:00 (e.g., -120 means last shift ended Sunday 22:00; +60 means ended Monday 01:00).",
    )
    last_shift_id: Optional[str] = Field(
        default=None,
        description="Shift ID worked on day -1, used to enforce forbidden_next_shifts on day 0.",
    )
    consecutive_days_worked: int = Field(
        default=0,
        ge=0,
        le=30,
        description="Number of consecutive days worked immediately preceding day 0.",
    )


class EmployeeSpec(BaseModel):
    id: str
    name: Optional[str] = None
    roles: List[str] = Field(default_factory=lambda: ["staff"])
    hourly_wage: float = Field(default=0.0, ge=0.0)
    overtime_threshold_minutes: Optional[int] = Field(
        default=None,
        ge=0,
        description="Weekly paid minutes above which overtime applies (e.g., 2400 = 40h).",
    )
    overtime_multiplier: float = Field(default=1.5, ge=1.0)
    min_total_minutes: int = Field(default=0, ge=0)
    max_total_minutes: Optional[int] = Field(default=None, ge=0)
    max_daily_minutes: Optional[int] = Field(default=None, ge=0)
    max_days_per_week: Optional[int] = Field(default=None, ge=0, le=7)
    max_consecutive_shifts: Optional[int] = Field(default=None, ge=1)
    min_consecutive_shifts: Optional[int] = Field(default=None, ge=1)
    min_consecutive_days_off: Optional[int] = Field(default=None, ge=1)
    max_weekends: Optional[int] = Field(default=None, ge=0)
    max_shifts_by_type: Dict[str, int] = Field(
        default_factory=dict,
        description="Optional cap per shift_id over the horizon (0 forbids that shift type).",
    )
    days_off: List[int] = Field(default_factory=list, description="Hard PTO / unavailable day indices (0..H-1).")
    unavailable_windows: List[UnavailableWindow] = Field(default_factory=list)
    shift_on_requests: List[ShiftPreference] = Field(default_factory=list)
    shift_off_requests: List[ShiftPreference] = Field(default_factory=list)
    carryover: PriorWeekCarryover = Field(default_factory=PriorWeekCarryover)

    @model_validator(mode="after")
    def _validate_bounds(self) -> "EmployeeSpec":
        if self.max_total_minutes is not None and self.min_total_minutes > self.max_total_minutes:
            raise ValueError(
                f"Employee '{self.id}': min_total_minutes ({self.min_total_minutes}) "
                f"> max_total_minutes ({self.max_total_minutes})."
            )
        return self


class ShiftCoverRequirement(BaseModel):
    """Exact shift-level staffing demand (used by Curtois & Qu and fixed-shift rosters)."""
    day: int = Field(ge=0)
    shift_id: str
    role_id: str = "staff"
    required: int = Field(ge=0)
    weight_under: int = Field(default=100, ge=0)
    weight_over: int = Field(default=1, ge=0)


class DemandBucket(BaseModel):
    """
    Time-interval demand requirement (e.g., hourly restaurant lunch/dinner rush)
    for a specific role. Any shift assigned to role_id on `day` whose interval
    covers [start_minute, end_minute) contributes 1 staff member to this bucket.
    """
    day: int = Field(ge=0)
    start_minute: int = Field(ge=0, le=1439)
    end_minute: int = Field(ge=1, le=2880)
    role_id: str
    required: int = Field(ge=0)
    weight_under: int = Field(default=100, ge=0)
    weight_over: int = Field(default=5, ge=0)
    forecast_sales: Optional[float] = Field(default=None, ge=0.0)


class RuleConfig(BaseModel):
    min_rest_minutes: int = Field(
        default=0,
        ge=0,
        description="Minimum rest gap in minutes between end of one shift and start of next (e.g., 600 = 10h, 660 = 11h).",
    )
    allow_split_shifts: bool = Field(
        default=False,
        description="If False, at most one shift per employee per calendar day.",
    )
    weight_labor_cost: float = Field(
        default=0.0,
        ge=0.0,
        description="Weight multiplier on dollar labor + overtime cost (0 for pure preference/coverage benchmarks).",
    )
    weight_preferences: float = Field(default=1.0, ge=0.0)
    weight_fairness: int = Field(
        default=0,
        ge=0,
        description="Penalty weight on (max - min) undesirable shifts across eligible staff per role.",
    )


class SolverConfig(BaseModel):
    max_time_seconds: float = Field(default=30.0, gt=0.0, le=600.0)
    num_workers: int = Field(default=8, ge=1, le=64)
    random_seed: int = Field(default=42)
    run_infeasibility_diagnosis: bool = Field(default=True)


class RosterProblemInput(BaseModel):
    store: StoreConfig = Field(default_factory=StoreConfig)
    roles: List[RoleSpec] = Field(default_factory=lambda: [RoleSpec(id="staff", name="Staff")])
    shifts: List[ShiftTemplate]
    employees: List[EmployeeSpec]
    shift_cover: List[ShiftCoverRequirement] = Field(default_factory=list)
    demand_buckets: List[DemandBucket] = Field(default_factory=list)
    rules: RuleConfig = Field(default_factory=RuleConfig)
    solver: SolverConfig = Field(default_factory=SolverConfig)


# ── Output / Telemetry Models ──────────────────────────────────────────────────

class RosterAssignment(BaseModel):
    employee_id: str
    employee_name: str
    day: int
    shift_id: str
    role_id: str
    start_minute: int
    end_minute: int
    paid_minutes: int


class EmployeeSummary(BaseModel):
    employee_id: str
    employee_name: str
    shifts_worked: int
    total_paid_minutes: int
    overtime_minutes: int
    regular_cost: float
    overtime_cost: float
    total_cost: float
    undesirable_shifts: int
    weekends_worked: int


class CoverageResult(BaseModel):
    kind: Literal["shift", "bucket"]
    day: int
    role_id: str
    shift_id: Optional[str] = None
    start_minute: Optional[int] = None
    end_minute: Optional[int] = None
    required: int
    assigned: int
    under: int
    over: int


class InfeasibilityConflict(BaseModel):
    rule_id: str
    employee_id: Optional[str] = None
    rule_type: str
    message: str


class RosterKPIs(BaseModel):
    total_shifts_assigned: int
    total_paid_hours: float
    total_overtime_hours: float
    total_labor_cost: float
    total_under_coverage: int
    total_over_coverage: int
    coverage_pct: float
    shift_on_missed: int
    shift_off_violated: int
    preference_penalty: float
    fairness_spread_by_role: Dict[str, int] = Field(default_factory=dict)


class RosterSolveResult(BaseModel):
    status: Literal["OPTIMAL", "FEASIBLE", "INFEASIBLE", "MODEL_INVALID", "UNKNOWN"]
    feasible: bool
    objective_value: Optional[float] = None
    best_bound: Optional[float] = None
    optimality_gap_pct: Optional[float] = None
    solve_time_ms: float
    num_variables: int
    num_constraints: int
    assignments: List[RosterAssignment] = Field(default_factory=list)
    employee_summaries: List[EmployeeSummary] = Field(default_factory=list)
    coverage_results: List[CoverageResult] = Field(default_factory=list)
    kpis: Optional[RosterKPIs] = None
    infeasibility_conflicts: List[InfeasibilityConflict] = Field(default_factory=list)
    notes: List[str] = Field(default_factory=list)
