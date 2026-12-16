DROP POLICY IF EXISTS ax_sync_scheduler ON public.ax_manager_sync_jobs;
--> statement-breakpoint
ALTER TABLE public.ax_manager_sync_jobs NO FORCE ROW LEVEL SECURITY;
