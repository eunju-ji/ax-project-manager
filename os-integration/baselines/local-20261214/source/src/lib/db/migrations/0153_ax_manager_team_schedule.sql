CREATE OR REPLACE FUNCTION public.ax_manager_next_collection(started timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $$
  SELECT min(slot)
  FROM (
    SELECT (date_trunc('day', started AT TIME ZONE 'Asia/Seoul') + offset_time)
      AT TIME ZONE 'Asia/Seoul' AS slot
    FROM (VALUES (interval '11 hours 30 minutes'), (interval '15 hours'),
                 (interval '20 hours'), (interval '1 day 11 hours 30 minutes')) AS times(offset_time)
  ) slots WHERE slot > started;
$$;
--> statement-breakpoint
UPDATE public.ax_manager_sync_jobs SET ready_at = public.ax_manager_next_collection(now())
WHERE kind='collect' AND cursor IS NULL AND cycle_start IS NULL AND lease IS NULL
  AND last_success IS NOT NULL AND ready_at > now() AND outcome IN ('조회 완료', '일부 자료 재확인 예정');
