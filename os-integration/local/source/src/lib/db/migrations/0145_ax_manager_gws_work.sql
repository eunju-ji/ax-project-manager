ALTER TABLE public.ax_manager_google_accounts
  ADD COLUMN provider text NOT NULL DEFAULT 'google' CHECK (provider IN ('google','gws-work')),
  ADD COLUMN grant_id uuid NOT NULL DEFAULT gen_random_uuid(),
  DROP CONSTRAINT ax_manager_google_accounts_user_id_google_sub_key,
  ADD CONSTRAINT ax_manager_google_accounts_provider_identity UNIQUE (user_id, provider, google_sub);
--> statement-breakpoint
ALTER TABLE public.ax_manager_sync_jobs ADD COLUMN gws_sheet_state jsonb;
--> statement-breakpoint
ALTER TABLE public.ax_manager_workspaces ADD COLUMN sheet_publisher_job uuid
  REFERENCES public.ax_manager_sync_jobs(id) ON DELETE SET NULL;
