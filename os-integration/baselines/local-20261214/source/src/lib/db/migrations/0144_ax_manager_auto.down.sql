DROP FUNCTION public.ax_manager_claim_sync();
DROP TABLE public.ax_manager_sync_jobs;
ALTER TABLE public.ax_manager_workspaces DROP COLUMN sheet_version;
