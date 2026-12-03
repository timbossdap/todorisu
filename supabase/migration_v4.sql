-- Migration v4: custom reminder timestamps + idempotent catch-up for v2/v3
-- Run this in Supabase SQL Editor: Project -> SQL Editor -> New query -> paste -> Run
-- Safe to run more than once.

alter table tasks add column if not exists tags text[] default '{}';
alter table tasks add column if not exists recurrence_rule text;
alter table tasks add column if not exists has_time boolean default false;
alter table tasks add column if not exists completed_at timestamptz;
alter table tasks add column if not exists reminder_minutes_before int default 0;
alter table tasks add column if not exists reminder_at timestamptz;

-- Reminder workers look up incomplete tasks with a due date or reminder.
create index if not exists tasks_reminder_at_idx
  on tasks (user_id, reminder_at)
  where completed = false and reminder_at is not null;
