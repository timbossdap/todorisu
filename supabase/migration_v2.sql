-- Migration v2: tags, repeating tasks, and timed due dates
-- Run this in Supabase SQL Editor: Project -> SQL Editor -> New query -> paste -> Run
-- Safe to run more than once.

alter table tasks add column if not exists tags text[] default '{}';
alter table tasks add column if not exists recurrence_rule text;
alter table tasks add column if not exists has_time boolean default false;
