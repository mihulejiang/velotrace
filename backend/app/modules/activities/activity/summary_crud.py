"""CRUD operations for activity summary aggregations.

Every bucket (day / week / month / year) is derived from the activity's **local**
wall clock rather than the UTC value stored in the column — see
:mod:`modules.activities.activity.query`, which owns that rule for every query
over the activities table.

Named ``summary_crud`` rather than ``summary_query``: it opens a ``Session`` and
executes, which is the ``crud`` role, and the enforcement rules match on the
role.
"""

import uuid
from datetime import date, timedelta
from typing import Any

from sqlalchemy import ColumnElement, Select, extract, func, select
from sqlalchemy.orm import Session

import core.calendar as core_calendar
import modules.activities.activity.constants as activity_constants
import modules.activities.activity.models as activity_models
import modules.activities.activity.query as activity_query
import modules.activities.activity.summary_schema as activity_summary_schema


def _apply_summary_filters[*Ts](
    stmt: Select[*Ts],
    activity_type: activity_constants.ActivityType | None,
) -> Select[*Ts]:
    """Keep the activities a summary counts: visible ones of the asked type.

    A hidden activity is a duplicate import waiting for review (or one the owner hid), so it is left out of
    every total rather than counted twice.

    Args:
        stmt: SQLAlchemy select statement.
        activity_type: Optional activity type; ``None`` keeps every type in
            ``PRODUCT_ACTIVITY_TYPE_IDS`` (cycling).

    Returns:
        The filtered statement.
    """
    visible = activity_models.Activity.is_hidden.is_(False)
    if activity_type is None:
        return stmt.where(
            visible, activity_models.Activity.activity_type.in_(activity_constants.PRODUCT_ACTIVITY_TYPE_IDS)
        )
    return stmt.where(visible, activity_models.Activity.activity_type == activity_type.stored)


def get_performance_rides(
    user_id: uuid.UUID,
    start_date: date,
    end_date: date,
    db: Session,
    *,
    activity_type: activity_constants.ActivityType | None = None,
) -> activity_summary_schema.SummaryPerformanceResponse:
    """Read the chart and highlight columns for a single summary period.

    Args:
        user_id: The authenticated rider.
        start_date: First local day, inclusive.
        end_date: Last local day, inclusive.
        db: Database session.
        activity_type: Optional activity type filter.

    Returns:
        The chronological chart series and its ranking, computed over the same filtered rows.
    """
    ride = activity_models.Activity
    stmt = select(
        ride.id,
        ride.name,
        ride.start_time,
        ride.timezone,
        ride.distance,
        ride.total_elapsed_time,
        ride.total_timer_time,
        ride.elevation_gain,
        ride.average_speed,
        ride.average_hr,
        ride.max_hr,
        ride.average_power,
        ride.max_power,
        ride.average_cad,
        ride.max_cad,
        func.row_number().over(order_by=(ride.distance.desc(), ride.start_time, ride.id)).label("position"),
        func.max(ride.average_speed).over().label("best_speed"),
        func.max(ride.elevation_gain).over().label("best_gain"),
        func.max(ride.total_timer_time).over().label("best_time"),
    ).where(
        ride.user_id == user_id, *activity_query.local_date_range_conditions(start_date, end_date, end_exclusive=False)
    )
    stmt = _apply_summary_filters(stmt, activity_type).order_by(ride.start_time, ride.id)
    rides: list[activity_summary_schema.SummaryPerformanceRide] = []
    ranking = activity_summary_schema.SummaryRanking()
    leaders: dict[int, uuid.UUID] = {}
    for row in db.execute(stmt).mappings():
        values = dict(row)
        position = values.pop("position")
        speed = values.pop("best_speed")
        gain = values.pop("best_gain")
        timer = values.pop("best_time")
        if position <= 6:
            leaders[position] = values["id"]
        if ranking.fastest is None and speed and speed > 0 and values["average_speed"] == speed:
            ranking.fastest = values["id"]
        if ranking.climbiest is None and gain and gain > 0 and values["elevation_gain"] == gain:
            ranking.climbiest = values["id"]
        if ranking.longest_time is None and timer and timer > 0 and values["total_timer_time"] == timer:
            ranking.longest_time = values["id"]
        rides.append(activity_summary_schema.SummaryPerformanceRide.model_validate(values))
    ranking.distance = [leaders[i] for i in sorted(leaders)]
    return activity_summary_schema.SummaryPerformanceResponse(rides=rides, ranking=ranking if rides else None)


