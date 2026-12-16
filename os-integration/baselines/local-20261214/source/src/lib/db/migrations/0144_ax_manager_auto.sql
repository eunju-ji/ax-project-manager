ALTER TABLE public.ax_manager_workspaces ADD COLUMN sheet_version text;
--> statement-breakpoint
CREATE TABLE public.ax_manager_sync_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.ax_manager_workspaces(workspace_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  google_id uuid REFERENCES public.ax_manager_google_accounts(id) ON DELETE CASCADE,
  github_id uuid REFERENCES public.ax_manager_github_accounts(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('collect', 'publish')),
  CHECK (num_nonnulls(google_id, github_id) = 1 AND (kind = 'collect' OR google_id IS NOT NULL)),
  UNIQUE(google_id, kind), UNIQUE(github_id, kind),
  cursor text, since timestamptz, cycle_start timestamptz,
  ready_at timestamptz NOT NULL DEFAULT now(), lease uuid, lease_until timestamptz,
  outcome text, warnings text[] NOT NULL DEFAULT '{}', last_success timestamptz,
  known_collections text[] NOT NULL DEFAULT '{}', new_collections text[] NOT NULL DEFAULT '{}'
);
--> statement-breakpoint
ALTER TABLE public.ax_manager_sync_jobs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ax_sync_owner ON public.ax_manager_sync_jobs
  USING (user_id = NULLIF(current_setting('app.current_user_id', true),'')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true),'')::uuid);
--> statement-breakpoint
REVOKE ALL ON public.ax_manager_sync_jobs FROM PUBLIC, app_rls;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ax_manager_sync_jobs TO app_rls;
--> statement-breakpoint
CREATE INDEX ax_sync_due ON public.ax_manager_sync_jobs(ready_at);
--> statement-breakpoint
-- Only the scheduler claims a due registration. Credentials and source records never
-- leave their existing owner-scoped tables. A crashed process loses its lease.
CREATE FUNCTION public.ax_manager_claim_sync() RETURNS SETOF public.ax_manager_sync_jobs
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  UPDATE public.ax_manager_sync_jobs j SET lease=gen_random_uuid(), lease_until=now()+interval '10 minutes',
    cycle_start=coalesce(j.cycle_start,now())
  FROM (SELECT q.id FROM public.ax_manager_sync_jobs q
    WHERE q.ready_at <= now() AND (q.lease_until IS NULL OR q.lease_until < now())
    ORDER BY q.ready_at,q.id LIMIT 1 FOR UPDATE SKIP LOCKED) candidate
  WHERE j.id=candidate.id RETURNING j.*;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ax_manager_claim_sync() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.ax_manager_claim_sync() TO app_rls;
