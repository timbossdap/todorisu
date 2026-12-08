-- Migration v5 for timbossdap/mizusuite: Mizukanvas integration.
-- Apply after supabase/migration_v4.sql (Mizusuite's reminder migration).
-- Run this in Supabase: Project -> SQL Editor -> New query -> paste -> Run.
-- Safe to run more than once.
--
-- Mizusuite's public.tasks row stays the calendar entry. This migration adds:
--   * public.assessments        structured Canvas metadata linked to a task
--   * public.assessment_conflicts  three-way conflicts for user review
--   * public.device_pairings    one-time encrypted session handoff
--   * the RPCs the Mizukanvas core calls over PostgREST.
--
-- The core never writes tasks or assessments directly; every write goes
-- through public.upsert_assessment, which derives the owner from auth.uid().

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.assessments (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references auth.users(id) on delete cascade,
  task_id              uuid unique references public.tasks(id) on delete set null,
  canvas_host          text not null,
  canvas_course_id     text not null,
  canvas_assignment_id text not null,
  canvas_url           text not null,
  assessment_type      text not null default 'assignment',
  course_name          text,
  max_marks            numeric(8,2),
  weighting_percent    numeric(5,2),
  earned_marks         numeric(8,2),
  rubric               jsonb,
  base_payload         jsonb not null,
  base_notes           text,
  source_hash          text not null,
  last_synced_at       timestamptz not null default now(),
  created_at           timestamptz not null default now(),
  constraint assessments_source_unique
    unique (user_id, canvas_host, canvas_course_id, canvas_assignment_id)
);

-- Add the columns when an earlier draft of this table already exists.
alter table public.assessments add column if not exists course_name text;
alter table public.assessments add column if not exists base_notes text;

create table if not exists public.assessment_conflicts (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users(id) on delete cascade,
  assessment_id   uuid not null references public.assessments(id) on delete cascade,
  field           text not null,
  base_value      text,
  local_value     text,
  remote_value    text,
  status          text not null default 'open'
                  check (status in ('open', 'stashed', 'resolved')),
  resolution      text check (resolution in ('local', 'remote', 'merged')),
  resolved_value  text,
  created_at      timestamptz not null default now(),
  resolved_at     timestamptz
);

create unique index if not exists assessment_conflicts_open_unique
  on public.assessment_conflicts (assessment_id, field)
  where status <> 'resolved';

create table if not exists public.device_pairings (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  code_hash   text not null unique,
  ciphertext  text not null,
  salt        text not null,
  nonce       text not null,
  attempts    int not null default 0,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);

create index if not exists device_pairings_expiry_idx
  on public.device_pairings (expires_at);

alter table public.assessments enable row level security;
alter table public.assessment_conflicts enable row level security;
alter table public.device_pairings enable row level security;

drop policy if exists "select own assessments" on public.assessments;
create policy "select own assessments" on public.assessments
  for select using (auth.uid() = user_id);
drop policy if exists "insert own assessments" on public.assessments;
create policy "insert own assessments" on public.assessments
  for insert with check (auth.uid() = user_id);
drop policy if exists "update own assessments" on public.assessments;
create policy "update own assessments" on public.assessments
  for update using (auth.uid() = user_id);
drop policy if exists "delete own assessments" on public.assessments;
create policy "delete own assessments" on public.assessments
  for delete using (auth.uid() = user_id);

drop policy if exists "select own conflicts" on public.assessment_conflicts;
create policy "select own conflicts" on public.assessment_conflicts
  for select using (auth.uid() = user_id);
drop policy if exists "insert own conflicts" on public.assessment_conflicts;
create policy "insert own conflicts" on public.assessment_conflicts
  for insert with check (auth.uid() = user_id);
drop policy if exists "update own conflicts" on public.assessment_conflicts;
create policy "update own conflicts" on public.assessment_conflicts
  for update using (auth.uid() = user_id);
drop policy if exists "delete own conflicts" on public.assessment_conflicts;
create policy "delete own conflicts" on public.assessment_conflicts
  for delete using (auth.uid() = user_id);

-- Supabase grants these by default, but the RPCs are security invoker and must
-- work on a database whose default privileges were changed.
grant select, insert, update, delete on public.assessments to authenticated;
grant select, insert, update, delete on public.assessment_conflicts to authenticated;

-- Pairing rows are never read or written by clients. The RPCs below are the
-- only entry points; no RLS policy means direct access returns nothing, and the
-- table grants are revoked as well.
revoke all on public.device_pairings from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Conflict helper
-- ---------------------------------------------------------------------------

-- One open (or stashed) conflict per assessment field. Re-running the same
-- capture refreshes the stored values instead of creating duplicates.
create or replace function public.mizukanvas_record_conflict(
  p_assessment_id uuid,
  p_field         text,
  p_base          text,
  p_local         text,
  p_remote        text
) returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_id   uuid;
begin
  if v_user is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  select id into v_id
    from public.assessment_conflicts
   where assessment_id = p_assessment_id
     and field = p_field
     and status <> 'resolved'
   for update;

  if v_id is null then
    insert into public.assessment_conflicts (
      user_id, assessment_id, field, base_value, local_value, remote_value
    ) values (
      v_user, p_assessment_id, p_field, p_base, p_local, p_remote
    ) returning id into v_id;
  else
    update public.assessment_conflicts
       set base_value = p_base,
           local_value = p_local,
           remote_value = p_remote,
           status = 'open'
     where id = v_id;
  end if;

  return v_id;
end;
$$;

revoke all on function public.mizukanvas_record_conflict(uuid, text, text, text, text)
  from public;
grant execute on function public.mizukanvas_record_conflict(uuid, text, text, text, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- upsert_assessment
-- ---------------------------------------------------------------------------

-- Accepts the full Mizukanvas assessment envelope. Creates or updates the
-- linked Mizusuite task and returns:
--   { "status": "ok" | "conflict" | "task_missing",
--     "task_id": uuid, "assessment_id": uuid, "recreated": bool,
--     "conflicts": [{ id, field, base, local, remote }] }
--
-- Canvas-owned task fields are title, due_at, has_time, project (the course)
-- and notes. A field is only written when the task still matches the base
-- payload. If both Canvas and the user changed it, the task keeps the user's
-- value and an assessment_conflicts row is created instead.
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
        v_user, v_title, coalesce(p_notes, ''), v_course_name, v_due_at, v_has_time,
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
      v_user, v_title, coalesce(p_notes, ''), v_course_name, v_due_at, v_has_time,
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

-- ---------------------------------------------------------------------------
-- resolve_assessment_conflict
-- ---------------------------------------------------------------------------

-- Applies a user's decision to the Mizusuite task. The assessment base advances
-- to the Canvas value (not the resolved value), so an unchanged Canvas page
-- will not reopen the conflict while a changed page still will.
create or replace function public.resolve_assessment_conflict(
  p_conflict_id uuid,
  p_resolution  text,
  p_value       text default null
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_user       uuid := auth.uid();
  v_conflict   public.assessment_conflicts%rowtype;
  v_assessment public.assessments%rowtype;
  v_task       public.tasks%rowtype;
  v_value      text;
  v_remote     jsonb;
begin
  if v_user is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if p_resolution not in ('local', 'remote', 'merged') then
    raise exception 'resolution must be local, remote or merged' using errcode = '22023';
  end if;

  select * into v_conflict
    from public.assessment_conflicts
   where id = p_conflict_id and user_id = v_user
   for update;
  if not found then
    raise exception 'conflict not found' using errcode = 'P0002';
  end if;
  if v_conflict.status = 'resolved' then
    raise exception 'conflict already resolved' using errcode = '22023';
  end if;

  select * into v_assessment
    from public.assessments
   where id = v_conflict.assessment_id and user_id = v_user
   for update;
  if not found then
    raise exception 'assessment not found' using errcode = 'P0002';
  end if;

  select * into v_task
    from public.tasks
   where id = v_assessment.task_id and user_id = v_user
   for update;
  if not found then
    raise exception 'linked task is missing; capture with recreate first'
      using errcode = 'P0002';
  end if;

  v_value := case p_resolution
               when 'local' then v_conflict.local_value
               when 'remote' then v_conflict.remote_value
               else p_value
             end;
  if p_resolution = 'merged' and v_value is null then
    raise exception 'merged resolution requires a value' using errcode = '22023';
  end if;

  v_remote := coalesce(to_jsonb(v_conflict.remote_value), 'null'::jsonb);

  case v_conflict.field
    when 'title' then
      update public.tasks set title = v_value where id = v_task.id;
      update public.assessments
         set base_payload = jsonb_set(base_payload, '{title}', v_remote, true)
       where id = v_assessment.id;
    when 'due_at' then
      update public.tasks
         set due_at = nullif(v_value, '')::timestamptz
       where id = v_task.id;
      update public.assessments
         set base_payload = jsonb_set(base_payload, '{due_at}', v_remote, true)
       where id = v_assessment.id;
    when 'has_time' then
      update public.tasks
         set has_time = coalesce(v_value::boolean, false)
       where id = v_task.id;
      update public.assessments
         set base_payload = jsonb_set(
               base_payload, '{has_time}',
               to_jsonb(coalesce(v_conflict.remote_value, 'false')::boolean), true)
       where id = v_assessment.id;
    when 'project' then
      update public.tasks
         set project = coalesce(nullif(v_value, ''), 'Inbox')
       where id = v_task.id;
      update public.assessments
         set base_payload = jsonb_set(base_payload, '{course_name}', v_remote, true)
       where id = v_assessment.id;
    when 'notes' then
      update public.tasks set notes = coalesce(v_value, '') where id = v_task.id;
      update public.assessments
         set base_notes = v_conflict.remote_value
       where id = v_assessment.id;
    else
      raise exception 'unsupported conflict field %', v_conflict.field
        using errcode = '22023';
  end case;

  update public.assessment_conflicts
     set status = 'resolved',
         resolution = p_resolution,
         resolved_value = v_value,
         resolved_at = now()
   where id = v_conflict.id;

  return jsonb_build_object(
    'status', 'resolved',
    'conflict_id', v_conflict.id,
    'assessment_id', v_assessment.id,
    'task_id', v_task.id,
    'field', v_conflict.field,
    'resolution', p_resolution,
    'value', v_value
  );
end;
$$;

revoke all on function public.resolve_assessment_conflict(uuid, text, text) from public;
grant execute on function public.resolve_assessment_conflict(uuid, text, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- Device pairing
-- ---------------------------------------------------------------------------

-- The code is 12 Crockford base32 characters (about 60 bits). Normalisation
-- strips hyphens/whitespace, upper-cases letters and maps I/L to 1 and O to 0.
-- code_hash is the lowercase hex SHA-256 of that normalised code; the plaintext
-- code is never stored. The refresh token is encrypted in the browser with
-- AES-256-GCM using a PBKDF2-HMAC-SHA-256 key (210,000 iterations, 16-byte
-- salt) and a 12-byte nonce; ciphertext, salt and nonce are standard base64.

create or replace function public.create_device_pairing(
  p_code_hash  text,
  p_ciphertext text,
  p_salt       text,
  p_nonce      text,
  p_expires_at timestamptz
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_id      uuid;
begin
  if v_user_id is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid pairing code hash' using errcode = '22023';
  end if;
  if p_ciphertext is null or p_ciphertext = ''
     or p_salt is null or p_salt = ''
     or p_nonce is null or p_nonce = '' then
    raise exception 'pairing payload is incomplete' using errcode = '22023';
  end if;
  if p_expires_at <= now() or p_expires_at > now() + interval '10 minutes' then
    raise exception 'pairing expiry must be within the next ten minutes'
      using errcode = '22023';
  end if;

  delete from public.device_pairings where user_id = v_user_id;

  insert into public.device_pairings (
    user_id, code_hash, ciphertext, salt, nonce, expires_at
  ) values (
    v_user_id, p_code_hash, p_ciphertext, p_salt, p_nonce, p_expires_at
  ) returning id into v_id;

  return v_id;
end;
$$;

revoke all on function public.create_device_pairing(text, text, text, text, timestamptz)
  from public;
grant execute on function public.create_device_pairing(text, text, text, text, timestamptz)
  to authenticated;

create or replace function public.redeem_device_pairing(p_code_hash text)
returns table (ciphertext text, salt text, nonce text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.device_pairings%rowtype;
begin
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    return;
  end if;

  select * into v_row
    from public.device_pairings
   where code_hash = p_code_hash
   for update;

  if not found then
    return;
  end if;

  if v_row.used_at is not null or v_row.expires_at <= now() or v_row.attempts >= 5 then
    delete from public.device_pairings where id = v_row.id;
    return;
  end if;

  update public.device_pairings
     set attempts = attempts + 1
   where id = v_row.id;

  delete from public.device_pairings where id = v_row.id;
  return query select v_row.ciphertext, v_row.salt, v_row.nonce;
end;
$$;

revoke all on function public.redeem_device_pairing(text) from public;
grant execute on function public.redeem_device_pairing(text) to anon, authenticated;

comment on table public.assessments is
  'Canvas assignment metadata linked to a Mizusuite task. Written by upsert_assessment.';
comment on table public.assessment_conflicts is
  'Three-way conflicts between Canvas, a Mizusuite task and the last synced base.';
comment on table public.device_pairings is
  'One-time, encrypted Supabase session handoff for Mizukanvas devices. RPC access only.';

-- Make the new functions visible to PostgREST immediately.
notify pgrst, 'reload schema';
