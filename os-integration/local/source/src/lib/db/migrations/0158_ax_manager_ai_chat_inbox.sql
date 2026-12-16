-- Uploaded AI chat records wait here until judgment, then the worker deletes them.
-- Only the uploader can read or change their rows; the team dataset receives judgment output only.
CREATE TABLE public.ax_manager_ai_chat_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.ax_manager_workspaces(workspace_id) ON DELETE CASCADE,
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object' AND record ? 'key' AND record ? 'revision'),
  created_at timestamptz NOT NULL DEFAULT now(),
  ready_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX ax_ai_chat_inbox_record ON public.ax_manager_ai_chat_inbox
  (user_id, workspace_id, (record->>'key'), (record->>'revision'));
--> statement-breakpoint
CREATE INDEX ax_ai_chat_inbox_due ON public.ax_manager_ai_chat_inbox(ready_at);
--> statement-breakpoint
ALTER TABLE public.ax_manager_ai_chat_inbox ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.ax_manager_ai_chat_inbox FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ax_ai_chat_owner ON public.ax_manager_ai_chat_inbox
  USING (user_id = NULLIF(current_setting('app.current_user_id', true),'')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true),'')::uuid);
--> statement-breakpoint
-- Like 0150: the table owner runs only the SECURITY DEFINER claim below.
DO $$
BEGIN
  EXECUTE format(
    'CREATE POLICY ax_ai_chat_scheduler ON public.ax_manager_ai_chat_inbox TO %I USING (true) WITH CHECK (true)',
    (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'ax_manager_ai_chat_inbox'));
END
$$;
--> statement-breakpoint
REVOKE ALL ON public.ax_manager_ai_chat_inbox FROM PUBLIC, app_rls;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ax_manager_ai_chat_inbox TO app_rls;
--> statement-breakpoint
-- Leases a batch of one uploader's due rows for 10 minutes. Returns identifiers and the
-- lease value only; the worker reads the records under that uploader's scope and writes
-- only while ready_at still equals its lease.
CREATE FUNCTION public.ax_manager_claim_ai_chats(batch integer)
RETURNS TABLE(id uuid, user_id uuid, workspace_id uuid, lease text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH head AS (
    SELECT q.user_id, q.workspace_id FROM public.ax_manager_ai_chat_inbox q
    WHERE q.ready_at <= now() ORDER BY q.ready_at, q.created_at, q.id LIMIT 1
    FOR UPDATE OF q SKIP LOCKED),
  candidate AS (
    SELECT q.id FROM public.ax_manager_ai_chat_inbox q
    JOIN head h ON h.user_id = q.user_id AND h.workspace_id = q.workspace_id
    WHERE q.ready_at <= now() ORDER BY q.created_at, q.id
    LIMIT least(greatest(batch, 1), 50) FOR UPDATE OF q SKIP LOCKED)
  UPDATE public.ax_manager_ai_chat_inbox i SET ready_at = now() + interval '10 minutes'
  FROM candidate c WHERE i.id = c.id
  RETURNING i.id, i.user_id, i.workspace_id, i.ready_at::text
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ax_manager_claim_ai_chats(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.ax_manager_claim_ai_chats(integer) TO app_rls;
