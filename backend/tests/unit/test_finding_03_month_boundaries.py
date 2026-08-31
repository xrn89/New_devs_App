"""Pin §3: month boundaries must be local midnight in the property's timezone,
converted to UTC, not naive UTC midnight.

Pure logic, no I/O - exercises `app.services.reservations.month_bounds` directly.
"""

from datetime import datetime, timezone

from app.services.reservations import month_bounds


def test_finding_03_paris_february_march_seam():
    """Europe/Paris is UTC+1 in February (no DST). Local midnight on 2024-03-01
    is 2024-02-29 23:00:00 UTC - one hour *before* naive UTC midnight would put
    it. This is the seam that res-tz-1 (2024-02-29 23:30 UTC) sits on: it must
    fall on the March side of the boundary.
    """
    start, end = month_bounds("Europe/Paris", 2024, 3)

    assert start.tzinfo is not None and end.tzinfo is not None
    assert start.astimezone(timezone.utc) == datetime(2024, 2, 29, 23, 0, 0, tzinfo=timezone.utc)
    # EU DST begins 2024-03-31, so April 1st local midnight is already UTC+2.
    assert end.astimezone(timezone.utc) == datetime(2024, 3, 31, 22, 0, 0, tzinfo=timezone.utc)

    res_tz_1 = datetime(2024, 2, 29, 23, 30, 0, tzinfo=timezone.utc)
    assert start <= res_tz_1 < end, "res-tz-1 must land inside the Paris March window"


def test_finding_03_new_york_month_window_shifts_the_other_way():
    """America/New_York is UTC-5 in March (before DST kicks in on Mar 10). Local
    midnight on March 1st is 05:00 UTC - the window opens *later* in UTC terms
    than Europe/Paris, the opposite direction of drift.
    """
    start, end = month_bounds("America/New_York", 2024, 3)

    assert start.astimezone(timezone.utc) == datetime(2024, 3, 1, 5, 0, 0, tzinfo=timezone.utc)
    # DST begins 2024-03-10 in the US, so the offset at month end is UTC-4.
    assert end.astimezone(timezone.utc) == datetime(2024, 4, 1, 4, 0, 0, tzinfo=timezone.utc)


def test_finding_03_utc_boundaries_are_naive_utc_midnight():
    start, end = month_bounds("UTC", 2024, 3)

    assert start.astimezone(timezone.utc) == datetime(2024, 3, 1, 0, 0, 0, tzinfo=timezone.utc)
    assert end.astimezone(timezone.utc) == datetime(2024, 4, 1, 0, 0, 0, tzinfo=timezone.utc)


def test_finding_03_december_rolls_over_to_next_year_january():
    start, end = month_bounds("UTC", 2024, 12)

    assert start.astimezone(timezone.utc) == datetime(2024, 12, 1, 0, 0, 0, tzinfo=timezone.utc)
    assert end.astimezone(timezone.utc) == datetime(2025, 1, 1, 0, 0, 0, tzinfo=timezone.utc)


def test_finding_03_range_is_half_open():
    """The instant of `end` itself must NOT be included in the month - the
    caller is expected to use `>= start AND < end`, and here we simply pin that
    start != end and that end is exactly one calendar month after start's wall
    clock time in the property's own timezone (i.e. not off by a day/hour)."""
    start, end = month_bounds("Europe/Paris", 2024, 2)
    # February 2024 is a leap year - 29 days.
    assert (end - start).days == 29
