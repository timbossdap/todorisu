-- ============================================================================
-- v6: configurable Mizukanvas destination project
-- ============================================================================
-- Canvas captures used to be filed into one project per Canvas course. This
-- migration lets an account choose a single destination project instead, so
-- e.g. every Canvas page can land in "School".
--
-- The core writes only through public.upsert_assessment(), so the destination
-- is stored server-side here and read by that function. An empty target keeps
-- the old one-project-per-course behaviour.
--
-- Safe to re-run.

create table if not exists public.mizukanvas_settings (
  user_id        uuid primary key references auth.users (id) on delete cascade,
  target_project text not null default '',
  updated_at     timestamptz not null default now()
);

alter table public.mizukanvas_settings enable row level security;

drop policy if exists "mizukanvas_settings own rows" on public.mizukanvas_settings;
create policy "mizukanvas_settings own rows"
  on public.mizukanvas_settings
  for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

grant select, insert, update, delete on public.mizukanvas_settings to authenticated;

-- ---------------------------------------------------------------------------
-- upsert_assessment (v6: honours mizukanvas_settings.target_project)
-- ---------------------------------------------------------------------------
-- Accepts the full Mizukanvas assessment envelope. Creates or updates the
-- linked Mizusuite task and returns:
--   { "status": "ok" | "conflict" | "task_missing",
--     "task_id": uuid, "assessment_id": uuid, "recreated": bool,
--     "conflicts": [{ id, field, base, local, remote }] }
--
-- Canvas-owned task fields are title, due_at, has_time, project and notes. A
-- field is only written when the task still matches the base payload. If both
-- Canvas and the user changed it, the task keeps the user's value and an
-- assessment_conflicts row is created instead. When a target project is
-- configured, project is not Canvas-owned: it is always the target.

