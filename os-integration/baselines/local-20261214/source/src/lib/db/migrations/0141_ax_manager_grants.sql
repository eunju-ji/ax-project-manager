-- Workspace rows are removed by the parent workspace cascade. Revoke the
-- cutover role's default DELETE grant on this table explicitly.
REVOKE DELETE ON public.ax_manager_workspaces FROM "app_rls";
