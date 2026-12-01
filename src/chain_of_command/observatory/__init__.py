"""Lane 3 (Tejas): Read-only Starlette/SSE backend and 5-view Observatory web UI."""

from chain_of_command.observatory.app import STATIC_DIR, create_observatory_app

__all__ = ["STATIC_DIR", "create_observatory_app"]