def _get_type_breakdown(
    user_id: uuid.UUID,
    start_date: date,
    end_date: date,
    db: Session,
    *,
    activity_type: activity_constants.ActivityType | None = None,
) -> list[activity_summary_schema.TypeBreakdownItem]:
    """Get summary breakdown by activity type.

    Args:
        db: Database session.
        user_id: Target user ID.
        start_date: Period start (inclusive).
        end_date: Period end (exclusive).
        activity_type: Optional activity type filter.

    Returns:
        List of per-type breakdown items.
    """
    stmt = select(
        activity_models.Activity.activity_type.label("activity_type"),
        func.coalesce(func.sum(activity_models.Activity.distance), 0).label("total_distance"),
        func.coalesce(
            func.sum(activity_models.Activity.total_timer_time),
            0.0,
        ).label("total_duration"),
        func.coalesce(func.sum(activity_models.Activity.elevation_gain), 0).label("total_elevation_gain"),
        func.coalesce(func.sum(activity_models.Activity.calories), 0).label("total_calories"),
        func.count(activity_models.Activity.id).label("activity_count"),
    ).where(activity_models.Activity.user_id == user_id)

    is_unbounded = start_date == date.min and end_date == date.max
    if not is_unbounded:
        stmt = stmt.where(*activity_query.local_date_range_conditions(start_date, end_date, end_exclusive=True))

    stmt = _apply_summary_filters(stmt, activity_type)

    stmt = stmt.group_by(activity_models.Activity.activity_type).order_by(
        func.count(activity_models.Activity.id).desc(),
        activity_models.Activity.activity_type.asc(),
    )

    rows = db.execute(stmt).all()
    breakdown: list[activity_summary_schema.TypeBreakdownItem] = []
    for row in rows:
        breakdown.append(
            activity_summary_schema.TypeBreakdownItem(
                activity_type=activity_constants.ActivityType.from_stored(row.activity_type),
                total_distance=float(row.total_distance),
                total_duration=float(row.total_duration),
                total_elevation_gain=float(row.total_elevation_gain),
                total_calories=float(row.total_calories),
                activity_count=int(row.activity_count),
            )
        )
    return breakdown


def get_weekly_summary(
    user_id: uuid.UUID,
    target_date: date,
    first_day_of_week: core_calendar.WeekdayValue,
    db: Session,
    *,
    activity_type: activity_constants.ActivityType | None = None,
) -> activity_summary_schema.WeeklySummaryRead:
    """Get weekly activity summary for a user.

    Args:
        db: Database session.
        user_id: Target user ID.
        target_date: Any date within the target
            week.
        first_day_of_week: User's configured first weekday.
        activity_type: Optional activity type filter.
            filter name.

    Returns:
        Weekly summary with daily breakdowns.
    """
    first_day_index = core_calendar.get_weekday_index(first_day_of_week)
    start_of_week = core_calendar.get_week_start(target_date, first_day_of_week)
    end_of_week = start_of_week + timedelta(days=7)

    local_start_time = activity_query.local_start_time_expression()

    # ISO day of week (1-7, Mon-Sun) evaluated on the activity's LOCAL wall clock
    # so a ride lands on the day the athlete rode it.
    iso_dow: ColumnElement[Any] = extract("isodow", local_start_time)

    stmt = select(
        iso_dow.label("day_of_week"),
        func.coalesce(func.sum(activity_models.Activity.distance), 0).label("total_distance"),
        func.coalesce(
            func.sum(activity_models.Activity.total_timer_time),
            0.0,
        ).label("total_duration"),
        func.coalesce(func.sum(activity_models.Activity.elevation_gain), 0).label("total_elevation_gain"),
        func.coalesce(func.sum(activity_models.Activity.calories), 0).label("total_calories"),
        func.count(activity_models.Activity.id).label("activity_count"),
    ).where(
        activity_models.Activity.user_id == user_id,
        *activity_query.local_date_range_conditions(start_of_week, end_of_week, end_exclusive=True),
    )

    stmt = _apply_summary_filters(stmt, activity_type)

    stmt = stmt.group_by(iso_dow).order_by(iso_dow)

    daily_results = db.execute(stmt).all()
    breakdown: list[activity_summary_schema.DaySummary] = []
    overall = activity_summary_schema.SummaryMetrics()

    day_map = {d.day_of_week: d for d in daily_results}

    for day_offset in range(7):
        day_index = (first_day_index + day_offset) % 7
        iso_day_index = day_index + 1
        day_data = day_map.get(iso_day_index)
        if day_data:
            ds = activity_summary_schema.DaySummary(
                day_of_week=day_index,
                total_distance=float(day_data.total_distance),
                total_duration=float(day_data.total_duration),
                total_elevation_gain=float(day_data.total_elevation_gain),
                total_calories=float(day_data.total_calories),
                activity_count=int(day_data.activity_count),
            )
            breakdown.append(ds)
            overall.total_distance += ds.total_distance
            overall.total_duration += ds.total_duration
            overall.total_elevation_gain += ds.total_elevation_gain
            overall.total_calories += ds.total_calories
            overall.activity_count += ds.activity_count
        else:
            breakdown.append(activity_summary_schema.DaySummary(day_of_week=day_index))

    return activity_summary_schema.WeeklySummaryRead(
        total_distance=overall.total_distance,
        total_duration=overall.total_duration,
        total_elevation_gain=(overall.total_elevation_gain),
        total_calories=overall.total_calories,
        activity_count=overall.activity_count,
        breakdown=breakdown,
        type_breakdown=_get_type_breakdown(
            user_id,
            start_of_week,
            end_of_week,
            db,
            activity_type=activity_type,
        ),
    )


