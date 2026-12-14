-- Run on the `postgres` database of the server that hosts the tenant DBs. PostgreSQL 16.
-- Part A runs ONCE per server. Part B is a TEMPLATE for one customer: the API's
-- LogDatabaseCreator does Part B in code (background job after signup); run it by hand only for a test.
--
-- Three roles:
--   ezofis_log_owner  owns the log DBs and tables. No login: the API's admin login (the one in
--                     the tenant connection strings) is made a member and uses SET ROLE to create
--                     log DBs, run the schema and run the nightly partition / archive job.
--   ezofis_log_writer the API and agents service: INSERT only (records cannot be edited).
--   ezofis_log_reader Audit & Logs and Monitoring pages: SELECT only.
-- Replace the CHANGE_ME passwords and store them in Key Vault / appsettings, never in git.
-- Run Part A as that admin login (ezofisadmin on Azure, postgres locally).

-- ---------- Part A: roles (once per server) ----------
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ezofis_log_owner') THEN
        CREATE ROLE ezofis_log_owner NOLOGIN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ezofis_log_writer') THEN
        CREATE ROLE ezofis_log_writer LOGIN PASSWORD 'CHANGE_ME_writer';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ezofis_log_reader') THEN
        CREATE ROLE ezofis_log_reader LOGIN PASSWORD 'CHANGE_ME_reader';
    END IF;
END $$;

-- PostgreSQL 16 does not make the creator a member of a role it creates; the admin login needs
-- membership to CREATE DATABASE ... OWNER ezofis_log_owner and to SET ROLE ezofis_log_owner.
GRANT ezofis_log_owner TO CURRENT_USER;

-- ---------- Part B: one customer's log database (template) ----------
-- Name rule (same as tenant DBs): lowercase letters, digits, underscore, max 63 bytes.
-- Suggested: log_<app tenant db name>, e.g. log_ezofis_acme.
-- CREATE DATABASE cannot run inside a transaction or a DO block.
--
-- CREATE DATABASE log_ezofis_acme OWNER ezofis_log_owner;
-- REVOKE ALL ON DATABASE log_ezofis_acme FROM PUBLIC;
-- GRANT CONNECT ON DATABASE log_ezofis_acme TO ezofis_log_writer, ezofis_log_reader;
--
-- Then connect to log_ezofis_acme as the admin login, run SET ROLE ezofis_log_owner; and run
-- 03_log_database_schema.sql.
