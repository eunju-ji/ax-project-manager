-- Account registrations are private. Expose only stable OS identities and profile
-- names to a caller who also has an active team registration in this workspace.
CREATE FUNCTION public.ax_manager_connected_members(team uuid)
RETURNS TABLE(user_id uuid, profile_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH connected AS (
    SELECT m.user_id
    FROM public.workspace_members m
    WHERE m.workspace_id = team AND m.role IN ('admin','member')
      AND EXISTS (SELECT 1 FROM public.ax_manager_sync_jobs j
        WHERE j.workspace_id = team AND j.user_id = m.user_id AND j.kind = 'collect')
  )
  SELECT u.id, coalesce(nullif(btrim(u.display_name), ''), u.name)
  FROM connected c JOIN public.users u ON u.id = c.user_id
  WHERE EXISTS (SELECT 1 FROM connected
    WHERE user_id = nullif(current_setting('app.current_user_id', true), '')::uuid)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ax_manager_connected_members(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.ax_manager_connected_members(uuid) TO app_rls;