def get_monthly_summary(
    user_id: uuid.UUID,
    target_date: date,
    first_day_of_week: core_calendar.WeekdayValue,
    db: Session,
    *,
    activity_type: activity_constants.ActivityType | None = None,
) -> activity_summary_schema.MonthlySummaryRead:
    """Get monthly activity summary for a user.

    Args:
        db: Database session.
        user_id: Target user ID.
        target_date: Any date within the target
            month.
        first_day_of_week: User's configured first weekday.
        activity_type: Optional activity type filter.
            filter name.

    Returns:
        Monthly summary with weekly breakdowns.
    """
    start_of_month = target_date.replace(day=1)
    end_of_month = (start_of_month + timedelta(days=32)).replace(day=1)

    first_day_index = core_calendar.get_weekday_index(first_day_of_week)
    leading_days = (start_of_month.weekday() - first_day_index) % 7
    week_expr = func.floor((extract("day", activity_query.local_start_time_expression()) + leading_days - 1) / 7) + 1

    stmt = select(
        week_expr.label("week_number"),
        func.coalesce(func.sum(activity_models.Activity.distance), 0).label("total_distance"),
        func.coalesce(
            func.sum(activity_models.Activity.total_timer_time),
            0.0,
        ).label("total_duration"),
        func.coalesce(func.sum(activity_models.Activity.elevation_gain), 0).label("total_elevation_gain"),
        func.coalesce(func.sum(activity_models.Activity.calories), 0).label("total_calories"),
        func.count(activity_models.Activity.id).label("activity_count"),
    ).where(
        activity_models.Activity.user_id == user_id,
        *activity_query.local_date_range_conditions(start_of_month, end_of_month, end_exclusive=True),
    )

    stmt = _apply_summary_filters(stmt, activity_type)

    stmt = stmt.group_by(week_expr).order_by(week_expr)

    weekly_results = db.execute(stmt).all()
    breakdown: list[activity_summary_schema.WeekSummary] = []
    overall = activity_summary_schema.SummaryMetrics()

    for week_data in weekly_results:
        ws = activity_summary_schema.WeekSummary(
            week_number=int(week_data.week_number),
            total_distance=float(week_data.total_distance),
            total_duration=float(week_data.total_duration),
            total_elevation_gain=float(week_data.total_elevation_gain),
            total_calories=float(week_data.total_calories),
            activity_count=int(week_data.activity_count),
        )
        breakdown.append(ws)
        overall.total_distance += ws.total_distance
        overall.total_duration += ws.total_duration
        overall.total_elevation_gain += ws.total_elevation_gain
        overall.total_calories += ws.total_calories
        overall.activity_count += ws.activity_count

    return activity_summary_schema.MonthlySummaryRead(
        total_distance=overall.total_distance,
        total_duration=overall.total_duration,
        total_elevation_gain=(overall.total_elevation_gain),
        total_calories=overall.total_calories,
        activity_count=overall.activity_count,
        breakdown=breakdown,
        type_breakdown=_get_type_breakdown(
            user_id,
            start_of_month,
            end_of_month,
            db,
            activity_type=activity_type,
        ),
    )


