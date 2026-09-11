-- Nidan demo schema. Paste into Supabase Dashboard -> SQL Editor -> Run.
-- Safe to re-run.

create extension if not exists vector with schema extensions;

-- ---------------------------------------------------------------------------
-- Patients
-- ---------------------------------------------------------------------------
create table if not exists public.patients (
  id                 uuid primary key default gen_random_uuid(),
  full_name          text not null,
  age                int check (age between 0 and 130),
  gender             text,
  phone              text,
  abha_id            text unique,
  preferred_language text not null default 'en',
  auth_method        text not null check (auth_method in ('abha', 'aadhaar_face', 'face_id')),
  face_embedding     extensions.vector(128),   -- face-api.js descriptor; never readable by clients
  created_at         timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Intakes (one per OPD visit)
-- ---------------------------------------------------------------------------
create table if not exists public.intakes (
  id                   uuid primary key default gen_random_uuid(),
  token_no             bigint generated always as identity,
  patient_id           uuid not null references public.patients (id) on delete cascade,
  status               text not null default 'in_progress'
                         check (status in ('in_progress', 'waiting', 'in_consultation', 'completed')),
  medical_system       text not null default 'allopathic'
                         check (medical_system in ('allopathic', 'ayurvedic', 'integrative')),
  language             text not null default 'en',
  input_mode           text,                         -- voice | icons | text
  transcript_original  text,
  transcript_english   text,
  symptoms             jsonb not null default '[]',
  answers              jsonb not null default '{}',  -- deterministic question engine answers
  ayush                jsonb,                        -- computed Dashavidha / Prakriti scores
  documents            jsonb not null default '[]',  -- OCR output only; raw images are never stored
  triage_level         text not null default 'green' check (triage_level in ('red', 'amber', 'green')),
  triage_rank          int generated always as (
                         case triage_level when 'red' then 0 when 'amber' then 1 else 2 end) stored,
  red_flags            jsonb not null default '[]',
  summary              jsonb,                        -- Gemini doctor summary
  doctor_notes         text,
  final_diagnosis      text,
  signed_off_by        text,
  signed_off_at        timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create index if not exists intakes_queue_idx on public.intakes (status, triage_rank, created_at);
create index if not exists intakes_patient_idx on public.intakes (patient_id);

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists intakes_touch on public.intakes;
create trigger intakes_touch before update on public.intakes
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Face matching: runs inside the DB so embeddings never leave it
-- ---------------------------------------------------------------------------
create or replace function public.match_face(query extensions.vector(128), max_distance float default 0.5)
returns table (
  id uuid, full_name text, age int, gender text, phone text,
  abha_id text, preferred_language text, distance float
)
language sql stable security definer
set search_path = public, extensions
as $$
  select p.id, p.full_name, p.age, p.gender, p.phone, p.abha_id, p.preferred_language,
         (p.face_embedding <-> query)::float as distance
  from public.patients p
  where p.face_embedding is not null
    and (p.face_embedding <-> query) < max_distance
  order by p.face_embedding <-> query
  limit 1;
$$;

grant execute on function public.match_face(extensions.vector, float) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Row level security.
-- DEMO ONLY: the anon key can read/write everything except face embeddings.
-- For production put doctors behind Supabase Auth and scope these policies.
-- ---------------------------------------------------------------------------
alter table public.patients enable row level security;
alter table public.intakes  enable row level security;

drop policy if exists "demo patients select" on public.patients;
drop policy if exists "demo patients insert" on public.patients;
drop policy if exists "demo patients update" on public.patients;
create policy "demo patients select" on public.patients for select to anon, authenticated using (true);
create policy "demo patients insert" on public.patients for insert to anon, authenticated with check (true);
create policy "demo patients update" on public.patients for update to anon, authenticated using (true) with check (true);

drop policy if exists "demo intakes all" on public.intakes;
create policy "demo intakes all" on public.intakes for all to anon, authenticated using (true) with check (true);

-- Biometric column is write-only for clients: grant SELECT on every other column.
revoke select on public.patients from anon, authenticated;
grant select (id, full_name, age, gender, phone, abha_id, preferred_language, auth_method, created_at)
  on public.patients to anon, authenticated;

-- Realtime feed for the doctor's live queue
do $$
begin
  alter publication supabase_realtime add table public.intakes;
exception when duplicate_object then null;
end $$;
