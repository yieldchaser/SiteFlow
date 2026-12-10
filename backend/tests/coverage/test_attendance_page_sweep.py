"""Attendance page sweep (2026-12-10).

The page marked attendance against whichever site was last used, with
nothing on screen naming it; listed only people already punched, so nobody
could see who was missing; called every hand-marked day "Location (Not
Verified)" in red; showed a "Live Wage Estimator" that assumed Rs 15,000 for
anyone without a salary and multiplied crews by a rate they do not have; and
kept a second crew form that started every row as "New Role" with 0 workers.
"""
from pathlib import Path

FE = Path(__file__).resolve().parents[3] / "frontend" / "src" / "app" / "c" / "[company_id]"


def _page() -> str:
    return (FE / "d" / "attendance" / "page.tsx").read_text(encoding="utf-8")


def test_attendance_names_and_picks_the_site():
    src = _page()
    assert "<SitePicker />" in src
    assert "const projectId = activeSite ? activeProjectId" in src


def test_roster_lists_everyone_at_the_site_marked_or_not():
    src = _page()
    assert "Not marked" in src
    assert "marked · {presentCount} present" in src


def test_hand_marked_days_say_so_instead_of_location_not_verified():
    src = _page()
    assert "Location (Not Verified)" not in src
    assert "By hand" in src


def test_no_invented_wage_estimate():
    src = _page()
    assert "Live Wage Estimator" not in src
    assert "basic_salary || 15000" not in src


def test_crews_are_logged_in_one_place():
    src = _page()
    assert "New Role" not in src
    assert "tab=attendance&date=" in src
    subcon = (FE / "d" / "subcon" / "page.tsx").read_text(encoding="utf-8")
    assert "linkTab !== \"attendance\"" in subcon


def test_site_attendance_copy_redirects():
    p = (FE / "p" / "[project_id]" / "attendance" / "page.tsx").read_text(encoding="utf-8")
    assert "d/attendance?project=" in p
