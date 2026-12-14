CREATE TABLE ax_manager_github_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  github_id text NOT NULL,
  login text NOT NULL,
  token_enc text NOT NULL,
  UNIQUE (user_id, github_id)
);
--> statement-breakpoint
ALTER TABLE ax_manager_github_accounts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ax_manager_github_accounts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ax_manager_github_owner ON ax_manager_github_accounts
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON ax_manager_github_accounts FROM PUBLIC, app_rls;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ax_manager_github_accounts TO app_rls;
