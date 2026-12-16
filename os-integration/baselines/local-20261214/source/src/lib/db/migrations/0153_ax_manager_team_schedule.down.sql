CREATE OR REPLACE FUNCTION public.ax_manager_next_collection(started timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $$
  SELECT min(slot) FROM (
    SELECT (date_trunc('day', started AT TIME ZONE 'Asia/Seoul') + hours * interval '1 hour')
             AT TIME ZONE 'Asia/Seoul' AS slot
    FROM (VALUES (9), (13), (18), (33)) AS schedule(hours)
  ) slots WHERE slot > started;
$$;
