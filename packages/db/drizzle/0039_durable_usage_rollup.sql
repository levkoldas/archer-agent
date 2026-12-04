CREATE TABLE "usage_rollup_dirty_days" (
	"day" date PRIMARY KEY NOT NULL
);
--> statement-breakpoint
DROP INDEX "agent_run_completed_at_idx";--> statement-breakpoint
CREATE INDEX "agent_run_completed_created_idx" ON "agent_runs" USING btree ("created_at") WHERE "agent_runs"."status" = 'completed';
--> statement-breakpoint
CREATE FUNCTION public.mark_usage_rollup_dirty() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  previous_day date;
  next_day date;
  dirty_day date;
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.status = 'completed' THEN
    previous_day := (OLD.created_at AT TIME ZONE 'UTC')::date;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.status = 'completed' THEN
    next_day := (NEW.created_at AT TIME ZONE 'UTC')::date;
  END IF;

  FOR dirty_day IN
    SELECT DISTINCT candidate.day
    FROM unnest(ARRAY[previous_day, next_day]) AS candidate(day)
    WHERE candidate.day IS NOT NULL
    ORDER BY candidate.day
  LOOP
    LOOP
      INSERT INTO public.usage_rollup_dirty_days (day) VALUES (dirty_day)
      ON CONFLICT (day) DO NOTHING;
      EXIT WHEN FOUND;

      -- Keep an existing marker until this run change commits. If a rollup
      -- removed it since the insert, retry so this change gets its own marker.
      PERFORM 1 FROM public.usage_rollup_dirty_days WHERE day = dirty_day FOR KEY SHARE;
      EXIT WHEN FOUND;
    END LOOP;
  END LOOP;

  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER agent_run_usage_dirty
AFTER INSERT OR DELETE OR UPDATE OF
  status, created_at, user_id, provider_id, model_id,
  input_tokens, output_tokens, reasoning_tokens, cached_input_tokens
ON public.agent_runs
FOR EACH ROW EXECUTE FUNCTION public.mark_usage_rollup_dirty();
--> statement-breakpoint
-- Include old aggregate days even if an earlier continuation moved their last run.
INSERT INTO public.usage_rollup_dirty_days (day)
SELECT day FROM public.usage_daily
UNION
SELECT (created_at AT TIME ZONE 'UTC')::date FROM public.agent_runs WHERE status = 'completed'
ON CONFLICT (day) DO NOTHING;