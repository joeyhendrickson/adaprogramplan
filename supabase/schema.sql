-- ============================================================
-- CSCC ADA Program Plan — Edit History Schema for Supabase
-- Run in: Supabase Dashboard → SQL Editor → New query
-- ============================================================

create extension if not exists "pgcrypto";

-- Drop prior attempt if re-running (safe for fresh setup)
drop view if exists public.current_edit_version;
drop view if exists public.edit_history;
drop function if exists public.restore_edit_version(uuid, text, text);
drop function if exists public.create_edit_version(jsonb, text, text, text);
drop function if exists public.count_changed_fields(jsonb, jsonb);
drop function if exists public.count_non_empty_fields(jsonb);
drop table if exists public.edit_versions;

-- ------------------------------------------------------------
-- Main table
-- ------------------------------------------------------------
create table public.edit_versions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default timezone('utc', now()),

  source text not null default 'edit'
    check (source in ('edit', 'upload', 'restore', 'initial', 'save')),

  author text not null default 'Anonymous',
  label text not null default 'Auto-save after text edit',

  fields jsonb not null default '{}'::jsonb,

  field_count integer not null default 0,
  changed_fields integer not null default 0
);

comment on table public.edit_versions is
  'Shared edit history for the CSCC ADA Program Plan website.';

comment on column public.edit_versions.fields is
  'Map of field IDs (slide-XX-field-YY) to user-entered text.';

create index edit_versions_created_at_desc_idx
  on public.edit_versions (created_at desc);

create index edit_versions_source_idx
  on public.edit_versions (source);

create index edit_versions_fields_gin_idx
  on public.edit_versions using gin (fields);

-- ------------------------------------------------------------
-- Views
-- ------------------------------------------------------------
create view public.edit_history as
select
  id,
  created_at,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "createdAt",
  source,
  author,
  label,
  field_count as "fieldCount",
  changed_fields as "changedFields"
from public.edit_versions
order by created_at desc;

create view public.current_edit_version as
select
  id,
  created_at,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "createdAt",
  source,
  author,
  label,
  fields,
  field_count as "fieldCount",
  changed_fields as "changedFields"
from public.edit_versions
order by created_at desc
limit 1;

-- ------------------------------------------------------------
-- Functions
-- ------------------------------------------------------------
create function public.count_non_empty_fields(p_fields jsonb)
returns integer
language sql
immutable
as $$
  select count(*)::integer
  from jsonb_each_text(coalesce(p_fields, '{}'::jsonb))
  where btrim(value) <> '';
$$;

create function public.count_changed_fields(
  p_previous jsonb,
  p_current jsonb
)
returns integer
language sql
immutable
as $$
  with keys as (
    select key
    from jsonb_object_keys(coalesce(p_previous, '{}'::jsonb)) as key
    union
    select key
    from jsonb_object_keys(coalesce(p_current, '{}'::jsonb)) as key
  )
  select count(*)::integer
  from keys
  where coalesce(p_previous ->> key, '') <> coalesce(p_current ->> key, '');
$$;

create function public.create_edit_version(
  p_fields jsonb,
  p_source text default 'edit',
  p_author text default 'Anonymous',
  p_label text default 'Auto-save after text edit'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_previous_fields jsonb := '{}'::jsonb;
  v_row public.edit_versions%rowtype;
begin
  select fields
  into v_previous_fields
  from public.edit_versions
  order by created_at desc
  limit 1;

  if p_source = 'edit'
     and v_previous_fields is not null
     and v_previous_fields = coalesce(p_fields, '{}'::jsonb) then
    return (
      select jsonb_build_object(
        'version', jsonb_build_object(
          'id', id,
          'createdAt', to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
          'source', source,
          'author', author,
          'label', label,
          'fieldCount', field_count,
          'changedFields', changed_fields
        ),
        'unchanged', true
      )
      from public.edit_versions
      order by created_at desc
      limit 1
    );
  end if;

  insert into public.edit_versions (
    source,
    author,
    label,
    fields,
    field_count,
    changed_fields
  )
  values (
    coalesce(nullif(p_source, ''), 'edit'),
    coalesce(nullif(p_author, ''), 'Anonymous'),
    coalesce(nullif(p_label, ''), 'Auto-save after text edit'),
    coalesce(p_fields, '{}'::jsonb),
    public.count_non_empty_fields(p_fields),
    public.count_changed_fields(v_previous_fields, coalesce(p_fields, '{}'::jsonb))
  )
  returning * into v_row;

  return jsonb_build_object(
    'version', jsonb_build_object(
      'id', v_row.id,
      'createdAt', to_char(v_row.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'source', v_row.source,
      'author', v_row.author,
      'label', v_row.label,
      'fieldCount', v_row.field_count,
      'changedFields', v_row.changed_fields
    ),
    'unchanged', false
  );
end;
$$;

create function public.restore_edit_version(
  p_version_id uuid,
  p_author text default 'Anonymous',
  p_label text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_source public.edit_versions%rowtype;
  v_label text;
  v_result jsonb;
begin
  select *
  into v_source
  from public.edit_versions
  where id = p_version_id;

  if not found then
    raise exception 'Version not found';
  end if;

  v_label := coalesce(
    p_label,
    format(
      'Restored version from %s',
      to_char(v_source.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    )
  );

  v_result := public.create_edit_version(
    v_source.fields,
    'restore',
    coalesce(nullif(p_author, ''), 'Anonymous'),
    v_label
  );

  return v_result || jsonb_build_object('fields', v_source.fields);
end;
$$;

-- ------------------------------------------------------------
-- Seed
-- ------------------------------------------------------------
insert into public.edit_versions (
  source,
  author,
  label,
  fields,
  field_count,
  changed_fields
)
select
  'initial',
  'System',
  'Initial blank version',
  '{}'::jsonb,
  0,
  0
where not exists (
  select 1 from public.edit_versions
);

-- ------------------------------------------------------------
-- RLS + grants
-- ------------------------------------------------------------
alter table public.edit_versions enable row level security;

create policy "Public read edit history"
  on public.edit_versions
  for select
  to anon, authenticated
  using (true);

create policy "Public insert edit versions"
  on public.edit_versions
  for insert
  to anon, authenticated
  with check (true);

grant usage on schema public to anon, authenticated;
grant select on public.edit_history to anon, authenticated;
grant select on public.current_edit_version to anon, authenticated;
grant select, insert on public.edit_versions to anon, authenticated;

grant execute on function public.create_edit_version(jsonb, text, text, text)
  to anon, authenticated;

grant execute on function public.restore_edit_version(uuid, text, text)
  to anon, authenticated;

grant execute on function public.count_non_empty_fields(jsonb)
  to anon, authenticated;

grant execute on function public.count_changed_fields(jsonb, jsonb)
  to anon, authenticated;
