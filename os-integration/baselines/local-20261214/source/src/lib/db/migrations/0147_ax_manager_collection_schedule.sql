CREATE FUNCTION public.ax_manager_next_collection(started timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $$
  SELECT min(slot) FROM (
    SELECT (date_trunc('day', started AT TIME ZONE 'Asia/Seoul') + hours * interval '1 hour')
             AT TIME ZONE 'Asia/Seoul' AS slot
    FROM (VALUES (9), (13), (18), (33)) AS schedule(hours)
  ) slots WHERE slot > started;
$$;
--> statement-breakpoint
-- Move idle jobs from their old five-minute interval. First runs, active pages,
-- retries and reconnects retain their existing due time and incremental state.
UPDATE public.ax_manager_sync_jobs
SET ready_at = public.ax_manager_next_collection(last_success)
WHERE kind = 'collect' AND cycle_start IS NULL AND cursor IS NULL AND lease IS NULL
  AND last_success IS NOT NULL AND outcome IN ('조회 완료', '일부 자료만 조회됨');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ax_manager_claim_sync() RETURNS SETOF public.ax_manager_sync_jobs
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  UPDATE public.ax_manager_sync_jobs j SET lease=gen_random_uuid(), lease_until=now()+interval '10 minutes',
    cycle_start=coalesce(j.cycle_start,now())
  FROM (SELECT q.id FROM public.ax_manager_sync_jobs q
    WHERE q.ready_at <= now() AND (q.lease_until IS NULL OR q.lease_until < now())
      -- A collection page keeps its original due time while running. Let all
      -- currently due team pages finish before projecting the combined result.
      AND (q.kind = 'collect' OR q.gws_sheet_state->>'pending' IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM public.ax_manager_sync_jobs c
        WHERE c.workspace_id = q.workspace_id AND c.kind = 'collect' AND c.ready_at <= now()
      ))
    ORDER BY q.ready_at,q.id LIMIT 1 FOR UPDATE OF q SKIP LOCKED) candidate
  WHERE j.id=candidate.id RETURNING j.*;
$$;
--> statement-breakpoint
CREATE FUNCTION public.ax_manager_queue_sheet_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  -- A running publisher compares its snapshot again after the remote write.
  -- Editing the ledger must never wait for that write or interrupt a retry.
  UPDATE public.ax_manager_sync_jobs SET ready_at = now() WHERE id IN (
    SELECT j.id FROM public.ax_manager_sync_jobs j
    WHERE j.workspace_id = NEW.workspace_id AND j.kind = 'publish' AND j.ready_at > now()
      AND j.cycle_start IS NULL AND j.lease IS NULL FOR UPDATE SKIP LOCKED
  );
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ax_manager_queue_sheet_change() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER ax_manager_queue_sheet_change AFTER UPDATE OF updated_at ON public.ax_manager_workspaces
FOR EACH ROW WHEN (OLD.updated_at IS DISTINCT FROM NEW.updated_at)
EXECUTE FUNCTION public.ax_manager_queue_sheet_change();
