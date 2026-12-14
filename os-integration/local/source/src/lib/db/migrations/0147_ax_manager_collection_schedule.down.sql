DROP TRIGGER ax_manager_queue_sheet_change ON public.ax_manager_workspaces;
--> statement-breakpoint
DROP FUNCTION public.ax_manager_queue_sheet_change();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ax_manager_claim_sync() RETURNS SETOF public.ax_manager_sync_jobs
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  UPDATE public.ax_manager_sync_jobs j SET lease=gen_random_uuid(), lease_until=now()+interval '10 minutes',
    cycle_start=coalesce(j.cycle_start,now())
  FROM (SELECT q.id FROM public.ax_manager_sync_jobs q
    WHERE q.ready_at <= now() AND (q.lease_until IS NULL OR q.lease_until < now())
    ORDER BY q.ready_at,q.id LIMIT 1 FOR UPDATE SKIP LOCKED) candidate
  WHERE j.id=candidate.id RETURNING j.*;
$$;
--> statement-breakpoint
UPDATE public.ax_manager_sync_jobs SET ready_at = last_success + interval '5 minutes'
WHERE kind = 'collect' AND cycle_start IS NULL AND cursor IS NULL AND lease IS NULL
  AND last_success IS NOT NULL AND outcome IN ('조회 완료', '일부 자료만 조회됨');
--> statement-breakpoint
DROP FUNCTION public.ax_manager_next_collection(timestamptz);
