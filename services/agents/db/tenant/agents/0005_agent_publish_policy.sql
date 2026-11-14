-- Per-agent publish thresholds managed by the client admin: {"min_critical_pass_rate": 0..1|null, "min_overall_match": 0..1|null,
-- "updated_by": ..., "updated_at": ...}. Empty = use the server defaults.
ALTER TABLE agents.agent ADD COLUMN IF NOT EXISTS publish_policy JSONB NOT NULL DEFAULT '{}'::jsonb;
