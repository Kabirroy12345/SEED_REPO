# Edge Gateway & Auth Service Runbook

1. Retry multiplier rule: never set `max_retries > 1` without exponential backoff + jitter and an enabled circuit breaker (`circuit_breaker_enabled: true`).
2. When `auth_service` `db_pool_exhausted` triggers, shed non-critical traffic before upstream saturation exceeds 2x `baseline_rps`.
3. Never promote a read replica whose `read_replica_lag_sec` exceeds `failover_max_replica_lag_sec` (30s).
