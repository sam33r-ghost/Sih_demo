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
  auth_method        text not null,              -- check constraint defined in the v2 section below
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
                         check (medical_system in ('allopathic', 'ayurvedic', 'integrative', 'unani', 'siddha', 'homoeopathy', 'yoga_naturopathy', 'sowa_rigpa')),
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

-- ===========================================================================
-- v2 — SIH26047 additions: patient login + dashboard, records vault, consent,
-- editable summary review, HIS hand-off. Idempotent: re-run the whole file.
-- ===========================================================================
create extension if not exists pgcrypto with schema extensions;

alter table public.patients add column if not exists login_id      text unique;
alter table public.patients add column if not exists password_hash text;      -- bcrypt; never readable by clients
alter table public.patients add column if not exists aadhaar_last4 text;      -- full Aadhaar number is never stored
alter table public.patients drop constraint if exists patients_auth_method_check;
alter table public.patients add constraint patients_auth_method_check
  check (auth_method in ('abha', 'aadhaar_face', 'face_id', 'card_scan', 'password', 'demo'));

alter table public.intakes add column if not exists consent             jsonb;
alter table public.intakes add column if not exists summary_status      text not null default 'draft';
alter table public.intakes add column if not exists summary_reviewed_by text;
alter table public.intakes add column if not exists his_pushed_at       timestamptz;
alter table public.intakes drop constraint if exists intakes_summary_status_check;
alter table public.intakes add constraint intakes_summary_status_check
  check (summary_status in ('draft', 'accepted', 'amended', 'rejected'));
-- the whole AYUSH umbrella (databases created earlier only allowed the first three)
alter table public.intakes drop constraint if exists intakes_medical_system_check;
alter table public.intakes add constraint intakes_medical_system_check
  check (medical_system in ('allopathic', 'ayurvedic', 'integrative', 'unani', 'siddha', 'homoeopathy', 'yoga_naturopathy', 'sowa_rigpa'));

-- Personal health record vault (patient dashboard + chronological timeline for the doctor)
create table if not exists public.medical_records (
  id          uuid primary key default gen_random_uuid(),
  patient_id  uuid not null references public.patients (id) on delete cascade,
  intake_id   uuid references public.intakes (id) on delete set null,
  source      text not null default 'upload' check (source in ('upload', 'checkin')),
  doc_type    text,
  doc_date    date,
  title       text,
  extracted   jsonb not null default '{}',
  thumbnail   text,           -- small JPEG data URL, saved only with the patient's consent
  created_at  timestamptz not null default now()
);
create index if not exists medical_records_patient_idx on public.medical_records (patient_id, doc_date);

-- Structured history pushed to the hospital information system (FHIR bundle per signed-off visit)
create table if not exists public.his_outbox (
  id          uuid primary key default gen_random_uuid(),
  intake_id   uuid references public.intakes (id) on delete cascade,
  patient_id  uuid references public.patients (id) on delete cascade,
  bundle      jsonb not null,
  target      text not null default 'demo-his',
  status      text not null default 'delivered',
  created_at  timestamptz not null default now()
);

alter table public.medical_records enable row level security;
alter table public.his_outbox      enable row level security;
drop policy if exists "demo records all" on public.medical_records;
create policy "demo records all" on public.medical_records for all to anon, authenticated using (true) with check (true);
drop policy if exists "demo outbox all" on public.his_outbox;
create policy "demo outbox all" on public.his_outbox for all to anon, authenticated using (true) with check (true);

-- Re-grant readable patient columns (password_hash and face_embedding stay hidden)
revoke select on public.patients from anon, authenticated;
grant select (id, full_name, age, gender, phone, abha_id, preferred_language, auth_method, created_at, login_id, aadhaar_last4)
  on public.patients to anon, authenticated;

-- Patient ID + password login (patient dashboard). Hashing happens inside Postgres.
create or replace function public.patient_set_credentials(
  p_patient uuid, p_login text, p_password text, p_old_password text default null)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  cur text;
begin
  if length(coalesce(p_password, '')) < 6 then
    raise exception 'Password must be at least 6 characters';
  end if;
  if length(trim(coalesce(p_login, ''))) < 3 then
    raise exception 'Login ID must be at least 3 characters';
  end if;
  select password_hash into cur from public.patients where id = p_patient;
  if not found then
    raise exception 'Patient not found';
  end if;
  if cur is not null and (p_old_password is null or crypt(p_old_password, cur) <> cur) then
    raise exception 'Current password is incorrect';
  end if;
  begin
    update public.patients
       set login_id = lower(trim(p_login)), password_hash = crypt(p_password, gen_salt('bf'))
     where id = p_patient;
  exception when unique_violation then
    raise exception 'This login ID is already taken';
  end;
end $$;

create or replace function public.patient_login(p_login text, p_password text)
returns table (
  id uuid, full_name text, age int, gender text, phone text, abha_id text,
  preferred_language text, auth_method text, login_id text
)
language sql stable security definer
set search_path = public, extensions
as $$
  select p.id, p.full_name, p.age, p.gender, p.phone, p.abha_id, p.preferred_language, p.auth_method, p.login_id
  from public.patients p
  where p.password_hash is not null
    and (p.login_id = lower(trim(p_login)) or p.abha_id = lower(trim(p_login)) or p.phone = trim(p_login))
    and p.password_hash = crypt(p_password, p.password_hash)
  limit 1;
$$;

create or replace function public.patient_has_password(p_patient uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (select 1 from public.patients where id = p_patient and password_hash is not null);
$$;

grant execute on function public.patient_set_credentials(uuid, text, text, text) to anon, authenticated;
grant execute on function public.patient_login(text, text) to anon, authenticated;
grant execute on function public.patient_has_password(uuid) to anon, authenticated;
