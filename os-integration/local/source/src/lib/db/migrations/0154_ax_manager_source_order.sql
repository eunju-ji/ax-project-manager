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
    ORDER BY CASE
      WHEN q.kind <> 'collect' THEN 4
      WHEN q.github_id IS NOT NULL THEN 1
      WHEN q.cursor IS NULL OR q.cursor LIKE 'ax-recheck:{"source":null,%'
        OR replace(q.cursor,chr(92),'') ~ '"kind":"(drive|sheetTabs|sheetRows)"' THEN 0
      WHEN replace(q.cursor,chr(92),'') LIKE '%"kind":"gmail"%' THEN 2
      ELSE 3 END, q.ready_at,q.id LIMIT 1 FOR UPDATE OF q SKIP LOCKED) candidate
  WHERE j.id=candidate.id RETURNING j.*;
$$;
