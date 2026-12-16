-- Audit & Logs: row-change triggers on the admin tables of a tenant DB (App and Sandbox).
-- Run after CreateAuditOutbox.sql. Safe to run more than once: the function is replaced, and a
-- trigger is created only on tables that do not have it yet (no DROP, so no long table lock).
--
-- Records before/after values of changed fields on users, roles, groups, permissions, workflows
-- and repositories. High-volume tables (workflow instances, documents, form entries) get no
-- trigger: those actions are recorded in code.
--
-- Who did it comes from session settings the API sets on tenant connections during a write
-- request: ezofis.user_id, ezofis.user_name, ezofis.user_email, ezofis.correlation_id. Without
-- them, the row's own CreatedBy (insert) or ModifiedBy (update that set it) names the person,
-- for writers that use their own connection. With neither (jobs, scripts) the row is recorded as
-- actor_type = system. Bulk copies (sandbox copy,
-- push to App) set ezofis.audit_off = '1' and record one event instead.
-- Secret columns (password, token, secret, api key, OTP, security stamp, salt, any hash) are never stored.

CREATE OR REPLACE FUNCTION activitylog.audit_row_change()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    old_row  jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
    new_row  jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
    row_now  jsonb := coalesce(new_row, old_row);
    changes  jsonb := '[]'::jsonb;
    k        text;
    actor    text  := nullif(current_setting('ezofis.user_id', true), '');
    who      text;
    tname    text;
    verb     text  := CASE TG_OP WHEN 'INSERT' THEN 'created' WHEN 'UPDATE' THEN 'updated' ELSE 'deleted' END;
