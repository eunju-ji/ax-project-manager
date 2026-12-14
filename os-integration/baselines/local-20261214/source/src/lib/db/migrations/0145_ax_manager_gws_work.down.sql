-- Disconnect gws-work accounts before downgrading so their encrypted grants
-- can never be interpreted as Google refresh tokens by the older application.
ALTER TABLE public.ax_manager_google_accounts ADD CONSTRAINT ax_manager_disconnect_gws_before_downgrade
  CHECK (provider='google');
--> statement-breakpoint
ALTER TABLE public.ax_manager_google_accounts
  DROP CONSTRAINT ax_manager_google_accounts_provider_identity,
  ADD UNIQUE (user_id, google_sub), DROP COLUMN provider, DROP COLUMN grant_id;
--> statement-breakpoint
ALTER TABLE public.ax_manager_sync_jobs DROP COLUMN gws_sheet_state;
--> statement-breakpoint
ALTER TABLE public.ax_manager_workspaces DROP COLUMN sheet_publisher_job;
