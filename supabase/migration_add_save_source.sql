-- Allow explicit manual saves with source = 'save'
alter table public.edit_versions drop constraint if exists edit_versions_source_check;

alter table public.edit_versions
  add constraint edit_versions_source_check
  check (source in ('edit', 'upload', 'restore', 'initial', 'save'));
