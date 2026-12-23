ALTER TABLE public.ax_manager_pr_demos NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY ax_demo_claim_update ON public.ax_manager_pr_demos;
--> statement-breakpoint
DROP POLICY ax_demo_claim_select ON public.ax_manager_pr_demos;
