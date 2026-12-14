ALTER TABLE public.ax_manager_google_accounts
  ADD COLUMN chat_spaces text[] NOT NULL DEFAULT '{}'::text[];
--> statement-breakpoint
-- Discard pre-opt-in Google collection cursors, including leases held at cutover.
UPDATE public.ax_manager_sync_jobs
SET cursor=NULL, cycle_start=NULL, lease=NULL, lease_until=NULL, ready_at=now(),
    new_collections='{}', known_collections=ARRAY(
      SELECT entry FROM unnest(known_collections) AS entry WHERE entry NOT LIKE 'chat:space:%'
    )
WHERE google_id IS NOT NULL AND kind='collect';
