-- All AX team members use the same non-example workspace. Existing OS membership
-- policies still determine who can see and update the workspace's snapshot.
CREATE UNIQUE INDEX ax_manager_one_team_workspace
  ON public.ax_manager_workspaces (is_example) WHERE NOT is_example;
