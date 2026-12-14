CREATE TABLE public.ax_manager_pr_demos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  job_id uuid REFERENCES ax_manager_sync_jobs(id) ON DELETE SET NULL,
  repo text NOT NULL, source_ref text NOT NULL CHECK (source_ref ~ '^(pull/[1-9][0-9]*|commit/[a-f0-9]{40})$'),
  revision text NOT NULL, observed_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','ready','skipped','failed')),
  ready_at timestamptz NOT NULL DEFAULT now(), lease uuid, attempts integer NOT NULL DEFAULT 0,
  video bytea, mime text, reason text,
  UNIQUE (workspace_id, repo, source_ref),
  CHECK ((state='ready') = (video IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE ax_manager_pr_demos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ax_demo_owner ON ax_manager_pr_demos FOR ALL USING
  (workspace_id IN (SELECT app_current_user_workspaces())) WITH CHECK
  (EXISTS (SELECT 1 FROM ax_manager_sync_jobs j WHERE j.id=job_id AND j.workspace_id=ax_manager_pr_demos.workspace_id AND j.user_id=nullif(current_setting('app.current_user_id', true),'')::uuid));
--> statement-breakpoint
CREATE POLICY ax_demo_team_read ON ax_manager_pr_demos FOR SELECT USING
  (workspace_id IN (SELECT app_current_user_workspaces()));
--> statement-breakpoint
GRANT SELECT,INSERT,UPDATE ON ax_manager_pr_demos TO app_rls;
--> statement-breakpoint
CREATE FUNCTION public.ax_manager_claim_demo() RETURNS TABLE(id uuid, workspace_id uuid, user_id uuid, github_id uuid, repo text, source_ref text, revision text, lease uuid, attempts integer)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  WITH candidate AS (SELECT d.id FROM public.ax_manager_pr_demos d
    WHERE d.job_id IS NOT NULL AND d.state='queued' AND d.ready_at<=now() ORDER BY d.ready_at LIMIT 1 FOR UPDATE SKIP LOCKED),
  claimed AS (UPDATE public.ax_manager_pr_demos d SET lease=gen_random_uuid(), attempts=d.attempts+1,
    ready_at=now()+interval '5 minutes' FROM candidate c WHERE d.id=c.id RETURNING d.*)
  SELECT d.id,d.workspace_id,j.user_id,j.github_id,d.repo,d.source_ref,d.revision,d.lease,d.attempts
  FROM claimed d JOIN public.ax_manager_sync_jobs j ON j.id=d.job_id AND j.workspace_id=d.workspace_id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ax_manager_claim_demo() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.ax_manager_claim_demo() TO app_rls;

--> statement-breakpoint
CREATE FUNCTION public.ax_manager_visible_demos() RETURNS TABLE(id uuid, task_id text, pr_url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT DISTINCT d.id, t.task_id, 'https://github.com/'||d.repo||'/'||d.source_ref
 FROM ax_manager_pr_demos d JOIN ax_manager_workspaces w ON w.workspace_id=d.workspace_id
 JOIN pg_proc f ON f.oid='public.ax_manager_join_verified_member()'::regprocedure
 CROSS JOIN LATERAL jsonb_array_elements(w.dataset->'sources') s
 CROSS JOIN LATERAL jsonb_array_elements(w.dataset->'links') l
 JOIN public.ax_manager_status_overview() t ON t.task_id=l->>'target_id'
 WHERE nullif(current_setting('app.current_user_id',true),'') IS NOT NULL
 AND ('ax_manager.join_workspace='||w.workspace_id::text)=ANY(f.proconfig)
 AND NOT w.is_example AND d.state='ready' AND l->>'status'='confirmed'
 AND l->>'target_type'='task' AND l->>'evidence_type'='source'
 AND l->>'evidence_key'=s->>'source_key'
 AND lower(s->>'uri')='https://github.com/'||d.repo||'/'||d.source_ref
 AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY[s->>'run_id',s->>'created_run_id',l->>'run_id',l->>'created_run_id']) v
    WHERE nullif(v,'') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(w.dataset->'runs') r WHERE r->>'run_id'=v AND r->>'state'='complete'))
$$;
--> statement-breakpoint
CREATE FUNCTION public.ax_manager_read_demo(requested uuid) RETURNS TABLE(mime text,video bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT d.mime,d.video FROM ax_manager_pr_demos d WHERE d.id=requested AND EXISTS
 (SELECT 1 FROM public.ax_manager_visible_demos() v WHERE v.id=requested)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ax_manager_visible_demos(), public.ax_manager_read_demo(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.ax_manager_visible_demos(), public.ax_manager_read_demo(uuid) TO app_rls;
