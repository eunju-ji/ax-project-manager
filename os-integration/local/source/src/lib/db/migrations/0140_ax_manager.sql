CREATE TABLE ax_manager_workspaces (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  dataset jsonb NOT NULL CHECK (jsonb_typeof(dataset) = 'object'),
  is_example boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE ax_manager_workspaces ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ax_manager_workspaces FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ax_manager_members ON ax_manager_workspaces
  USING (workspace_id IN (SELECT public.app_current_user_workspaces()))
  WITH CHECK (workspace_id IN (SELECT public.app_current_user_workspaces()));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON ax_manager_workspaces TO app_rls;
--> statement-breakpoint
CREATE TABLE ax_manager_google_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  google_sub text NOT NULL,
  email text NOT NULL,
  refresh_token_enc text NOT NULL,
  last_read_at timestamptz,
  last_read_result text,
  sheet_title text,
  row_count integer,
  UNIQUE (user_id, google_sub)
);
--> statement-breakpoint
ALTER TABLE ax_manager_google_accounts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ax_manager_google_accounts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ax_manager_google_owner ON ax_manager_google_accounts
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ax_manager_google_accounts TO app_rls;
