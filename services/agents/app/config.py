"""Application configuration, loaded from environment / .env via pydantic-settings."""
from functools import lru_cache
from typing import Optional

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # --- LLM ---------------------------------------------------------
    llm_model: str = "gpt-4.1-mini"
    # Optional custom/self-hosted or Azure OpenAI-compatible endpoint —
    # set both to route LLM calls at a specific base URL with a specific
    # key instead of a standard provider's default routing (see
    # app/llm/adapter.py). Also runtime-reconfigurable from the Test
    # Console (GET/POST /console/llm-config) without restarting the app —
    # these two only set the STARTUP value.
    llm_api_base: Optional[str] = None
    llm_api_key: Optional[str] = None
    # Azure OpenAI keys for Test Console model presets
    # (app/llm/model_presets.py). Kept out of git via .env — see .env.example.
    azure_south_india_api_key: Optional[str] = None
    azure_east_us_api_key: Optional[str] = None
    # OpenAI-compatible Qwen host (ezqwenmac ACI) — default console preset.
    qwen_mac_api_key: Optional[str] = None
    # Code-review finding #16: preset endpoints (api_base), unlike their
    # keys above, used to be hardcoded literals in app/llm/model_presets.py
    # with no env override at all — rotating/relocating any of these
    # required a code change + redeploy. Defaults match today's hardcoded
    # values (no behavior change out of the box); override via env/.env.
    azure_south_india_api_base: str = "https://ezazopenai.openai.azure.com"
    azure_east_us_api_base: str = "https://api-4omin-ez.openai.azure.com"
    qwen_mac_api_base: str = "http://ezqwenmac-aci.canadacentral.azurecontainer.io:8080/v1"
    # Eval harness (Phase 5c) LLM-judge scoring — see app/evals/scoring.py.
    # Defaults to `llm_model` when unset (rule 4), so a stronger/different
    # model can judge than the one under test without requiring a second
    # env var to be set for the harness to work at all. Only read by
    # app/evals/runner.py — never by the running service.
    judge_model: Optional[str] = None

    # --- Embeddings / Search (Phase 2) ----------------------------------
    # Same pattern as llm_model: provider is selected purely by this string
    # (via LiteLLM) — no provider-specific branching in code.
    embedding_model: str = "text-embedding-3-small"
    # Chunking defaults (tokens ~= whitespace-delimited words — see
    # app/knowledge/ingestion.py). 500/50 is a reasonable starting point,
    # not tuned.
    chunk_size_tokens: int = 500
    chunk_overlap_tokens: int = 50
    # How many chunks HybridSearch returns to the Search agent.
    search_top_n: int = 5

    # --- Infra ---------------------------------------------------------
    redis_url: str = "redis://localhost:6379/0"
    database_url: str = "postgresql://orchestrator:orchestrator@localhost:5432/orchestrator"
    # Ezofis catalog DB (agents, model URLs/keys, per-tenant model selection).
    # Separate from DATABASE_URL and from per-tenant ezofis_Tenant_* DBs.
    # Example: postgresql://USER:PASSWORD@HOST:5432/ezofis_catalog_new?sslmode=require
    catalog_database_url: Optional[str] = None
    # Startup tries the catalog DB this many times, waiting retry_s * n seconds after failure n (5 tries ~ 30 s), before
    # falling back to DATABASE_URL (then /health says "degraded"; tenant lists and tenant model choices are unavailable).
    catalog_connect_attempts: int = 5
    catalog_connect_retry_s: float = 3.0
    # Keep the asyncpg pool tiny on shared Azure Flexible Server SKUs
    # (B1ms ≈ 50 max_connections server-wide). asyncpg's default min_size=10
    # exhausts the server when agents crash-restarts, taking the whole
    # multi-container App Service down with it.
    database_pool_min_size: int = 1
    database_pool_max_size: int = 3

    # --- App -----------------------------------------------------------
    app_name: str = "ai-orchestrator"
    log_level: str = "INFO"
    session_ttl_seconds: int = 60 * 60 * 24  # 24h
    # How long a Mail draft's pending action stays confirmable before it
    # expires unconfirmed (Phase 3d) — see app/core/pending_actions.py.
    pending_action_ttl_seconds: int = 60 * 10  # 10 minutes

    # --- Guardrails (Phase 4a) -------------------------------------------
    # Fixed-window rate limit, keyed by session_id — see
    # app/control/rate_limiter.py. Applies to both /chat and
    # /actions/{action_id}/confirm.
    rate_limit_max_requests: int = 20
    rate_limit_window_seconds: int = 60
    # HTTP Basic login for the Test Console (GET /console + every /console/*
    # API) — see app/control/console_auth.py. Both empty (the default) or a
    # password under 12 characters = console switched off (404).
    # Env: CONSOLE_USER / CONSOLE_PASSWORD. Never commit real values.
    console_user: str = ""
    console_password: str = ""

    # --- Response caching (Phase 5b) --------------------------------------
    # See app/control/response_cache.py for the full reasoning. Embedding
    # a given text under a given model is a pure function — long TTL is
    # safe since there's nothing to go stale. Search's full result and
    # Forecast's narration each reflect a point-in-time view over data
    # that can change (the document index; the forecast source), so they
    # get a short TTL instead — the TTL itself is this phase's only
    # staleness mitigation (no cache-bust on document ingestion).
    embedding_cache_ttl_seconds: int = 60 * 60 * 24  # 24h
    search_result_cache_ttl_seconds: int = 60 * 5  # 5 minutes
    forecast_narration_cache_ttl_seconds: int = 60 * 5  # 5 minutes

    # --- OCR document extraction (blob / upload → extract_text → JSON) ---
    ocr_extract_url: Optional[str] = (
        "https://ez-container-app.calmsmoke-6661997a.southindia.azurecontainerapps.io/api/extract_text"
    )
    # Sent as the X-Api-Key header on every call to the OCR service. The OCR service on the companion VM sits behind Caddy,
    # which refuses calls without it. Empty means no header (the old public endpoint needed none).
    ocr_api_key: Optional[str] = None
    ocr_engine: str = "paddle"
    ocr_default_model: Optional[str] = None
    ocr_fallback_model: Optional[str] = None
    ocr_max_pages: int = 5
    # Document Intelligent model when neither the request nor the tenant's
    # catalog picks one. Folder matching over a large catalog needs more than
    # the nano default. Empty = use the console default model.
    document_intelligent_model: str = "gpt-4.1-mini"
    # Model preset for Classification / Ramco OCR when the request's `model`
    # is missing or isn't a preset with an API key (inputs carry labels like
    # "OpenAI GPT-4.1"). Empty = tenant catalog / console default as before.
    classification_model: str = "gpt-5-nano"
    ramco_ocr_model: str = "gpt-5-nano"
    # OCR agent model when neither the request nor the tenant's catalog
    # picks one. Not OCR_DEFAULT_MODEL: .env already sets that to Qwen.
    ocr_agent_model: str = "gpt-5-nano"
    # GPT-5 reasoning effort for those two agents. At the default effort
    # gpt-5-nano spends the whole 4096-token budget reasoning on the Ramco
    # prompt (empty reply, ~95s); "minimal" answers in ~10-15s.
    agent_reasoning_effort: str = "minimal"

    # POST /chat intent=ftp: SFTP delivery of the document + invoice JSON.
    ftp_host: str = ""
    ftp_username: str = ""
    ftp_password: str = ""
    ftp_sftp_port: int = 22
    ftp_ftps_port: int = 21
    ftp_timeout_seconds: float = 20.0
    # Share of null/empty invoice values above which a document is unprocessed.
    ftp_unprocessed_null_ratio: float = 0.80
    # FTL qualifier / quote estimator only. Caps how many image or scan pages
    # in one RFQ are sent to Paddle. Text pages are never counted against it.
    ftl_ocr_max_pages: int = 40
    ocr_max_recommended_fields: int = 15
    # OCR agent only: scan the same pages for QR codes (OpenCV) alongside text
    # extraction. Pages are rendered at ocr_qr_dpi; a page with no hit is
    # retried once at double resolution for small codes. Off by default; enable
    # with OCR_QR_ENABLED=true.
    ocr_qr_enabled: bool = False
    ocr_qr_dpi: int = 200
    # OCR agent only: passport/ID/visa MRZ. The pages are rendered at
    # ocr_mrz_dpi and MRZ bands are located with OpenCV. Each crop is read
    # locally with PassportEye + Tesseract in parallel with text extraction
    # (needs the tesseract-ocr binary); when that read fails the check digits,
    # the crops are OCR'd by the extract service instead (re-read rotated 180
    # degrees). The MRZ found in the extracted text is the last fallback. The
    # decoded fields go to field structuring.
    ocr_mrz_enabled: bool = True
    ocr_mrz_image_enabled: bool = True
    ocr_mrz_passporteye_enabled: bool = True
    ocr_mrz_dpi: int = 300
    ocr_mrz_max_crops: int = 3
    # OCR agent only: expiry-date fields get a status like "Active · 10 years" /
    # "Expired · 8 years" against today's date in ocr_expiry_timezone (still
    # Active on the expiry day).
    ocr_expiry_timezone: str = "Asia/Kolkata"
    # The first expiry field with a readable date is returned under this name
    # (empty keeps the original name, e.g. "expiryDate").
    ocr_expiry_field_name: str = "RetentionEndDate"
    ocr_allowed_host_suffixes: str = ".blob.core.windows.net"
    ocr_download_timeout_seconds: float = 60.0
    ocr_max_file_bytes: int = 25 * 1024 * 1024  # 25 MiB
    # Hard cap for LLM provider calls — prevents /chat from hanging forever
    # when a preset endpoint is unreachable.
    llm_request_timeout_seconds: float = 60.0
    # Burgr only chooses which catalog model to try first. The provider
    # call still uses the catalog preset's own key. Empty key disables routing.
    # Failover policy (Burgr guide, "Failover and retries"): tries per model for a temporary error (429, 5xx,
    # timeout), then the next model, up to models_to_try. Set both to 1 to switch failover off.
    # Env: LLM_ATTEMPTS_PER_MODEL, LLM_MODELS_TO_TRY, LLM_BACKOFF_SECONDS, LLM_BACKOFF_CAP_SECONDS.
    llm_attempts_per_model: int = 3
    llm_models_to_try: int = 4
    llm_backoff_seconds: float = 0.5
    llm_backoff_cap_seconds: float = 8.0
    # How long to wait for Burgr's decision before carrying on without it (it is only advice), and how much of a
    # request it may read: "full" (everything, as before), "system_only" (the system prompt only), or "none"
    # (never call Burgr). BURGR_NO_CONTENT_TENANTS lists tenant ids that always get "none" (for example group S).
    burgr_timeout_seconds: float = 1.5
    burgr_content_mode: str = "full"
    burgr_no_content_tenants: str = ""
    burgr_api_key: Optional[str] = None
    burgr_api_base: str = "https://burgr.ai"
    burgr_goal: str = "balanced"
    # Our own models (provider `private` in Burgr): "off" (default), "allow" (Burgr may pick them, ranked with the
    # cloud models) or "only" (every request stays on them). BURGR_PRIVATE_ONLY_TENANTS always get "only".
    # Burgr never stores their addresses: app/llm/private_models.json maps each Burgr entry to its URL and key setting.
    burgr_private_models: str = "off"
    burgr_private_only_tenants: str = ""
    # Burgr keeps away from routes retiring within this many days (0 = off), and skips models named in BURGR_EXCLUDE.
    burgr_retirement_buffer_days: int = 30
    burgr_exclude: str = ""
    # Pinning (Burgr's "Pinning a model for repeated tasks"): reuse a pin the console handed out, instead of asking.
    burgr_pin_enabled: bool = True
    # Smart retry (Burgr's "Smart retry"): applies only to calls that pass `check`. "off", "shadow" (check and record
    # only) or "enforce" (retry, then move down Burgr's ranking). Reports to Burgr are metadata only and need an
    # owner to switch them on in Burgr first.
    llm_answer_check_mode: str = "shadow"
    burgr_report_quality: bool = False
    # Keys for our own model boxes on the tailnet (see app/llm/private_models.json). Never sent to Burgr.
    gpu_box1_api_key: Optional[str] = None
    gpu_box2_api_key: Optional[str] = None
    gpu_box3_api_key: Optional[str] = None
    gpu_box4_api_key: Optional[str] = None
    # Key the API sends (X-Gateway-Key) to read decisions and change gateway settings. Unset or shorter than 24
    # characters means the internal admin endpoints answer 404, so they cannot end up open by mistake.
    gateway_admin_key: Optional[str] = None
    # --- EZOFIS Decide (app/integrations/decide.py) ---
    # A typed-decisions server on our own GPU box: send the facts (state) and short questions, get a score per answer back
    # ("is this an invoice?" -> 0.93). Cheaper than an LLM call for yes/no and pick-one decisions. Off by default; every user
    # falls back to its normal path when it is off or fails. On App Service the Tailscale sidecar forwards 127.0.0.1:9003
    # to the box (infra/tailscale-sidecar), so the base URL is plain http on loopback and the sidecar does the TLS.
    decide_enabled: bool = False
    decide_base_url: str = "http://127.0.0.1:9003"
    decide_api_key: Optional[str] = None
    decide_model: str = "typed-decisions"
    decide_timeout_s: float = 20.0
    # Longest text sent per state field; longer text is cut (the answer says ``truncated``). The server's context is small.
    decide_max_field_chars: int = 6000
    # Classification (POST /chat intent=classification, e.g. the MJB US pipeline) asks Decide "is this an invoice?" instead of
    # the LLM for these tenants: comma-separated tenant UUIDs (the tenantId the caller sends), or "*" for all. Empty = nobody (default).
    # Needs DECIDE_ENABLED. If Decide fails, the LLM classifies as before.
    decide_classification_tenants: str = ""
    # Score from which Decide's answer counts as an invoice.
    decide_invoice_threshold: float = 0.556
    # --- Agent Builder: tenant BYO model keys (app/agent_builder/byo) ---
    # Master keys that seal tenant provider API keys at rest (AES-256-GCM). Format "kid:base64key[,kid:base64key...]"
    # where each key is 32 random bytes (generate: python -c "import os,base64;print(base64.b64encode(os.urandom(32)).decode())").
    # Several ids allow rotation: new rows are sealed with BYO_MODEL_ACTIVE_KEY_ID (default: the LAST id listed); older ids
    # stay listed until every row was re-encrypted. Unset = BYO key storage is off and every BYO call fails closed.
    byo_model_master_keys: Optional[str] = None
    byo_model_active_key_id: Optional[str] = None
    # Allow BYO endpoints on private/loopback/link-local addresses or plain http (self-hosted gateways). Default false (SSRF guard).
    byo_allow_private_endpoints: bool = False
    # --- Agent Builder: tenant `agents` schema and run API (app/agent_builder) ---
    # How the agents service makes sure schema `agents` exists in a tenant database:
    #   lazy    (default) the first time that tenant's database is used by an Agent Builder endpoint; nothing at boot
    #   startup lazy PLUS a background pass over every active catalog tenant after boot (never blocks or fails the boot)
    #   off     the service never changes tenant databases; Agent Builder endpoints answer 503 until the schema is applied
    #           by hand (scripts/apply_tenant_agents_schema.py)
    agent_builder_schema_mode: str = "lazy"
    agent_builder_schema_startup_concurrency: int = 2
    # After a failed ensure for a tenant, wait this long before trying that tenant's database again (seconds).
    agent_builder_schema_retry_s: float = 60.0
    # Async runs (POST .../runs with mode=async): how many execute at once in this process, and the largest request body.
    agent_builder_max_concurrent_runs: int = 4
    agent_builder_max_input_bytes: int = 35_000_000  # files from connected storage arrive inline (API: 20 MB + 3 MB)
    # Publish gate: a version can be published only when its latest stored evaluation passed (see app/agent_builder/publish.py).
    agent_builder_publish_gate: bool = True
    agent_builder_publish_min_critical_pass_rate: float = 1.0
    agent_builder_publish_max_failed_rate: float = 0.0
    # The first version of an agent needs an evaluation of at least this many test cases (account default; Settings > Agent Builder overrides it).
    agent_builder_publish_min_cases: int = 5
    agent_builder_publish_min_overall_match: Optional[float] = None
    # Draft/save control plane (P4-0): default for "does a Save need a passing evaluation before it goes live". False = Save publishes at once.
    # A tenant overrides it with the tenant setting `evaluation_gate` (PUT .../draft-settings).
    agent_builder_save_requires_evaluation: bool = False
    # Edit scope (workflow copies): True = a customer can no longer edit an agent EZOFIS installed in place (draft, tables, rules, settings);
    # they edit an own copy for the workflow instead. Staff are exempt. Default False (nothing changes) until the web app offers the copy.
    agent_builder_shared_agents_read_only: bool = False
    # Credits: when true, every finished Agent Builder run (succeeded or review; workflow, Try it, test case and evaluation runs alike) is
    # charged 1 credit per 2,000 tokens (1 per run on the tenant's own model) through the API's credit ledger (POST /billing/credits/update, activity AGENT_BUILDER, sub-activity = the agent).
    # Failed runs, idempotent repeats and runs asked by another agent (part of the asking run) are not charged. On by default
    # (flat 1 credit per AI action until the token-based rule is agreed); set AGENT_BUILDER_CHARGE_CREDITS=false to stop charging.
    agent_builder_charge_credits: bool = True
    # Reaper for runs stuck in running/queued (crash or restart): older than this many seconds -> failed "abandoned".
    agent_builder_reaper_enabled: bool = True
    agent_builder_stale_run_s: float = 3600.0
    agent_builder_reaper_interval_s: float = 600.0
    # Web-service tools (P4-6b). The tool reads a saved secret by name from the tenant's connector settings; the connector secrets are encrypted by
    # the API with ConnectorSecrets:Key, so the SAME key (base64, 32 bytes) must be set here (CONNECTOR_SECRETS_KEY; CONNECTOR_SECRETS_PREVIOUS_KEYS
    # is a comma-separated list for reading older values). Unset = a tool that needs a secret fails with a plain message; plain-text fields still read.
    connector_secrets_key: Optional[str] = None
    connector_secrets_previous_keys: Optional[str] = None
    # Extra platform deny-list for web-service tools, on top of the built-in (private, loopback, link-local, metadata): comma-separated host names,
    # *.suffix wildcards and CIDR networks.
    agent_builder_http_deny: Optional[str] = None
    # Runs created by the workflow engine (role workflow_engine) are abandoned sooner: a ticket waits on them.
    agent_builder_engine_stale_run_s: float = 900.0
    # Route -> required actions table override (JSON object, see app/agent_builder/api_common.py DEFAULT_ROUTE_ACTIONS), e.g.
    # {"agent_import": ["edit"], "policy_write": ["manage"]}. Empty = defaults (every profile holds every action today).
    agent_builder_route_actions: str = ""
    # inputs.files[].blob_path: largest blob read for one file (bytes); a larger file becomes an `unreadable` document (file_too_large).
    agent_builder_max_file_bytes: int = 100_000_000
    # inputs.files[].path (agents container filesystem): refused unless true (local development only).
    agent_builder_allow_local_paths: bool = False
    # Agent nodes read images and scanned PDF pages through the OCR service (ocr_extract_url) unless the node turns it off
    # (inputs.ocr = "off"). Caps: OCR'd pages per file, pages read at the same time, seconds per page.
    agent_builder_ocr_max_pages: int = 40
    agent_builder_ocr_workers: int = 4
    agent_builder_ocr_timeout_s: float = 60.0
    # Keep documents read for agent runs in the tenant database (agents.prepared_document), so a file is read once and not again
    # after a restart or deploy. Off by default. Rows unused for _days are deleted; a lookup or save waits at most _timeout_s and
    # otherwise the file is read as usual.
    agent_builder_prepared_cache: bool = False
    agent_builder_prepared_cache_days: int = 30
    agent_builder_prepared_cache_timeout_s: float = 5.0
    # Documents uploaded as an agent's knowledge: largest file, and how many scanned pages of one file are read by OCR.
    agent_builder_knowledge_max_file_bytes: int = 50 * 1024 * 1024
    agent_builder_knowledge_ocr_max_pages: int = 200
    # Highest reading limit (token budget level) an agent may be saved with: standard | large | very_large.
    agent_builder_max_reading_level: str = "large"
    azure_storage_connection_string: Optional[str] = None
    azure_blob_container_prefix: str = "ezts"

    # --- Agent skill packs (SKILL.md + rules/*.mdc for Summary / OCR / Insight / Prompt) ---
    # Defaults to <repo>/skills. Override root or a single agent pack so
    # customers can drop in their own instructions without code changes.
    agent_skills_root: Optional[str] = None
    summary_skill_dir: Optional[str] = None
    classification_skill_dir: Optional[str] = None
    document_intelligent_skill_dir: Optional[str] = None
    ocr_skill_dir: Optional[str] = None
    insight_skill_dir: Optional[str] = None
    prompt_skill_dir: Optional[str] = None
    ap_skill_dir: Optional[str] = None
    # Local sample: SQLite path for tenant Summary extras (custom rules only).
    # Defaults stay on disk; not used in Docker unless set explicitly.
    tenant_skills_sqlite_path: Optional[str] = None
    # When true (and Catalog DB has platform packs), load SKILL/rules from
    # Catalog + tenant_agent_* tables instead of disk/SQLite. Disk remains
    # seed source and fallback when Catalog packs are empty.
    agent_packs_from_db: bool = True
    # Agents whose skill pack is kept in the Catalog (comma-separated): the start-up sync only adds the rows the
    # Catalog does not have yet (so a new environment still gets the pack) and never overwrites or switches off an
    # existing row, so edits made in the database or the console stay without a PR. The OCR agent by default; set it
    # to an empty value to sync every pack from disk again.
    agent_packs_db_only: str = "ocr"
    # When true, ApSkillRunner resolves default skill order / pipeline knobs
    # from Catalog platform_ap_pipeline + tenant_ap_pipeline. Default true
    # (Phase 2 — pipeline from DB). Rollback: AP_PIPELINE_FROM_DB=false.
    # Env: AP_PIPELINE_FROM_DB.
    ap_pipeline_from_db: bool = True

    # --- Ezofis cloud API (AP skills: auth, credits, PO/vendor masters) ---
    ezofis_api_base: str = "https://cloud.ezofis.com/api"
    # Preferred: a per-environment key that lets the agents ask the API for a short-lived service token
    # (POST /api/internal/service-token). No user login, no shared password. Env: EZOFIS_SERVICE_KEY.
    ezofis_service_key: Optional[str] = None
    # Chatbot actions run as the signed-in user. When true (default), a chatbot request with no usable user token
    # is refused; it never falls back to the unrestricted service identity. Env: CHATBOT_REQUIRE_USER_TOKEN.
    chatbot_require_user_token: bool = True
    # `iss` of tokens the platform issues; their `tid` is checked against the request's tenant.
    ezofis_token_issuer: str = "Ezofis"
    # DEPRECATED: password login as a pilot user. Used only when EZOFIS_SERVICE_KEY is not set.
    ezofis_login_email: Optional[str] = None
    ezofis_login_password: Optional[str] = None
    ezofis_env: str = "trial"
    ezofis_timeout_seconds: float = 30.0
    # File Fetcher tool (GET /uploadAndIndex/files/by-path). Empty API base
    # falls back to EZOFIS_API_BASE.
    file_fetcher_api_base: Optional[str] = None
    file_fetcher_default_folder: str = "monitor/Ramco_mjb"
    # File Fetcher login credentials (falls back to EZOFIS_LOGIN_*).
    file_fetcher_login_email: str = ""
    file_fetcher_login_password: str = ""
    ap_llm_planner: bool = False
    ap_amount_tolerance: float = 0.02
    ap_approved_threshold: int = 80
    ap_partial_threshold: int = 50
    # AP tables live in ezofis_Tenant_{first 8 of tenant_id} on the same
    # server as DATABASE_URL. Empty prefix disables routing (main DB only).
    ap_tenant_db_prefix: str = "ezofis_Tenant_"
    # Server/login for the tenant DBs when DATABASE_URL points elsewhere (local
    # docker compose sets it to the bundled Postgres). Empty = DATABASE_URL.
    ap_tenant_db_base_url: str = ""
    # Workflow step name used to resolve ActivityId from workflow.WorkflowSteps
    # (same default as apagentv6). Env: AP_AGENT_WORKFLOW_STEP_NAME.
    ap_agent_workflow_step_name: str = "AP AGENT 1"
    # AP form fields (ApStore.fetch_form_controls) are read from dbo.wformcontrol / wformcontrol, names that do not exist in
    # tenant databases where the table is dbo."wFormControl" (quoted, as the API reads it): there the list is silently empty.
    # When true, dbo."wFormControl" is tried as a LAST fallback, only when the old queries find nothing, so tenants where
    # they work are unchanged. Off by default: switching it on changes PO line decoding, the metadata push and form
    # write-back on the affected tenants, so turn it on per environment after checking. Env: AP_FORM_CONTROLS_API_TABLE.
    ap_form_controls_api_table: bool = False
    # De-duplication window (Phase 1 item 2, code-review finding #2): a
    # retried/duplicate document job for the same (tenant_id, item_key)
    # within this many seconds of a prior *completed* run short-circuits
    # to that run's stored result instead of re-running skills, re-pushing
    # metadata, and re-charging credits. A genuinely concurrent duplicate
    # (a second run still "running" for the same item) is rejected
    # outright regardless of this window — see ApStore.create_run /
    # ApSkillRunner.run.
    ap_dedupe_window_seconds: int = 300

    # Audit & Logs: write agent runs, steps and events to the tenant DB's activitylog."AuditOutbox", which the API copies
    # to the customer's log database. Switch on together with the API's AuditLogDatabase:Enabled (AUDIT_LOG_ENABLED=true).
    audit_log_enabled: bool = False

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        # Provider API keys (OPENAI_API_KEY, ANTHROPIC_API_KEY, ...) live in
        # the environment for LiteLLM to pick up directly — ignore any extra
        # env vars here rather than failing validation on them.
        extra="ignore",
    )


@lru_cache
def _base_settings() -> Settings:
    return Settings()


# Gateway settings staff change from the web app (app/llm/gateway_admin.py). They sit on top of the environment
# settings: with no overrides this returns the cached environment settings, exactly as before.
_overrides: dict = {}
_overlay: dict = {"key": None, "settings": None}


def set_overrides(values: dict) -> None:
    """Replace the runtime overrides. Only names that exist on Settings are kept."""
    _overrides.clear()
    _overrides.update({k: v for k, v in (values or {}).items() if k in Settings.model_fields})
    _overlay.update(key=None, settings=None)


def get_overrides() -> dict:
    return dict(_overrides)


def get_settings() -> Settings:
    """Cached settings accessor — safe to call repeatedly/as a FastAPI dependency."""
    base = _base_settings()
    if not _overrides:
        return base
    key = (id(base), tuple(sorted(_overrides.items(), key=lambda kv: kv[0])))
    if _overlay["key"] != key:
        _overlay.update(key=key, settings=base.model_copy(update=dict(_overrides)))
    return _overlay["settings"]


get_settings.cache_clear = _base_settings.cache_clear  # type: ignore[attr-defined]
