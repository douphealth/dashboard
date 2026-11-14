CREATE TABLE IF NOT EXISTS public.briefing_kv (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.briefing_kv ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.briefing_kv FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.briefing_kv TO service_role;