def get_daily_distances(
    user_id: uuid.UUID,
    db: Session,
    *,
    activity_type: activity_constants.ActivityType | None = None,
) -> list[float]:
    """Total distance in metres of every local calendar day with a ride, all time."""
    day_expr = func.date(activity_query.local_start_time_expression())
    stmt = select(func.coalesce(func.sum(activity_models.Activity.distance), 0).label("distance")).where(
        activity_models.Activity.user_id == user_id
    )
    stmt = _apply_summary_filters(stmt, activity_type).group_by(day_expr)
    return [float(row.distance) for row in db.execute(stmt).all()]


def _get_daily_breakdown(
    user_id: uuid.UUID,
    start_date: date,
    end_date: date,
    db: Session,
    *,
    activity_type: activity_constants.ActivityType | None = None,
) -> list[activity_summary_schema.CalendarDaySummary]:
    """Get daily activity summaries for active days in a local date window.

    Args:
        user_id: Target user ID.
        start_date: Period start (inclusive).
        end_date: Period end (exclusive).
        db: Database session.
        activity_type: Optional activity type filter.

    Returns:
        Daily summaries ordered chronologically by local calendar date.
    """
    day_expr = func.date(activity_query.local_start_time_expression())
    stmt = select(
        day_expr.label("day"),
        func.coalesce(func.sum(activity_models.Activity.distance), 0).label("total_distance"),
        func.coalesce(
            func.sum(activity_models.Activity.total_timer_time),
            0.0,
        ).label("total_duration"),
        func.coalesce(func.sum(activity_models.Activity.elevation_gain), 0).label("total_elevation_gain"),
        func.coalesce(func.sum(activity_models.Activity.calories), 0).label("total_calories"),
        func.count(activity_models.Activity.id).label("activity_count"),
    ).where(
        activity_models.Activity.user_id == user_id,
        *activity_query.local_date_range_conditions(start_date, end_date, end_exclusive=True),
    )

    stmt = _apply_summary_filters(stmt, activity_type)
    stmt = stmt.group_by(day_expr).order_by(day_expr.asc())

    rows = db.execute(stmt).all()
    daily: list[activity_summary_schema.CalendarDaySummary] = []
    for row in rows:
        day_val = date.fromisoformat(row.day) if isinstance(row.day, str) else row.day
        daily.append(
            activity_summary_schema.CalendarDaySummary(
                date=day_val,
                total_distance=float(row.total_distance),
                total_duration=float(row.total_duration),
                total_elevation_gain=float(row.total_elevation_gain),
                total_calories=float(row.total_calories),
                activity_count=int(row.activity_count),
            )
        )
    return daily


def get_yearly_summary(
    user_id: uuid.UUID,
    year: int,
    db: Session,
    *,
    activity_type: activity_constants.ActivityType | None = None,
) -> activity_summary_schema.YearlySummaryRead:
    """Get yearly activity summary for a user.

    Args:
        db: Database session.
        user_id: Target user ID.
        year: Target calendar year.
        activity_type: Optional activity type filter.
            filter name.

    Returns:
        Yearly summary with monthly and daily breakdowns.
    """
    start_of_year = date(year, 1, 1)
    end_of_year = date(year + 1, 1, 1)

    month_expr = extract("month", activity_query.local_start_time_expression())

    stmt = select(
        month_expr.label("month_number"),
        func.coalesce(func.sum(activity_models.Activity.distance), 0).label("total_distance"),
        func.coalesce(
            func.sum(activity_models.Activity.total_timer_time),
            0.0,
        ).label("total_duration"),
        func.coalesce(func.sum(activity_models.Activity.elevation_gain), 0).label("total_elevation_gain"),
        func.coalesce(func.sum(activity_models.Activity.calories), 0).label("total_calories"),
        func.count(activity_models.Activity.id).label("activity_count"),
    ).where(
        activity_models.Activity.user_id == user_id,
        *activity_query.local_date_range_conditions(start_of_year, end_of_year, end_exclusive=True),
    )

    stmt = _apply_summary_filters(stmt, activity_type)

    stmt = stmt.group_by(month_expr).order_by(month_expr)

    monthly_results = db.execute(stmt).all()
    breakdown: list[activity_summary_schema.MonthSummary] = []
    overall = activity_summary_schema.SummaryMetrics()

    month_map = {m.month_number: m for m in monthly_results}

    for i in range(1, 13):
        month_data = month_map.get(i)
        if month_data:
            ms = activity_summary_schema.MonthSummary(
                month_number=i,
                total_distance=float(month_data.total_distance),
                total_duration=float(month_data.total_duration),
                total_elevation_gain=float(month_data.total_elevation_gain),
                total_calories=float(month_data.total_calories),
                activity_count=int(month_data.activity_count),
            )
            breakdown.append(ms)
            overall.total_distance += ms.total_distance
            overall.total_duration += ms.total_duration
            overall.total_elevation_gain += ms.total_elevation_gain
            overall.total_calories += ms.total_calories
            overall.activity_count += ms.activity_count
        else:
            breakdown.append(activity_summary_schema.MonthSummary(month_number=i))

    return activity_summary_schema.YearlySummaryRead(
        total_distance=overall.total_distance,
        total_duration=overall.total_duration,
        total_elevation_gain=(overall.total_elevation_gain),
        total_calories=overall.total_calories,
        activity_count=overall.activity_count,
        breakdown=breakdown,
        daily=_get_daily_breakdown(
            user_id,
            start_of_year,
            end_of_year,
            db,
            activity_type=activity_type,
        ),
        type_breakdown=_get_type_breakdown(
            user_id,
            start_of_year,
            end_of_year,
            db,
            activity_type=activity_type,
        ),
    )


