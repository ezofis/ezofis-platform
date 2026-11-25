-- PDF template library for the Document Generator block (Settings -> PDF Templates).
-- Run per tenant database. The API also creates it on first use (PdfTemplateService).
CREATE SCHEMA IF NOT EXISTS workflow;

CREATE TABLE IF NOT EXISTS workflow.pdf_templates (
    id uuid NOT NULL CONSTRAINT pk_pdf_templates PRIMARY KEY,
    tenant_id uuid NOT NULL,
    name varchar(150) NOT NULL,
    description text NULL,
    template_json text NOT NULL,
    page_count integer NOT NULL DEFAULT 1,
    element_count integer NOT NULL DEFAULT 0,
    created_at_utc timestamptz NOT NULL DEFAULT now(),
    created_by varchar(256) NULL,
    modified_at_utc timestamptz NOT NULL DEFAULT now(),
    modified_by varchar(256) NULL,
    is_deleted boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS ix_pdf_templates_tenant
    ON workflow.pdf_templates (tenant_id, is_deleted, modified_at_utc DESC);
