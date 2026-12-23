DO $$
DECLARE
  claim_owner oid := (SELECT proowner FROM pg_proc WHERE oid = 'public.ax_manager_claim_demo()'::regprocedure);
  table_owner oid := (SELECT relowner FROM pg_class WHERE oid = 'public.ax_manager_pr_demos'::regclass);
  role_name name := pg_get_userbyid(claim_owner);
BEGIN
  IF claim_owner <> table_owner OR pg_has_role('app_rls', claim_owner, 'MEMBER') THEN
    RAISE EXCEPTION 'PR demo claim requires a table owner separate from app_rls';
  END IF;

  EXECUTE format($policy$
    CREATE POLICY ax_demo_claim_select ON public.ax_manager_pr_demos FOR SELECT TO %I
    USING (nullif(current_setting('app.current_user_id', true), '') IS NULL
      AND job_id IS NOT NULL AND state = 'queued')
  $policy$, role_name);

  EXECUTE format($policy$
    CREATE POLICY ax_demo_claim_update ON public.ax_manager_pr_demos FOR UPDATE TO %I
    USING (nullif(current_setting('app.current_user_id', true), '') IS NULL
      AND job_id IS NOT NULL AND state = 'queued' AND ready_at <= now())
    WITH CHECK (nullif(current_setting('app.current_user_id', true), '') IS NULL
      AND job_id IS NOT NULL AND state = 'queued')
  $policy$, role_name);
END;
$$;
--> statement-breakpoint
ALTER TABLE public.ax_manager_pr_demos FORCE ROW LEVEL SECURITY;