def get_lifetime_summary(
    user_id: uuid.UUID,
    db: Session,
    *,
    activity_type: activity_constants.ActivityType | None = None,
) -> activity_summary_schema.LifetimeSummaryRead:
    """Get lifetime activity summary for a user.

    Args:
        db: Database session.
        user_id: Target user ID.
        activity_type: Optional activity type filter.
            filter name.

    Returns:
        Lifetime summary with yearly breakdowns.
    """
    # Overall metrics
    metrics_stmt = select(
        func.coalesce(func.sum(activity_models.Activity.distance), 0.0).label("total_distance"),
        func.coalesce(
            func.sum(activity_models.Activity.total_timer_time),
            0.0,
        ).label("total_duration"),
        func.coalesce(
            func.sum(activity_models.Activity.elevation_gain),
            0.0,
        ).label("total_elevation_gain"),
        func.coalesce(func.sum(activity_models.Activity.calories), 0.0).label("total_calories"),
        func.count(activity_models.Activity.id).label("activity_count"),
    ).where(activity_models.Activity.user_id == user_id)

    metrics_stmt = _apply_summary_filters(metrics_stmt, activity_type)

    totals = db.execute(metrics_stmt).one_or_none()

    # Yearly breakdown
    year_expr = extract("year", activity_query.local_start_time_expression())
    yearly_stmt = select(
        year_expr.label("year_number"),
        func.coalesce(func.sum(activity_models.Activity.distance), 0.0).label("total_distance"),
        func.coalesce(
            func.sum(activity_models.Activity.total_timer_time),
            0.0,
        ).label("total_duration"),
        func.coalesce(
            func.sum(activity_models.Activity.elevation_gain),
            0.0,
        ).label("total_elevation_gain"),
        func.coalesce(func.sum(activity_models.Activity.calories), 0.0).label("total_calories"),
        func.count(activity_models.Activity.id).label("activity_count"),
    ).where(activity_models.Activity.user_id == user_id)

    yearly_stmt = _apply_summary_filters(yearly_stmt, activity_type)

    yearly_stmt = yearly_stmt.group_by(year_expr).order_by(year_expr.desc())

    yearly_rows = db.execute(yearly_stmt).all()
    breakdown: list[activity_summary_schema.YearlyPeriodSummary] = []
    for row in yearly_rows:
        breakdown.append(
            activity_summary_schema.YearlyPeriodSummary(
                year_number=int(row.year_number),
                total_distance=float(row.total_distance),
                total_duration=float(row.total_duration),
                total_elevation_gain=float(row.total_elevation_gain),
                total_calories=float(row.total_calories),
                activity_count=int(row.activity_count),
            )
        )

    if totals:
        return activity_summary_schema.LifetimeSummaryRead(
            total_distance=float(totals.total_distance),
            total_duration=float(totals.total_duration),
            total_elevation_gain=float(totals.total_elevation_gain),
            total_calories=float(totals.total_calories),
            activity_count=int(totals.activity_count),
            breakdown=breakdown,
            type_breakdown=(
                _get_type_breakdown(
                    user_id,
                    date.min,
                    date.max,
                    db,
                    activity_type=activity_type,
                )
                or []
            ),
        )

    return activity_summary_schema.LifetimeSummaryRead(
        total_distance=0.0,
        total_duration=0.0,
        total_elevation_gain=0.0,
        total_calories=0.0,
        activity_count=0,
        breakdown=[],
        type_breakdown=[],
    )
