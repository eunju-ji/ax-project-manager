-- Whether every collection registration of a team finished its first backfill.
-- Registrations are private; a team member learns only this single boolean.
CREATE FUNCTION public.ax_manager_backfill_done(team uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (SELECT 1 FROM public.workspace_members m
      WHERE m.workspace_id = team AND m.role IN ('admin','member')
        AND m.user_id = nullif(current_setting('app.current_user_id', true), '')::uuid)
    AND NOT EXISTS (SELECT 1 FROM public.ax_manager_sync_jobs j
      WHERE j.workspace_id = team AND j.kind = 'collect' AND j.since IS NULL)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ax_manager_backfill_done(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.ax_manager_backfill_done(uuid) TO app_rls;
