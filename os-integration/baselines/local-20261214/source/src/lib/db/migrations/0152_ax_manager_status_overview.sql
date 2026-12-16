-- OS-wide status view. The verified-join function owns the designated team setting.
-- The caller cannot supply a workspace ID or request additional dataset fields.
CREATE FUNCTION public.ax_manager_status_overview()
RETURNS TABLE(project_id text, project_name text, task_id text, task_title text, task_status text, due_date text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH team AS (
    SELECT d.dataset
    FROM public.ax_manager_workspaces d
    JOIN pg_proc f ON f.oid = 'public.ax_manager_join_verified_member()'::regprocedure
    CROSS JOIN LATERAL unnest(f.proconfig) setting
    WHERE setting = 'ax_manager.join_workspace=' || d.workspace_id::text
      AND NOT d.is_example
      AND EXISTS (SELECT 1 FROM public.users u WHERE u.id::text = nullif(current_setting('app.current_user_id', true), ''))
  ), complete_runs AS (
    SELECT r->>'run_id' AS id FROM team, jsonb_array_elements(dataset->'runs') r
    WHERE r->>'state' = 'complete'
  ), visible_tasks AS (
    SELECT t FROM team, jsonb_array_elements(dataset->'tasks') t
    WHERE nullif(t->>'run_id','') IS NULL OR t->>'run_id' IN (SELECT id FROM complete_runs)
  ), tasks AS (
    SELECT t FROM visible_tasks WHERE (nullif(t->>'created_run_id','') IS NULL OR t->>'created_run_id' IN (SELECT id FROM complete_runs))
      AND t->>'merged_into' IS NULL AND t->>'split_into' IS NULL
  )
  SELECT p->>'project_id', p->>'name', t->>'task_id', t->>'title',
    CASE WHEN t->>'status' IN ('completed','in_progress','planned','rework') THEN t->>'status' END,
    CASE WHEN t->>'due_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN t->>'due_date' END
  FROM team CROSS JOIN LATERAL jsonb_array_elements(dataset->'projects') p
  LEFT JOIN tasks ON t->>'project_id' = p->>'project_id' AND t->>'plan_source' IS DISTINCT FROM 'reference'
  WHERE (nullif(p->>'run_id','') IS NULL OR p->>'run_id' IN (SELECT id FROM complete_runs))
    AND (nullif(p->>'created_run_id','') IS NULL OR p->>'created_run_id' IN (SELECT id FROM complete_runs))
    AND (t IS NOT NULL OR NOT EXISTS (SELECT 1 FROM tasks all_tasks WHERE all_tasks.t->>'project_id'=p->>'project_id'))
  ORDER BY p->>'name', p->>'project_id', t->>'due_date' NULLS LAST, t->>'title'
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ax_manager_status_overview() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.ax_manager_status_overview() TO app_rls;
