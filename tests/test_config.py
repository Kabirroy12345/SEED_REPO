from pathlib import Path

from chain_of_command.config import (
    detect_profile,
    resolve_config,
)


def test_byok_four_layer_precedence() -> None:
    env = {
        "COC_LLM_PROVIDER": "openai",
        "COC_LLM_MODEL": "gpt-4.1-mini",
        "OPENAI_API_KEY": "env-key",
        "COC_LLM_BASE_URL": "https://api.openai.com/v1",
        "COC_ENABLE_WEB_SEARCH": "false",
    }
    stored = {
        "provider": "anthropic",
        "model": "claude-sonnet-4-5",
        "api_key": "stored-key",
    }
    tool_args = {
        "model": "claude-opus-4-5",
        "enable_web_search": True,
        "workspace_path": "/tmp/coc_test_ws",
    }
    request_meta = {
        "X-LLM-API-Key": "header-key",
        "X-LLM-Model": None,  # None must NOT override tool_args!
    }

    cfg = resolve_config(
        env=env,
        stored=stored,
        tool_args=tool_args,
        request_meta=request_meta,
    )

    assert cfg.endpoint.provider == "anthropic"
    assert cfg.endpoint.model == "claude-opus-4-5"
    assert cfg.endpoint.api_key == "header-key"
    assert cfg.endpoint.base_url == "https://api.openai.com/v1"
    assert cfg.enable_web_search is True
    assert cfg.workspace_root == Path("/tmp/coc_test_ws")


def test_profile_auto_detection() -> None:
    assert detect_profile("http://127.0.0.1:11434/v1", "qwen2.5:7b-instruct") == "low_mem"
    assert detect_profile("http://localhost:8080/v1", "llama-3.1-8b") == "low_mem"
    assert (
        detect_profile("https://abc-xyz.trycloudflare.com/v1", "Qwen/Qwen2.5-7B-Instruct") == "slm"
    )
    assert (
        detect_profile("https://openrouter.ai/api/v1", "meta-llama/llama-3.1-8b-instruct") == "slm"
    )
    assert detect_profile("https://api.openai.com/v1", "gpt-4.1", provider="openai") == "standard"
    assert detect_profile(None, "claude-sonnet-4-5", provider="anthropic") == "standard"


def test_profile_parameter_tables_and_offline_defaults() -> None:
    low = resolve_config(
        env={
            "COC_LLM_PROVIDER": "ollama",
            "COC_LLM_MODEL": "qwen2.5:7b-instruct",
            "COC_LLM_BASE_URL": "http://127.0.0.1:11434/v1",
        }
    )
    assert low.profile.name == "low_mem"
    assert low.profile.concurrency == 1
    assert low.profile.max_llm_calls == 28
    assert low.profile.evse_top_k == 3
    assert low.profile.merged_blind_audit is True
    assert low.profile.enable_voting is False
    assert low.profile.enable_query_peer is False
    assert low.profile.sandbox_rss_limit_mb == 256
    assert low.profile.sandbox_vmem_limit_mb == 1536
    assert low.enable_web_search is False
    assert low.workspace_root is None

    slm = resolve_config(
        env={
            "COC_LLM_PROVIDER": "vllm",
            "COC_LLM_MODEL": "Qwen/Qwen2.5-7B-Instruct",
            "COC_LLM_BASE_URL": "https://demo.trycloudflare.com/v1",
        }
    )
    assert slm.profile.name == "slm"
    assert slm.profile.concurrency == 6
    assert slm.profile.enable_voting is True
    assert slm.profile.evse_top_k == 8
    assert slm.profile.merged_blind_audit is False
    assert slm.profile.enable_query_peer is True
    assert slm.profile.sandbox_rss_limit_mb == 512
    assert slm.profile.sandbox_vmem_limit_mb == 2048

    std = resolve_config(
        env={
            "COC_LLM_PROVIDER": "openai",
            "COC_LLM_MODEL": "gpt-4.1",
            "OPENAI_API_KEY": "sk-test",
        }
    )
    assert std.profile.name == "standard"
    assert std.profile.concurrency == 6
    assert std.profile.enable_voting is False
    assert std.profile.evse_top_k == 8