BEGIN
    -- Bulk copies (SandboxSetupCopier, Go-live push, backfills) set ezofis.audit_off = '1'
    -- and record ONE business event instead of thousands of row changes.
    IF current_setting('ezofis.audit_off', true) = '1' THEN
        RETURN NULL;
    END IF;

    FOR k IN SELECT jsonb_object_keys(row_now) LOOP
        CONTINUE WHEN lower(k) ~ '(password|secret|token|apikey|api_key|otp|securitystamp|salt|hash)';
        -- Bookkeeping and screen preferences: not worth a record on their own.
        CONTINUE WHEN k IN ('ModifiedAtUtc', 'UpdatedAtUtc', 'ModifiedAt', 'UpdatedAt', 'RowVersion', 'xmin',
                            'ModifiedBy', 'UpdatedBy', 'UiPreference', 'SetupGuideSteps');
        IF TG_OP = 'UPDATE' AND (old_row -> k) IS NOT DISTINCT FROM (new_row -> k) THEN
            CONTINUE;
        END IF;
        -- Large values (workflow designs, form layouts) are noted as changed, not copied.
        IF length(coalesce((old_row -> k)::text, '')) > 1000 OR length(coalesce((new_row -> k)::text, '')) > 1000 THEN
            changes := changes || jsonb_build_array(jsonb_build_object('field', k, 'large', true));
            CONTINUE;
        END IF;
        changes := changes || jsonb_build_array(jsonb_build_object(
            'field', k,
            'old',   CASE WHEN old_row IS NULL THEN NULL ELSE old_row -> k END,
            'new',   CASE WHEN new_row IS NULL THEN NULL ELSE new_row -> k END));
    END LOOP;

    -- An UPDATE that changed only timestamps is not worth a record.
    IF TG_OP = 'UPDATE' AND jsonb_array_length(changes) = 0 THEN
        RETURN NULL;
    END IF;

    -- Code that writes with its own connection does not set ezofis.user_id: take the row's own
    -- CreatedBy / ModifiedBy (a user id) instead of recording the change as done by the system.
    IF actor IS NULL THEN
        who := CASE
            WHEN TG_OP = 'INSERT' THEN coalesce(new_row ->> 'CreatedBy', new_row ->> 'ModifiedBy')
            WHEN TG_OP = 'UPDATE' AND (old_row -> 'ModifiedAtUtc') IS DISTINCT FROM (new_row -> 'ModifiedAtUtc')
                THEN new_row ->> 'ModifiedBy'
        END;
        IF who ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           AND who <> '00000000-0000-0000-0000-000000000000' THEN
            actor := who;
        END IF;
    END IF;

    tname := coalesce(row_now ->> 'Name', row_now ->> 'DisplayName', row_now ->> 'Title',
                      nullif(trim(concat_ws(' ', row_now ->> 'FirstName', row_now ->> 'LastName')), ''),
                      row_now ->> 'Email', row_now ->> 'LoginName');

    INSERT INTO activitylog."AuditOutbox" ("Kind", "Payload")
    VALUES ('event', jsonb_build_object(
        'source',         'trigger',
        'created_at',     clock_timestamp(),
        'category',       TG_ARGV[0],
        'action',         TG_ARGV[1] || '.' || verb,
        'title',          initcap(replace(TG_ARGV[1], '_', ' ')) || ' ' || verb || coalesce(': ' || tname, ''),
        'actor_type',     CASE WHEN actor IS NULL THEN 'system' ELSE 'user' END,
        'actor_id',       actor,
        'actor_name',     nullif(current_setting('ezofis.user_name', true), ''),
        'actor_email',    nullif(current_setting('ezofis.user_email', true), ''),
        'correlation_id', nullif(current_setting('ezofis.correlation_id', true), ''),
        'target_type',    TG_ARGV[1],
        'target_id',      coalesce(row_now ->> 'Id', row_now ->> 'id'),
        'target_name',    tname,
        'table',          TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME,
        'changes',        changes,
        -- Who/what the row links to, even when that did not change (a role change keeps the user's id),
        -- so Audit & Logs can name them: "UAT Tester: TenantUser -> FTL User".
        'context',        nullif(jsonb_strip_nulls(jsonb_build_object(
                              'RoleId',       row_now ->> 'RoleId',
                              'UserId',       row_now ->> 'UserId',
                              'GroupId',      row_now ->> 'GroupId',
                              'WorkflowId',   row_now ->> 'WorkflowId',
                              'RepositoryId', row_now ->> 'RepositoryId',
                              'MenuId',       row_now ->> 'MenuId')), '{}'::jsonb)));
    RETURN NULL;
END $$;

-- Attach to the audited tables that exist in this tenant DB (missing ones are skipped).
DO $$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT * FROM (VALUES
            ('users',      'Users',               'users',    'user'),
            ('users',      'Roles',               'access',   'role'),
            ('users',      'Groups',              'access',   'group'),
            ('users',      'UserGroups',          'access',   'group_member'),
            ('users',      'UserRoles',           'access',   'user_role'),
            ('users',      'RolePermissions',     'access',   'role_permission'),
            ('users',      'RoleMenus',           'access',   'role_menu'),
            ('users',      'RoleCategoryActions', 'access',   'role_action'),
            ('workflow',   'Workflows',           'workflow', 'workflow'),
            ('workflow',   'WorkflowSecurity',    'access',   'workflow_security'),
            ('workflow',   'WorkflowUsers',       'access',   'workflow_user'),
            ('repository', 'Repositories',        'data',     'repository'),
            ('repository', 'RepositoryFields',    'data',     'repository_field')
        ) AS t(sch, tbl, category, target)
    LOOP
        CONTINUE WHEN to_regclass(format('%I.%I', r.sch, r.tbl)) IS NULL;
        CONTINUE WHEN EXISTS (
            SELECT 1 FROM pg_trigger
            WHERE tgname = 'trg_audit_row_change'
              AND tgrelid = to_regclass(format('%I.%I', r.sch, r.tbl)));
        EXECUTE format(
            'CREATE TRIGGER trg_audit_row_change AFTER INSERT OR UPDATE OR DELETE ON %I.%I '
            'FOR EACH ROW EXECUTE FUNCTION activitylog.audit_row_change(%L, %L)',
            r.sch, r.tbl, r.category, r.target);
    END LOOP;
END $$;
