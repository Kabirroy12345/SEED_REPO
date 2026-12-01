"""Unit tests for the automated PR guardrail script (`.github/scripts/check_pr_guard.py`).

FROZEN CONTRACT TESTS: Do not edit or delete on feature branches without a
`[CONTRACT]` PR carrying the `contract-change` label.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

_GUARD_PATH = Path(__file__).resolve().parents[2] / ".github" / "scripts" / "check_pr_guard.py"
_SPEC = importlib.util.spec_from_file_location("check_pr_guard", _GUARD_PATH)
assert _SPEC is not None and _SPEC.loader is not None
_GUARD = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(_GUARD)
evaluate_pr_changes = _GUARD.evaluate_pr_changes
parse_name_status = _GUARD.parse_name_status


def test_clean_lane_pr_passes() -> None:
    errors = evaluate_pr_changes(
        changed_files=[
            "src/chain_of_command/tools/sandbox.py",
            "tests/test_tools.py",
        ],
        deleted_files=[],
        added_lines_by_file={
            "src/chain_of_command/tools/sandbox.py": ["def run(): pass\n"],
            "tests/test_tools.py": ["def test_ok(): assert True\n"],
        },
        labels=set(),
        head_ref="lane2/task6-sandbox",
    )
    assert errors == []


def test_frozen_contract_edit_requires_label() -> None:
    blocked = evaluate_pr_changes(
        changed_files=["src/chain_of_command/graph/models.py"],
        deleted_files=[],
        added_lines_by_file={},
        labels=set(),
        head_ref="lane2/task6-sandbox",
    )
    assert any("contract-change" in msg for msg in blocked)

    allowed = evaluate_pr_changes(
        changed_files=["src/chain_of_command/graph/models.py"],
        deleted_files=[],
        added_lines_by_file={},
        labels={"contract-change", "cross-lane-approved"},
        head_ref="lane1/contract-update",
    )
    assert allowed == []


def test_dependency_change_requires_label() -> None:
    blocked = evaluate_pr_changes(
        changed_files=["pyproject.toml", "uv.lock"],
        deleted_files=[],
        added_lines_by_file={},
        labels=set(),
        head_ref="lane3/task12-ui",
    )
    assert any("deps-approved" in msg for msg in blocked)

    allowed = evaluate_pr_changes(
        changed_files=["pyproject.toml", "uv.lock"],
        deleted_files=[],
        added_lines_by_file={},
        labels={"deps-approved"},
        head_ref="lane3/task12-ui",
    )
    assert allowed == []


def test_anti_test_tampering_and_type_ignore_guard() -> None:
    errors = evaluate_pr_changes(
        changed_files=["tests/test_tools.py", "src/chain_of_command/tools/sandbox.py"],
        deleted_files=["tests/contracts/test_contracts.py"],
        added_lines_by_file={
            "tests/test_tools.py": ["@pytest.mark.skip(reason='flaky')"],
            "src/chain_of_command/tools/sandbox.py": ["x = foo()  # type: ignore"],
        },
        labels=set(),
        head_ref="lane2/task6-sandbox",
    )
    joined = "\n".join(errors)
    assert "skip" in joined
    assert "Deleting frozen contract tests" in joined
    assert "type: ignore" in joined


def test_lane_crossover_blocked_unless_labeled() -> None:
    blocked = evaluate_pr_changes(
        changed_files=["src/chain_of_command/graph/scadg.py"],
        deleted_files=[],
        added_lines_by_file={},
        labels=set(),
        head_ref="lane2/task7-det-gate",
    )
    assert any("owned by `lane1`" in msg for msg in blocked)

    allowed = evaluate_pr_changes(
        changed_files=["src/chain_of_command/graph/scadg.py"],
        deleted_files=[],
        added_lines_by_file={},
        labels={"cross-lane-approved"},
        head_ref="lane2/task7-det-gate",
    )
    assert allowed == []


def test_missing_lane_prefix_blocked_on_code_and_allowed_on_docs() -> None:
    blocked = evaluate_pr_changes(
        changed_files=["src/chain_of_command/tools/sandbox.py"],
        deleted_files=[],
        added_lines_by_file={},
        labels=set(),
        head_ref="feature/sneaky-no-prefix",
    )
    assert any("branch prefix" in msg for msg in blocked)

    docs_only = evaluate_pr_changes(
        changed_files=["TEAMMATES_README.md"],
        deleted_files=[],
        added_lines_by_file={},
        labels=set(),
        head_ref="docs/fix-typo",
    )
    assert docs_only == []


def test_config_frozen_and_fakes_protected() -> None:
    cfg_blocked = evaluate_pr_changes(
        changed_files=["src/chain_of_command/config.py"],
        deleted_files=[],
        added_lines_by_file={},
        labels=set(),
        head_ref="lane1/tweak-config",
    )
    assert any("contract-change" in msg for msg in cfg_blocked)

    fakes_blocked = evaluate_pr_changes(
        changed_files=["tests/fakes.py"],
        deleted_files=[],
        added_lines_by_file={},
        labels=set(),
        head_ref="lane2/modify-fakes",
    )
    assert any("owned by `lane1`" in msg for msg in fakes_blocked)


def test_renaming_contract_test_is_blocked() -> None:
    changed, deleted = parse_name_status(
        "R100\ttests/contracts/test_contracts.py\ttests/tmp_moved.py\n"
    )
    errors = evaluate_pr_changes(
        changed_files=changed,
        deleted_files=deleted,
        added_lines_by_file={},
        labels=set(),
        head_ref="lane2/rename-bypass",
    )
    joined = "\n".join(errors)
    assert "Deleting frozen contract tests" in joined
    assert "contract-change" in joined
