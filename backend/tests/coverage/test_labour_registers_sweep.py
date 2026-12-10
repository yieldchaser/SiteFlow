"""Labour registers sweep (2026-12-10).

The Labour page sent 0 for every BOCW figure, so the return was filed as
"0 workers, nothing paid, no cess" instead of being worked out; it read the
pinned site silently, had no way to delete a wrong line, and the muster form
offered no piling trades. These pins hold the page to the fixed behaviour;
the derivation rules themselves are pinned in test_r2_415 and test_r2_507.
"""
from pathlib import Path

PAGE = Path(__file__).resolve().parents[3] / "frontend" / "src" / "app" / "c" / "[company_id]" / "d" / "labour" / "page.tsx"


def _src() -> str:
    return PAGE.read_text(encoding="utf-8")


def test_bocw_blank_figures_go_as_null_so_the_server_works_them_out():
    src = _src()
    assert 'const [bocwWorkers, setBocwWorkers] = useState("")' in src
    assert "workers_count: numOrNull(bocwWorkers)" in src
    assert "contribution_amount: numOrNull(bocwContribution)" in src


def test_bocw_return_can_name_a_subcontractor_from_the_list():
    src = _src()
    assert "contractor_id: bocwContractorId || null" in src


def test_muster_and_bocw_lines_can_be_deleted():
    src = _src()
    assert 'deleteRow("muster-roll"' in src
    assert 'deleteRow("bocw"' in src


def test_page_has_a_site_picker_and_piling_trades():
    src = _src()
    assert "<SitePicker />" in src
    assert '"Rig helper"' in src and "All site labour" in src