create or replace function public.upsert_assessment(
  p_payload         jsonb,
  p_notes           text default null,
  p_previous_notes  text default null,
  p_recreate        boolean default false
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_user          uuid := auth.uid();
  v_host          text;
  v_course        text;
  v_assignment    text;
  v_title         text;
  v_course_name   text;
  v_target        text;
  v_project       text;
  v_type          text;
  v_url           text;
  v_source_hash   text;
  v_due_at        timestamptz;
  v_has_time      boolean;
  v_base          jsonb := '{}'::jsonb;
  v_base_notes    text;
  v_base_title    text;
  v_base_due      timestamptz;
  v_base_due_text text;
  v_base_time     boolean;
  v_base_project  text;
  v_task          public.tasks%rowtype;
  v_assessment    public.assessments%rowtype;
  v_found         boolean := false;
  v_recreated     boolean := false;
  v_status        text := 'ok';
  v_conflicts     jsonb := '[]'::jsonb;
  v_conflict_id   uuid;
begin
  if v_user is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'assessment payload must be a JSON object' using errcode = '22023';
  end if;

  v_host := nullif(btrim(coalesce(p_payload->'source'->>'canvas_host', '')), '');
  v_course := nullif(btrim(coalesce(p_payload->'source'->>'canvas_course_id', '')), '');
  v_assignment := nullif(btrim(coalesce(p_payload->'source'->>'canvas_assignment_id', '')), '');
  v_title := nullif(btrim(coalesce(p_payload->>'title', '')), '');
  if v_host is null or v_course is null or v_assignment is null then
    raise exception 'assessment source identity is incomplete' using errcode = '22023';
  end if;
  if v_title is null then
    raise exception 'assessment title is required' using errcode = '22023';
  end if;

  v_course_name := coalesce(nullif(btrim(coalesce(p_payload->>'course_name', '')), ''), 'Inbox');
  v_type := coalesce(nullif(btrim(coalesce(p_payload->>'assessment_type', '')), ''), 'assignment');
  v_url := coalesce(p_payload->'source'->>'canvas_url', '');
  v_source_hash := coalesce(p_payload->>'source_hash', '');
  v_due_at := nullif(p_payload->>'due_at', '')::timestamptz;
  v_has_time := coalesce((p_payload->>'has_time')::boolean, false);

  -- A configured Canvas project overrides the per-course project name.
  select nullif(btrim(coalesce(target_project, '')), '') into v_target
    from public.mizukanvas_settings
   where user_id = v_user;
  v_project := coalesce(v_target, v_course_name);

  -- Serialise concurrent captures of the same source identity across devices.
  perform pg_advisory_xact_lock(hashtextextended(
    v_user::text || '|' || v_host || '|' || v_course || '|' || v_assignment, 0));

  select * into v_assessment
    from public.assessments
   where user_id = v_user
     and canvas_host = v_host
     and canvas_course_id = v_course
     and canvas_assignment_id = v_assignment
   for update;
  v_found := found;

  if v_found then
    v_base := coalesce(v_assessment.base_payload, '{}'::jsonb);
    v_base_notes := coalesce(v_assessment.base_notes, p_previous_notes);

    if v_assessment.task_id is not null then
      select * into v_task
        from public.tasks
       where id = v_assessment.task_id and user_id = v_user
       for update;
    end if;

    if v_task.id is null then
      if not coalesce(p_recreate, false) then
        return jsonb_build_object(
          'status', 'task_missing',
          'task_id', v_assessment.task_id,
          'assessment_id', v_assessment.id,
          'recreated', false,
          'conflicts', '[]'::jsonb
        );
      end if;

      insert into public.tasks (
        user_id, title, notes, project, due_at, has_time, priority, tags
      ) values (
        v_user, v_title, coalesce(p_notes, ''), v_project, v_due_at, v_has_time,
        4, array['canvas', v_type]
      ) returning * into v_task;

      v_recreated := true;
      v_base := '{}'::jsonb;
      v_base_notes := null;
    end if;
  else
    insert into public.tasks (
      user_id, title, notes, project, due_at, has_time, priority, tags
    ) values (
      v_user, v_title, coalesce(p_notes, ''), v_project, v_due_at, v_has_time,
      4, array['canvas', v_type]
    ) returning * into v_task;

    v_recreated := true;
    v_base := '{}'::jsonb;
    v_base_notes := null;
  end if;

  if not v_recreated then
    -- Title
    v_base_title := nullif(v_base->>'title', '');
    if v_title is distinct from v_base_title then
      if v_task.title is not distinct from v_base_title then
        v_task.title := v_title;
      elsif v_task.title is distinct from v_title then
        v_conflict_id := public.mizukanvas_record_conflict(
          v_assessment.id, 'title', v_base_title, v_task.title, v_title);
        v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
          'id', v_conflict_id, 'field', 'title',
          'base', v_base_title, 'local', v_task.title, 'remote', v_title));
        v_status := 'conflict';
      end if;
    end if;

    -- Due date
    v_base_due := nullif(v_base->>'due_at', '')::timestamptz;
    v_base_due_text := nullif(v_base->>'due_at', '');
    if v_due_at is distinct from v_base_due then
      if v_task.due_at is not distinct from v_base_due then
        v_task.due_at := v_due_at;
      elsif v_task.due_at is distinct from v_due_at then
        v_conflict_id := public.mizukanvas_record_conflict(
          v_assessment.id, 'due_at', v_base_due_text,
          v_task.due_at::text, v_due_at::text);
        v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
          'id', v_conflict_id, 'field', 'due_at',
          'base', v_base_due_text, 'local', v_task.due_at::text, 'remote', v_due_at::text));
        v_status := 'conflict';
      end if;
    end if;

    -- All-day versus timed due date
    v_base_time := coalesce((v_base->>'has_time')::boolean, false);
    if v_has_time is distinct from v_base_time then
      if v_task.has_time is not distinct from v_base_time then
        v_task.has_time := v_has_time;
      elsif v_task.has_time is distinct from v_has_time then
        v_conflict_id := public.mizukanvas_record_conflict(
          v_assessment.id, 'has_time', v_base_time::text,
          v_task.has_time::text, v_has_time::text);
        v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
          'id', v_conflict_id, 'field', 'has_time',
          'base', v_base_time::text, 'local', v_task.has_time::text,
          'remote', v_has_time::text));
        v_status := 'conflict';
      end if;
    end if;

    -- Course / project
    -- A configured Canvas project is authoritative: the task always lives in
    -- that folder, so the course/project conflict logic is skipped.
    if v_target is not null then
      v_task.project := v_project;
    else
      v_base_project := coalesce(nullif(btrim(coalesce(v_base->>'course_name', '')), ''), 'Inbox');
      if v_course_name is distinct from v_base_project then
        if v_task.project is not distinct from v_base_project then
          v_task.project := v_course_name;
        elsif v_task.project is distinct from v_course_name then
          v_conflict_id := public.mizukanvas_record_conflict(
            v_assessment.id, 'project', v_base_project,
            v_task.project, v_course_name);
          v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
            'id', v_conflict_id, 'field', 'project',
            'base', v_base_project, 'local', v_task.project, 'remote', v_course_name));
          v_status := 'conflict';
        end if;
      end if;
    end if;

    -- Notes: keep the task value unless it still matches the last note the
    -- server wrote. "Canvas changed" means the composed note differs from the
    -- base note, so a user edit present in both sides is never a conflict.
    if p_notes is not null then
      if v_base_notes is null then
        if v_task.notes is null or btrim(v_task.notes) = '' then
          v_task.notes := p_notes;
        elsif v_task.notes is distinct from p_notes then
          v_conflict_id := public.mizukanvas_record_conflict(
            v_assessment.id, 'notes', null, v_task.notes, p_notes);
          v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
            'id', v_conflict_id, 'field', 'notes',
            'base', null, 'local', v_task.notes, 'remote', p_notes));
          v_status := 'conflict';
        end if;
      elsif p_notes is distinct from v_base_notes then
        if v_task.notes is not distinct from v_base_notes then
          v_task.notes := p_notes;
        elsif v_task.notes is distinct from p_notes then
          v_conflict_id := public.mizukanvas_record_conflict(
            v_assessment.id, 'notes', v_base_notes, v_task.notes, p_notes);
          v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
            'id', v_conflict_id, 'field', 'notes',
            'base', v_base_notes, 'local', v_task.notes, 'remote', p_notes));
          v_status := 'conflict';
        end if;
      end if;
    end if;
  end if;

  update public.tasks
     set title = v_task.title,
         notes = v_task.notes,
         project = v_task.project,
         due_at = v_task.due_at,
         has_time = v_task.has_time
   where id = v_task.id and user_id = v_user;

  if v_found then
    update public.assessments
       set task_id = v_task.id,
           canvas_url = v_url,
           course_name = v_course_name,
           assessment_type = v_type,
           max_marks = nullif(p_payload->>'max_marks', '')::numeric,
           weighting_percent = nullif(p_payload->>'weighting_percent', '')::numeric,
           earned_marks = nullif(p_payload->>'earned_marks', '')::numeric,
           rubric = p_payload->'rubric',
           source_hash = v_source_hash,
           base_payload = case when v_status = 'ok' then p_payload else base_payload end,
           base_notes = case
                          when v_status = 'ok' and p_notes is not null then p_notes
                          else base_notes
                        end,
           last_synced_at = case when v_status = 'ok' then now() else last_synced_at end
     where id = v_assessment.id
     returning * into v_assessment;
  else
    insert into public.assessments (
      user_id, task_id, canvas_host, canvas_course_id, canvas_assignment_id,
      canvas_url, assessment_type, course_name, max_marks, weighting_percent,
      earned_marks, rubric, base_payload, base_notes, source_hash
    ) values (
      v_user, v_task.id, v_host, v_course, v_assignment,
      v_url, v_type, v_course_name,
      nullif(p_payload->>'max_marks', '')::numeric,
      nullif(p_payload->>'weighting_percent', '')::numeric,
      nullif(p_payload->>'earned_marks', '')::numeric,
      p_payload->'rubric', p_payload, p_notes, v_source_hash
    ) returning * into v_assessment;
  end if;

  return jsonb_build_object(
    'status', v_status,
    'task_id', v_task.id,
    'assessment_id', v_assessment.id,
    'recreated', v_recreated,
    'conflicts', v_conflicts
  );
end;
$$;

revoke all on function public.upsert_assessment(jsonb, text, text, boolean) from public;
grant execute on function public.upsert_assessment(jsonb, text, text, boolean)
  to authenticated;

notify pgrst, 'reload schema';
