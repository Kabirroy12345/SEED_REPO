"""Lane 3 (Tejas): Command-line entrypoint (`coc`). Placeholder until Task 11."""

from __future__ import annotations

import argparse
from collections.abc import Sequence

from chain_of_command import __version__


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="coc",
        description="Chain of Command multi-agent MCP server",
    )
    parser.add_argument(
        "--version",
        action="version",
        version=f"chain-of-command {__version__}",
    )
    sub = parser.add_subparsers(dest="command")
    sub.add_parser("serve", help="Start MCP server (placeholder until Task 11)")
    sub.add_parser("run", help="Run a single task from CLI (placeholder until Task 11)")
    sub.add_parser("ui", help="Start Observatory web UI (placeholder until Task 11)")
    sub.add_parser("eval", help="Run evaluation suite (placeholder until Task 13)")

    args = parser.parse_args(list(argv) if argv is not None else None)
    if args.command is None:
        parser.print_help()
        return 0
    print(f"chain-of-command {__version__}: `{args.command}` will be implemented in Lane 3.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
