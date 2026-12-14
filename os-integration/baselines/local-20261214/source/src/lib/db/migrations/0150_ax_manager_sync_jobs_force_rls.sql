-- 0144 enabled RLS on ax_manager_sync_jobs without FORCE, so the table owner
-- (migration role) silently bypassed every policy. Force it like every other
-- RLS table. The owner keeps exactly the access it had: the scheduler's
-- ax_manager_claim_sync() and the SECURITY DEFINER helpers from 0147/0148 run
-- as the owner and must see every member's registration. app_rls is unchanged.
ALTER TABLE public.ax_manager_sync_jobs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
BEGIN
  EXECUTE format(
    'CREATE POLICY ax_sync_scheduler ON public.ax_manager_sync_jobs TO %I USING (true) WITH CHECK (true)',
    (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'ax_manager_sync_jobs'));
END
$$;
