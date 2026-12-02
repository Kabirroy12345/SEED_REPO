"""Command-line interface (`coc`) for serving MCP, running tasks, launching UI, and evals.

Owned by Lane 3 (Tejas). Exposes `coc serve`, `coc run`, `coc ui`, and `coc eval`.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import uvicorn
import uvicorn.config

from chain_of_command import __version__
from chain_of_command.agents.baseline import SingleAgentBaseline
from chain_of_command.config import resolve_config
from chain_of_command.eval.metrics import SymmetricComparator
from chain_of_command.graph.store import RunStore
from chain_of_command.mcp_server.server import (
    create_mcp_server,
    create_streamable_http_app,
    resolve_default_orchestrator,
)
from chain_of_command.observatory.app import create_observatory_app


def _add_runtime_flags(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--provider", default=None, help="LLM provider override")
    parser.add_argument("--model", default=None, help="LLM model override")
    parser.add_argument("--base-url", default=None, help="LLM endpoint base URL override")
    parser.add_argument("--profile", default=None, help="Execution profile (low_mem|slm|standard)")
    parser.add_argument(
        "--web-search",
        action="store_true",
        default=None,
        help="Opt-in web search/fetch tools (disabled by default)",
    )
    parser.add_argument("--workspace-root", default=None, help="Workspace security jail root")
    parser.add_argument("--data-dir", default=None, help="Persistent .coc data directory")


def build_parser() -> argparse.ArgumentParser:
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

    p_serve = sub.add_parser("serve", help="Start MCP server (stdio or Streamable HTTP)")
    p_serve.add_argument(
        "--transport",
        choices=("stdio", "http", "streamable-http"),
        default="stdio",
        help="MCP transport protocol",
    )
    p_serve.add_argument("--host", default="127.0.0.1", help="HTTP bind host")
    p_serve.add_argument("--port", type=int, default=8000, help="Streamable HTTP port")
    p_serve.add_argument(
        "--ui-port",
        type=int,
        default=None,
        help="Optional Observatory UI port sharing the same RunStore",
    )
    p_serve.add_argument(
        "--stateless",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Enable stateless Streamable HTTP compatibility (2026-07-28)",
    )
    p_serve.add_argument(
        "--allowed-host",
        action="append",
        dest="allowed_hosts",
        default=None,
        help="Explicit Host header allowlist for HTTP transport (repeatable)",
    )
    p_serve.add_argument(
        "--auth-token",
        default=None,
        help="Optional Bearer token protecting HTTP /mcp requests (or COC_HTTP_AUTH_TOKEN)",
    )
    _add_runtime_flags(p_serve)

    p_run = sub.add_parser("run", help="Run a single task directly from CLI")
    p_run.add_argument("prompt", help="Task prompt to execute")
    p_run.add_argument(
        "--baseline",
        action="store_true",
        help="Run the fair single-agent baseline instead of the multi-agent team",
    )
    p_run.add_argument(
        "--apply-patches",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Apply verified staged workspace edits to disk",
    )
    p_run.add_argument("--json", action="store_true", help="Emit structured JSON output")
    _add_runtime_flags(p_run)

    p_ui = sub.add_parser("ui", help="Start standalone read-only Observatory web UI")
    p_ui.add_argument("--host", default="127.0.0.1", help="UI bind host")
    p_ui.add_argument("--port", type=int, default=8765, help="UI listen port")
    p_ui.add_argument("--data-dir", default=None, help="Persistent .coc data directory")

    p_eval = sub.add_parser("eval", help="Run fault-injection and 5-world benchmark suites")
    p_eval.add_argument(
        "--fault-injection",
        action="store_true",
        help="Run the 4-case deterministic adversarial fault-injection suite",
    )
    p_eval.add_argument(
        "--worlds",
        action="store_true",
        help="Run the 5-world blind benchmark suite",
    )
    p_eval.add_argument(
        "--world",
        action="append",
        dest="world_ids",
        default=None,
        help="Filter specific world_id(s) when running --worlds",
    )
    p_eval.add_argument("--goliath-model", default=None, help="Optional Goliath baseline model")
    p_eval.add_argument("--goliath-provider", default=None, help="Optional Goliath provider")
    p_eval.add_argument("--goliath-base-url", default=None, help="Optional Goliath base URL")
    p_eval.add_argument("--judge-model", default=None, help="Optional blind A/B judge model")
    p_eval.add_argument("--judge-provider", default=None, help="Optional blind judge provider")
    p_eval.add_argument("--judge-base-url", default=None, help="Optional blind judge base URL")
    p_eval.add_argument("--output-dir", default=None, help="Directory for JSON/Markdown scorecards")
    p_eval.add_argument("--json", action="store_true", help="Emit JSON output")
    _add_runtime_flags(p_eval)

    return parser


def _resolve_cli_config(args: argparse.Namespace) -> Any:
    tool_args: dict[str, Any] = {
        "provider": getattr(args, "provider", None),
        "model": getattr(args, "model", None),
        "base_url": getattr(args, "base_url", None),
        "profile": getattr(args, "profile", None),
        "enable_web_search": getattr(args, "web_search", None),
        "workspace_root": getattr(args, "workspace_root", None),
        "data_dir": getattr(args, "data_dir", None),
    }
    return resolve_config(tool_args=tool_args)


async def _serve_async(args: argparse.Namespace) -> int:
    cfg = _resolve_cli_config(args)
    store = RunStore(cfg.data_dir / "coc.db")
    try:
        mcp, _state = create_mcp_server(cfg, store)
        tasks: list[asyncio.Task[Any]] = []

        if args.ui_port is not None:
            obs_app = create_observatory_app(store, comparator=SymmetricComparator())
            # In stdio mode, stdout carries MCP JSON-RPC frames — silence uvicorn stdout noise.
            is_stdio = args.transport == "stdio"
            ui_config = uvicorn.Config(
                obs_app,
                host=args.host,
                port=args.ui_port,
                log_level="warning" if is_stdio else "info",
                access_log=not is_stdio,
                log_config=None if is_stdio else uvicorn.config.LOGGING_CONFIG,
            )
            ui_server = uvicorn.Server(ui_config)
            tasks.append(asyncio.create_task(ui_server.serve(), name="coc-observatory"))

        if args.transport == "stdio":
            tasks.append(asyncio.create_task(mcp.run_stdio_async(), name="coc-mcp-stdio"))
        else:
            auth_token = args.auth_token or os.environ.get("COC_HTTP_AUTH_TOKEN") or None
            http_app = create_streamable_http_app(
                mcp,
                host=args.host,
                stateless_http=bool(args.stateless),
                allowed_hosts=args.allowed_hosts,
                bearer_token=auth_token,
            )
            mcp_config = uvicorn.Config(
                http_app,
                host=args.host,
                port=args.port,
                log_level="info",
            )
            mcp_server = uvicorn.Server(mcp_config)
            tasks.append(asyncio.create_task(mcp_server.serve(), name="coc-mcp-http"))

        done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for p in pending:
            p.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        for d in done:
            exc = d.exception()
            if exc is not None and not isinstance(exc, asyncio.CancelledError):
                raise exc
        return 0
    finally:
        store.close()


async def _run_async(args: argparse.Namespace) -> int:
    cfg = _resolve_cli_config(args)
    store = RunStore(cfg.data_dir / "coc.db")
    try:
        if args.baseline:
            runner = SingleAgentBaseline(cfg, store)
            res = await runner.run(
                args.prompt,
                workspace_path=cfg.workspace_root,
                apply_patches=bool(args.apply_patches),
            )
            if args.json:
                print(res.model_dump_json(indent=2))
            else:
                print(res.final_answer)
            return 0

        orchestrator = resolve_default_orchestrator(cfg, store)
        team_res = await orchestrator.run(
            args.prompt,
            workspace_path=cfg.workspace_root,
            apply_patches=bool(args.apply_patches),
            blind_output=True,
        )
        if args.json:
            print(team_res.model_dump_json(indent=2))
        else:
            print(team_res.final_answer)
        return 0
    finally:
        store.close()


async def _ui_async(args: argparse.Namespace) -> int:
    cfg = resolve_config(tool_args={"data_dir": args.data_dir})
    store = RunStore(cfg.data_dir / "coc.db")
    try:
        app = create_observatory_app(store, comparator=SymmetricComparator())
        server = uvicorn.Server(uvicorn.Config(app, host=args.host, port=args.port))
        await server.serve()
        return 0
    finally:
        store.close()


def _build_eval_subconfig(
    base_cfg: Any,
    *,
    provider: str | None,
    model: str | None,
    base_url: str | None,
) -> Any | None:
    if not model:
        return None
    target_provider = provider or base_cfg.endpoint.provider
    same_provider = target_provider == base_cfg.endpoint.provider
    effective_base_url = (
        base_url
        if base_url is not None
        else (base_cfg.endpoint.base_url if same_provider else None)
    )
    tool_args: dict[str, Any] = {
        "provider": target_provider,
        "model": model,
        "base_url": effective_base_url,
    }
    if same_provider and base_cfg.endpoint.api_key:
        tool_args["api_key"] = base_cfg.endpoint.api_key
    return resolve_config(tool_args=tool_args)


async def _eval_async(args: argparse.Namespace) -> int:
    from eval.fault_injection.suite import run_fault_injection_suite
    from eval.runner import format_eval_markdown, run_5_world_eval

    cfg = _resolve_cli_config(args)
    store = RunStore(cfg.data_dir / "coc.db")
    try:
        run_faults = bool(args.fault_injection) or not bool(args.worlds)
        run_worlds = bool(args.worlds)
        output: dict[str, Any] = {}
        exit_code = 0

        if run_faults:
            fault_report = await run_fault_injection_suite(store)
            output["fault_injection"] = fault_report.model_dump(mode="json")
            if not fault_report.passed:
                exit_code = 1
            if not args.json:
                print(
                    f"Fault Injection: {fault_report.caught_cases}/{fault_report.total_cases} caught | "
                    f"unsupported_leaked={fault_report.unsupported_leaked} | "
                    f"contradictions_leaked={fault_report.contradictions_leaked} | "
                    f"infinite_loops={fault_report.infinite_loops}"
                )

        if run_worlds:
            goliath_cfg = _build_eval_subconfig(
                cfg,
                provider=args.goliath_provider,
                model=args.goliath_model,
                base_url=args.goliath_base_url,
            )
            judge_cfg = _build_eval_subconfig(
                cfg,
                provider=args.judge_provider,
                model=args.judge_model,
                base_url=args.judge_base_url,
            )
            summary = await run_5_world_eval(
                store,
                team_config=cfg,
                goliath_config=goliath_cfg,
                judge_config=judge_cfg,
                world_ids=args.world_ids,
                output_dir=Path(args.output_dir) if args.output_dir else None,
            )
            output["worlds"] = summary.model_dump(mode="json")
            if not args.json:
                print(format_eval_markdown(summary))

        if args.json:
            print(json.dumps(output, indent=2))
        return exit_code
    finally:
        store.close()


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    if args.command is None:
        parser.print_help()
        return 0

    try:
        if args.command == "serve":
            return asyncio.run(_serve_async(args))
        if args.command == "run":
            return asyncio.run(_run_async(args))
        if args.command == "ui":
            return asyncio.run(_ui_async(args))
        if args.command == "eval":
            return asyncio.run(_eval_async(args))
    except KeyboardInterrupt:
        return 130
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
