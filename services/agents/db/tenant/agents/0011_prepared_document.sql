-- Documents read by document preparation (docprep), kept so a file is read once per tenant and not again after a restart or
-- deploy: the PDF of a ticket is read by several agent steps and every re-run. Only used when AGENT_BUILDER_PREPARED_CACHE is on.
-- Key: the file's content hash, the reader that took it (pdf, docx, ... see docprep reader_kind), the OCR setting and the reader
-- version (PREP_VERSION; a reader change makes old rows unused). document = the prepared document as JSON, zlib-compressed.
-- Rows not used for AGENT_BUILDER_PREPARED_CACHE_DAYS are deleted by the reaper.
CREATE TABLE IF NOT EXISTS agents.prepared_document (
    tenant_id     TEXT NOT NULL,
    content_hash  TEXT NOT NULL,
    reader        TEXT NOT NULL,
    ocr_tag       TEXT NOT NULL DEFAULT '',
    prep_version  INT NOT NULL,
    document      BYTEA NOT NULL,
    file_bytes    BIGINT NOT NULL DEFAULT 0,
    pages         INT NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, content_hash, reader, ocr_tag, prep_version)
);

CREATE INDEX IF NOT EXISTS prepared_document_last_used_idx ON agents.prepared_document (last_used_at);
