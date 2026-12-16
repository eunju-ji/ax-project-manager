-- The migration owner pins the only workspace eligible for verified first joins.
-- A function-level SET overrides session settings, including app_rls overrides.
-- The default matches the previously reserved AX workspace if already provisioned.
CREATE FUNCTION public.ax_manager_join_verified_member() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
SET ax_manager.join_workspace = '45cf4af0-b211-4ed7-b0c5-9916385674f3'
AS $$
DECLARE
  caller_id uuid := nullif(current_setting('app.current_user_id', true), '')::uuid;
  team_id uuid;
BEGIN
  IF caller_id IS NULL THEN RETURN false; END IF;
  SELECT w.workspace_id INTO team_id FROM public.ax_manager_workspaces w
    WHERE w.workspace_id = current_setting('ax_manager.join_workspace')::uuid
      AND NOT w.is_example FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.workspace_members (workspace_id, user_id, role)
    VALUES (team_id, caller_id, 'member') ON CONFLICT (workspace_id, user_id) DO NOTHING;
  RETURN true;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ax_manager_join_verified_member() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.ax_manager_join_verified_member() TO app_rls;
