create extension if not exists pgcrypto;

create sequence if not exists public.candidate_number_seq start 1;

create table public.user_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin'))
);

create unique index user_roles_single_admin
  on public.user_roles (role);

create table public.candidates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  candidate_number text unique,
  full_name text not null check (char_length(full_name) between 2 and 120),
  discipline text not null check (discipline in ('eloquence', 'slam')),
  bio text not null default '' check (char_length(bio) <= 500),
  phone text not null check (char_length(phone) between 6 and 32),
  photo_path text,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'competing', 'finalist', 'eliminated', 'disabled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.round_settings (
  stage text primary key check (stage in ('semifinal', 'final')),
  opens_at timestamptz,
  closes_at timestamptz,
  timezone text not null default 'Africa/Kinshasa',
  updated_at timestamptz not null default now(),
  check (opens_at is null or closes_at is null or opens_at < closes_at)
);

insert into public.round_settings(stage) values ('semifinal'), ('final')
on conflict (stage) do nothing;

create table public.performances (
  candidate_id uuid not null references public.candidates(id) on delete restrict,
  stage text not null references public.round_settings(stage) on delete restrict,
  scheduled_at timestamptz not null,
  updated_at timestamptz not null default now(),
  primary key (candidate_id, stage)
);

create table public.stage_scores (
  candidate_id uuid not null references public.candidates(id) on delete restrict,
  stage text not null references public.round_settings(stage) on delete restrict,
  votes bigint not null default 0 check (votes >= 0),
  tickets bigint not null default 0 check (tickets >= 0),
  updated_at timestamptz not null default now(),
  primary key (candidate_id, stage)
);

create table public.score_ledger (
  id bigint generated always as identity primary key,
  candidate_id uuid not null references public.candidates(id) on delete restrict,
  stage text not null references public.round_settings(stage) on delete restrict,
  kind text not null check (kind in ('votes', 'tickets')),
  delta bigint not null check (delta <> 0),
  before_count bigint not null check (before_count >= 0),
  after_count bigint not null check (after_count >= 0),
  payment_reference text,
  reason text not null check (char_length(reason) between 5 and 500),
  admin_user_id uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  check (after_count = before_count + delta)
);

create unique index score_ledger_payment_reference_unique
  on public.score_ledger (lower(payment_reference))
  where payment_reference is not null;

create table public.jury_scores (
  candidate_id uuid not null references public.candidates(id) on delete restrict,
  stage text not null references public.round_settings(stage) on delete restrict,
  score numeric(5, 2) not null check (score between 0 and 50),
  updated_by uuid not null references auth.users(id) on delete restrict,
  updated_at timestamptz not null default now(),
  primary key (candidate_id, stage)
);

create table public.tie_break_decisions (
  candidate_id uuid not null references public.candidates(id) on delete restrict,
  stage text not null references public.round_settings(stage) on delete restrict,
  priority integer not null check (priority > 0),
  reason text not null check (char_length(reason) between 5 and 500),
  decided_by uuid not null references auth.users(id) on delete restrict,
  decided_at timestamptz not null default now(),
  primary key (candidate_id, stage),
  unique (stage, priority)
);

create table public.audit_log (
  id bigint generated always as identity primary key,
  admin_user_id uuid not null references auth.users(id) on delete restrict,
  action text not null,
  entity_type text not null,
  entity_id text not null,
  before_value jsonb,
  after_value jsonb,
  reason text not null check (char_length(reason) between 5 and 500),
  created_at timestamptz not null default now()
);

create table public.result_publications (
  id bigint generated always as identity primary key,
  stage text not null references public.round_settings(stage) on delete restrict,
  version integer not null check (version > 0),
  snapshot jsonb not null,
  published_by uuid not null references auth.users(id) on delete restrict,
  reason text not null check (char_length(reason) between 5 and 500),
  published_at timestamptz not null default now(),
  unique (stage, version)
);

create table public.public_refresh_limits (
  refresh_key text primary key check (refresh_key ~ '^[0-9a-f]{64}$'),
  last_refreshed_at timestamptz not null
);

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.user_roles r
    where r.user_id = auth.uid() and r.role = 'admin'
  );
$$;

create or replace function public.prevent_ledger_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'immutable_record';
end;
$$;

create trigger score_ledger_immutable
before update or delete on public.score_ledger
for each row execute function public.prevent_ledger_mutation();

create trigger audit_log_immutable
before update or delete on public.audit_log
for each row execute function public.prevent_ledger_mutation();

create or replace function public.require_admin()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'admin_required' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.register_candidate(
  p_full_name text,
  p_discipline text,
  p_bio text,
  p_phone text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if char_length(trim(p_full_name)) not between 2 and 120
    or p_discipline not in ('eloquence', 'slam')
    or char_length(coalesce(p_bio, '')) > 500
    or char_length(trim(p_phone)) not between 6 and 32 then
    raise exception 'invalid_candidate_profile';
  end if;
  insert into public.candidates(user_id, full_name, discipline, bio, phone)
  values (auth.uid(), trim(p_full_name), p_discipline, trim(coalesce(p_bio, '')), trim(p_phone))
  returning id into v_id;
  insert into public.stage_scores(candidate_id, stage)
  values (v_id, 'semifinal'), (v_id, 'final');
  return v_id;
end;
$$;

create or replace function public.update_candidate_photo(p_photo_path text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null
    or p_photo_path !~ ('^' || auth.uid()::text || '/[A-Za-z0-9._-]+$') then
    raise exception 'invalid_photo_path';
  end if;
  update public.candidates
  set photo_path = p_photo_path, updated_at = now()
  where user_id = auth.uid();
  if not found then
    raise exception 'candidate_profile_required';
  end if;
end;
$$;

create or replace function public.candidate_portal_status()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'id', id,
    'name', full_name,
    'number', candidate_number,
    'status', status
  )
  from public.candidates
  where user_id = auth.uid();
$$;

create or replace function public.can_read_candidate_photo(p_photo_path text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null and (
    public.is_admin()
    or exists (
      select 1 from public.candidates c
      where c.photo_path = p_photo_path and c.user_id = auth.uid()
    )
  ) or exists (
    select 1 from public.candidates c
    where c.photo_path = p_photo_path
      and c.status in ('approved', 'competing', 'finalist')
  );
$$;

create or replace function public.get_public_competition_data(p_refresh_key text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_last timestamptz;
  v_result jsonb;
begin
  if p_refresh_key is null or p_refresh_key !~ '^[0-9a-f]{64}$' then
    raise exception 'refresh_key_required';
  end if;
  delete from public.public_refresh_limits
  where last_refreshed_at < now() - interval '30 days';
  insert into public.public_refresh_limits(refresh_key, last_refreshed_at)
  values (p_refresh_key, '-infinity'::timestamptz)
  on conflict (refresh_key) do nothing;
  select last_refreshed_at into v_last
  from public.public_refresh_limits
  where refresh_key = p_refresh_key
  for update;
  if v_last > '-infinity'::timestamptz and now() - v_last < interval '1 minute' then
    raise exception 'refresh_rate_limited' using errcode = 'P0001';
  end if;
  update public.public_refresh_limits
  set last_refreshed_at = now()
  where refresh_key = p_refresh_key;

  select jsonb_build_object(
    'lastUpdated', now(),
    'stages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'stage', r.stage,
        'opensAt', r.opens_at,
        'closesAt', r.closes_at,
        'timezone', r.timezone
      ) order by r.stage)
      from public.round_settings r
    ), '[]'::jsonb),
    'candidates', coalesce((
      select jsonb_agg(
        case when c.status = 'eliminated' then
          jsonb_build_object(
            'id', c.id,
            'name', c.full_name,
            'status', c.status
          )
        else
          jsonb_build_object(
            'id', c.id,
            'number', c.candidate_number,
            'name', c.full_name,
            'discipline', c.discipline,
            'bio', c.bio,
            'photoPath', c.photo_path,
            'status', c.status,
            'semifinal', public.score_summary(s1.votes, s1.tickets),
            'final', public.score_summary(s2.votes, s2.tickets),
            'performances', jsonb_build_object(
              'semifinal', p1.scheduled_at,
              'final', p2.scheduled_at
            )
          )
        end
        order by c.discipline, c.candidate_number nulls last, c.full_name
      )
      from public.candidates c
      left join public.stage_scores s1 on s1.candidate_id = c.id and s1.stage = 'semifinal'
      left join public.stage_scores s2 on s2.candidate_id = c.id and s2.stage = 'final'
      left join public.performances p1 on p1.candidate_id = c.id and p1.stage = 'semifinal'
      left join public.performances p2 on p2.candidate_id = c.id and p2.stage = 'final'
      where c.status in ('approved', 'competing', 'finalist', 'eliminated')
    ), '[]'::jsonb),
    'officialResults', coalesce((
      select jsonb_object_agg(latest.stage, jsonb_build_object(
        'version', latest.version,
        'publishedAt', latest.published_at,
        'entries', (
          select coalesce(jsonb_agg(entry), '[]'::jsonb)
          from jsonb_array_elements(latest.snapshot) as items(entry)
          where not exists (
            select 1 from public.candidates c
            where c.id::text = entry->>'candidateId'
              and c.status = 'eliminated'
          )
        )
      ))
      from (
        select distinct on (rp.stage) rp.stage, rp.snapshot, rp.version, rp.published_at
        from public.result_publications rp
        order by rp.stage, rp.version desc
      ) latest
    ), '{}'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

create or replace function public.score_summary(p_votes bigint, p_tickets bigint)
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'votes', coalesce(p_votes, 0),
    'tickets', coalesce(p_tickets, 0),
    'votePoints', round(least(coalesce(p_votes, 0)::numeric / 500 * 20, 20), 2),
    'ticketPoints', round(least(coalesce(p_tickets, 0)::numeric / 40 * 30, 30), 2),
    'provisionalPoints',
      round(least(coalesce(p_votes, 0)::numeric / 500 * 20, 20), 2)
      + round(least(coalesce(p_tickets, 0)::numeric / 40 * 30, 30), 2),
    'voteProgress', round(least(coalesce(p_votes, 0)::numeric / 500 * 100, 100), 1)
  );
$$;

create or replace function public.admin_list_candidates()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb;
begin
  perform public.require_admin();
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'number', c.candidate_number,
    'name', c.full_name,
    'discipline', c.discipline,
    'bio', c.bio,
    'phone', c.phone,
    'email', u.email,
    'photoPath', c.photo_path,
    'status', c.status,
    'createdAt', c.created_at,
    'semifinal', public.score_summary(s1.votes, s1.tickets),
    'final', public.score_summary(s2.votes, s2.tickets),
    'jurySemifinal', j1.score,
    'juryFinal', j2.score,
    'performanceSemifinal', p1.scheduled_at,
    'performanceFinal', p2.scheduled_at
  ) order by c.created_at desc), '[]'::jsonb)
  into v_result
  from public.candidates c
  join auth.users u on u.id = c.user_id
  left join public.stage_scores s1 on s1.candidate_id = c.id and s1.stage = 'semifinal'
  left join public.stage_scores s2 on s2.candidate_id = c.id and s2.stage = 'final'
  left join public.jury_scores j1 on j1.candidate_id = c.id and j1.stage = 'semifinal'
  left join public.jury_scores j2 on j2.candidate_id = c.id and j2.stage = 'final'
  left join public.performances p1 on p1.candidate_id = c.id and p1.stage = 'semifinal'
  left join public.performances p2 on p2.candidate_id = c.id and p2.stage = 'final';
  return v_result;
end;
$$;

create or replace function public.admin_set_candidate_status(
  p_candidate_id uuid,
  p_status text,
  p_reason text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before jsonb;
  v_number text;
begin
  perform public.require_admin();
  if p_status not in ('approved', 'competing', 'finalist', 'eliminated', 'disabled')
    or char_length(coalesce(p_reason, '')) not between 5 and 500 then
    raise exception 'invalid_status_or_reason';
  end if;
  select jsonb_build_object('status', status, 'candidateNumber', candidate_number)
  into v_before from public.candidates where id = p_candidate_id for update;
  if not found then raise exception 'candidate_not_found'; end if;
  update public.candidates
  set status = p_status,
      candidate_number = case
        when p_status in ('approved', 'competing', 'finalist') and candidate_number is null
          then 'ACEL-' || nextval('public.candidate_number_seq')::text
        else candidate_number
      end,
      updated_at = now()
  where id = p_candidate_id
  returning candidate_number into v_number;
  insert into public.audit_log(admin_user_id, action, entity_type, entity_id, before_value, after_value, reason)
  values (auth.uid(), 'candidate_status_changed', 'candidate', p_candidate_id::text, v_before,
    jsonb_build_object('status', p_status, 'candidateNumber', v_number), trim(p_reason));
  return v_number;
end;
$$;

create or replace function public.admin_adjust_score(
  p_candidate_id uuid,
  p_stage text,
  p_kind text,
  p_delta bigint,
  p_payment_reference text,
  p_reason text,
  p_allow_closed_correction boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before bigint;
  v_after bigint;
  v_open_at timestamptz;
  v_close_at timestamptz;
begin
  perform public.require_admin();
  if p_stage not in ('semifinal', 'final') or p_kind not in ('votes', 'tickets')
    or p_delta = 0 or char_length(coalesce(p_reason, '')) not between 5 and 500
    or char_length(coalesce(p_payment_reference, '')) > 120 then
    raise exception 'invalid_score_adjustment';
  end if;
  perform 1 from public.candidates
  where id = p_candidate_id and status in ('approved', 'competing', 'finalist')
  for update;
  if not found then raise exception 'candidate_not_competing'; end if;

  if p_kind = 'votes' then
    select r.opens_at,
      case when r.closes_at is null then null
        else least(r.closes_at, p.scheduled_at + interval '15 minutes')
      end
    into v_open_at, v_close_at
    from public.round_settings r
    join public.performances p on p.stage = r.stage and p.candidate_id = p_candidate_id
    where r.stage = p_stage
    for share of r;
    if not found then raise exception 'schedule_required'; end if;
    if v_open_at is null or v_close_at is null then raise exception 'round_window_required'; end if;
    if now() < v_open_at then raise exception 'voting_not_open'; end if;
    if now() > v_close_at and not coalesce(p_allow_closed_correction, false) then
      raise exception 'voting_closed';
    end if;
  end if;

  insert into public.stage_scores(candidate_id, stage)
  values (p_candidate_id, p_stage)
  on conflict (candidate_id, stage) do nothing;
  select case when p_kind = 'votes' then votes else tickets end
  into v_before
  from public.stage_scores
  where candidate_id = p_candidate_id and stage = p_stage
  for update;
  v_after := v_before + p_delta;
  if v_after < 0 then raise exception 'score_cannot_be_negative'; end if;

  update public.stage_scores
  set votes = case when p_kind = 'votes' then v_after else votes end,
      tickets = case when p_kind = 'tickets' then v_after else tickets end,
      updated_at = now()
  where candidate_id = p_candidate_id and stage = p_stage;
  insert into public.score_ledger(
    candidate_id, stage, kind, delta, before_count, after_count,
    payment_reference, reason, admin_user_id
  )
  values (
    p_candidate_id, p_stage, p_kind, p_delta, v_before, v_after,
    nullif(trim(p_payment_reference), ''), trim(p_reason), auth.uid()
  );
  return jsonb_build_object('before', v_before, 'after', v_after);
end;
$$;

create or replace function public.admin_set_jury_score(
  p_candidate_id uuid,
  p_stage text,
  p_score numeric,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before numeric;
begin
  perform public.require_admin();
  if p_stage not in ('semifinal', 'final') or p_score not between 0 and 50
    or char_length(coalesce(p_reason, '')) not between 5 and 500 then
    raise exception 'invalid_jury_score_or_reason';
  end if;
  perform 1 from public.candidates where id = p_candidate_id for update;
  if not found then raise exception 'candidate_not_found'; end if;
  select score into v_before
  from public.jury_scores
  where candidate_id = p_candidate_id and stage = p_stage
  for update;
  insert into public.jury_scores(candidate_id, stage, score, updated_by, updated_at)
  values (p_candidate_id, p_stage, p_score, auth.uid(), now())
  on conflict (candidate_id, stage) do update
  set score = excluded.score, updated_by = excluded.updated_by, updated_at = now();
  insert into public.audit_log(admin_user_id, action, entity_type, entity_id, before_value, after_value, reason)
  values (auth.uid(), 'jury_score_changed', 'jury_score', p_candidate_id::text || ':' || p_stage,
    case when v_before is null then null else jsonb_build_object('score', v_before) end,
    jsonb_build_object('score', p_score), trim(p_reason));
end;
$$;

create or replace function public.admin_set_competition_window(
  p_stage text,
  p_opens_at timestamptz,
  p_closes_at timestamptz,
  p_timezone text,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before jsonb;
begin
  perform public.require_admin();
  if p_stage not in ('semifinal', 'final') or p_opens_at >= p_closes_at
    or not exists (select 1 from pg_timezone_names where name = p_timezone)
    or char_length(coalesce(p_reason, '')) not between 5 and 500 then
    raise exception 'invalid_competition_window';
  end if;
  select jsonb_build_object('opensAt', opens_at, 'closesAt', closes_at, 'timezone', timezone)
  into v_before from public.round_settings where stage = p_stage for update;
  update public.round_settings
  set opens_at = p_opens_at, closes_at = p_closes_at, timezone = p_timezone, updated_at = now()
  where stage = p_stage;
  insert into public.audit_log(admin_user_id, action, entity_type, entity_id, before_value, after_value, reason)
  values (auth.uid(), 'competition_window_changed', 'round', p_stage, v_before,
    jsonb_build_object('opensAt', p_opens_at, 'closesAt', p_closes_at, 'timezone', p_timezone), trim(p_reason));
end;
$$;

create or replace function public.admin_schedule_performance(
  p_candidate_id uuid,
  p_stage text,
  p_scheduled_at timestamptz,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before timestamptz;
begin
  perform public.require_admin();
  if p_stage not in ('semifinal', 'final')
    or char_length(coalesce(p_reason, '')) not between 5 and 500 then
    raise exception 'invalid_performance_schedule';
  end if;
  perform 1 from public.candidates where id = p_candidate_id for update;
  if not found then raise exception 'candidate_not_found'; end if;
  select scheduled_at into v_before from public.performances
  where candidate_id = p_candidate_id and stage = p_stage for update;
  insert into public.performances(candidate_id, stage, scheduled_at)
  values (p_candidate_id, p_stage, p_scheduled_at)
  on conflict (candidate_id, stage) do update
  set scheduled_at = excluded.scheduled_at, updated_at = now();
  insert into public.audit_log(admin_user_id, action, entity_type, entity_id, before_value, after_value, reason)
  values (auth.uid(), 'performance_scheduled', 'performance', p_candidate_id::text || ':' || p_stage,
    case when v_before is null then null else jsonb_build_object('scheduledAt', v_before) end,
    jsonb_build_object('scheduledAt', p_scheduled_at), trim(p_reason));
end;
$$;

create or replace function public.admin_set_tie_break(
  p_candidate_id uuid,
  p_stage text,
  p_priority integer,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before jsonb;
begin
  perform public.require_admin();
  if p_stage not in ('semifinal', 'final') or p_priority <= 0
    or char_length(coalesce(p_reason, '')) not between 5 and 500 then
    raise exception 'invalid_tie_break';
  end if;
  perform 1 from public.candidates where id = p_candidate_id for update;
  if not found then raise exception 'candidate_not_found'; end if;
  select jsonb_build_object('priority', priority, 'reason', reason) into v_before
  from public.tie_break_decisions
  where candidate_id = p_candidate_id and stage = p_stage
  for update;
  insert into public.tie_break_decisions(candidate_id, stage, priority, reason, decided_by, decided_at)
  values (p_candidate_id, p_stage, p_priority, trim(p_reason), auth.uid(), now())
  on conflict (candidate_id, stage) do update
  set priority = excluded.priority, reason = excluded.reason,
      decided_by = excluded.decided_by, decided_at = now();
  insert into public.audit_log(admin_user_id, action, entity_type, entity_id, before_value, after_value, reason)
  values (auth.uid(), 'tie_break_decided', 'candidate_stage', p_candidate_id::text || ':' || p_stage,
    v_before, jsonb_build_object('priority', p_priority), trim(p_reason));
end;
$$;

create or replace function public.admin_publish_results(p_stage text, p_reason text)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_version integer;
  v_snapshot jsonb;
begin
  perform public.require_admin();
  if p_stage not in ('semifinal', 'final')
    or char_length(coalesce(p_reason, '')) not between 5 and 500 then
    raise exception 'invalid_publication';
  end if;
  perform 1 from public.candidates c
  where c.status in ('approved', 'competing', 'finalist')
  order by c.id
  for update;
  if exists (
    select 1 from public.candidates c
    where c.status in ('approved', 'competing', 'finalist')
      and not exists (
        select 1 from public.jury_scores j
        where j.candidate_id = c.id and j.stage = p_stage
      )
  ) then
    raise exception 'jury_scores_incomplete';
  end if;
  if exists (
    with totals as (
      select c.id as candidate_id,
        c.discipline,
        (public.score_summary(s.votes, s.tickets)->>'provisionalPoints')::numeric + j.score as total
      from public.candidates c
      join public.stage_scores s on s.candidate_id = c.id and s.stage = p_stage
      join public.jury_scores j on j.candidate_id = c.id and j.stage = p_stage
      where c.status in ('approved', 'competing', 'finalist')
    ),
    tied_totals as (
      select discipline, total
      from totals
      group by discipline, total
      having count(*) > 1
    )
    select 1
    from totals t
    join tied_totals ties on ties.discipline = t.discipline and ties.total = t.total
    left join public.tie_break_decisions tb
      on tb.candidate_id = t.candidate_id and tb.stage = p_stage
    where tb.candidate_id is null
  ) then
    raise exception 'unresolved_tie';
  end if;
  select coalesce(max(version), 0) + 1 into v_version
  from public.result_publications where stage = p_stage;
  select coalesce(jsonb_agg(jsonb_build_object(
    'rank', ranked.rank,
    'candidateId', ranked.candidate_id,
    'candidateNumber', ranked.candidate_number,
    'name', ranked.full_name,
    'discipline', ranked.discipline,
    'votes', ranked.votes,
    'tickets', ranked.tickets,
    'votePoints', ranked.vote_points,
    'ticketPoints', ranked.ticket_points,
    'juryPoints', ranked.jury_score,
    'totalPoints', ranked.total_points,
    'tieBreakPriority', ranked.tie_priority
  ) order by ranked.rank), '[]'::jsonb)
  into v_snapshot
  from (
    select row_number() over (partition by c.discipline
      order by
        (coalesce(public.score_summary(s.votes, s.tickets)->>'provisionalPoints', '0'))::numeric
          + coalesce(j.score, 0) desc,
        tb.priority
    ) as rank,
    c.id as candidate_id,
    c.candidate_number,
    c.full_name,
    c.discipline,
    coalesce(s.votes, 0) as votes,
    coalesce(s.tickets, 0) as tickets,
    (public.score_summary(s.votes, s.tickets)->>'votePoints')::numeric as vote_points,
    (public.score_summary(s.votes, s.tickets)->>'ticketPoints')::numeric as ticket_points,
    j.score as jury_score,
    round((public.score_summary(s.votes, s.tickets)->>'provisionalPoints')::numeric + coalesce(j.score, 0), 2) as total_points,
    tb.priority as tie_priority
    from public.candidates c
    left join public.stage_scores s on s.candidate_id = c.id and s.stage = p_stage
    left join public.jury_scores j on j.candidate_id = c.id and j.stage = p_stage
    left join public.tie_break_decisions tb on tb.candidate_id = c.id and tb.stage = p_stage
    where c.status in ('approved', 'competing', 'finalist')
  ) ranked;
  insert into public.result_publications(stage, version, snapshot, published_by, reason)
  values (p_stage, v_version, v_snapshot, auth.uid(), trim(p_reason));
  insert into public.audit_log(admin_user_id, action, entity_type, entity_id, after_value, reason)
  values (auth.uid(), 'results_published', 'round', p_stage,
    jsonb_build_object('version', v_version), trim(p_reason));
  return v_version;
end;
$$;

create or replace function public.admin_get_audit_log()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_result jsonb;
begin
  perform public.require_admin();
  select coalesce(jsonb_agg(to_jsonb(a) order by a.created_at desc), '[]'::jsonb)
  into v_result   from (select * from public.audit_log order by created_at desc) a;
  return v_result;
end;
$$;

create or replace function public.admin_get_score_ledger()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_result jsonb;
begin
  perform public.require_admin();
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', l.id, 'candidateId', l.candidate_id, 'candidateNumber', c.candidate_number,
    'candidateName', c.full_name, 'stage', l.stage, 'kind', l.kind, 'delta', l.delta,
    'before', l.before_count, 'after', l.after_count, 'paymentReference', l.payment_reference,
    'reason', l.reason, 'adminUserId', l.admin_user_id, 'createdAt', l.created_at
  ) order by l.created_at desc), '[]'::jsonb)
  into v_result
  from (select * from public.score_ledger order by created_at desc) l
  join public.candidates c on c.id = l.candidate_id;
  return v_result;
end;
$$;

create or replace function public.admin_get_round_settings()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_result jsonb;
begin
  perform public.require_admin();
  select coalesce(jsonb_agg(jsonb_build_object(
    'stage', stage, 'opensAt', opens_at, 'closesAt', closes_at, 'timezone', timezone
  ) order by stage), '[]'::jsonb) into v_result
  from public.round_settings;
  return v_result;
end;
$$;

alter table public.user_roles enable row level security;
alter table public.candidates enable row level security;
alter table public.round_settings enable row level security;
alter table public.performances enable row level security;
alter table public.stage_scores enable row level security;
alter table public.score_ledger enable row level security;
alter table public.jury_scores enable row level security;
alter table public.tie_break_decisions enable row level security;
alter table public.audit_log enable row level security;
alter table public.result_publications enable row level security;
alter table public.public_refresh_limits enable row level security;

create policy "Admins can read roles" on public.user_roles for select to authenticated using (public.is_admin());
create policy "Admins can read candidates" on public.candidates for select to authenticated using (public.is_admin());
create policy "Candidates can read their own profile" on public.candidates for select to authenticated using (user_id = auth.uid());
create policy "Admins can manage candidates" on public.candidates for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Admins can read round settings" on public.round_settings for select to authenticated using (public.is_admin());
create policy "Admins can manage round settings" on public.round_settings for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Admins can read performances" on public.performances for select to authenticated using (public.is_admin());
create policy "Admins can manage performances" on public.performances for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Admins can read stage scores" on public.stage_scores for select to authenticated using (public.is_admin());
create policy "Admins can read score ledger" on public.score_ledger for select to authenticated using (public.is_admin());
create policy "Admins can read jury scores" on public.jury_scores for select to authenticated using (public.is_admin());
create policy "Admins can read tie breaks" on public.tie_break_decisions for select to authenticated using (public.is_admin());
create policy "Admins can read audit log" on public.audit_log for select to authenticated using (public.is_admin());
create policy "Admins can read publications" on public.result_publications for select to authenticated using (public.is_admin());
create policy "Admins can read refresh limits" on public.public_refresh_limits for select to authenticated using (public.is_admin());

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('candidate-photos', 'candidate-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

create policy "Candidates upload own profile photos"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'candidate-photos'
  and (storage.foldername(name))[1] = auth.uid()::text
  and (metadata->>'mimetype') in ('image/jpeg', 'image/png', 'image/webp')
  and coalesce((metadata->>'size')::bigint, 0) <= 5242880
);

create policy "Candidates and public profiles read approved photos"
on storage.objects for select to anon, authenticated
using (
  bucket_id = 'candidate-photos'
  and public.can_read_candidate_photo(name)
);

create policy "Candidates update own profile photos"
on storage.objects for update to authenticated
using (bucket_id = 'candidate-photos' and (storage.foldername(name))[1] = auth.uid()::text)
with check (bucket_id = 'candidate-photos' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "Candidates delete own profile photos"
on storage.objects for delete to authenticated
using (bucket_id = 'candidate-photos' and (storage.foldername(name))[1] = auth.uid()::text);

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
grant usage on schema public to anon, authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.register_candidate(text, text, text, text) to authenticated;
grant execute on function public.update_candidate_photo(text) to authenticated;
grant execute on function public.candidate_portal_status() to authenticated;
grant execute on function public.can_read_candidate_photo(text) to anon, authenticated;
revoke all on function public.get_public_competition_data(text) from public, anon, authenticated;
grant execute on function public.get_public_competition_data(text) to service_role;
grant execute on function public.admin_list_candidates() to authenticated;
grant execute on function public.admin_set_candidate_status(uuid, text, text) to authenticated;
grant execute on function public.admin_adjust_score(uuid, text, text, bigint, text, text, boolean) to authenticated;
grant execute on function public.admin_set_jury_score(uuid, text, numeric, text) to authenticated;
grant execute on function public.admin_set_competition_window(text, timestamptz, timestamptz, text, text) to authenticated;
grant execute on function public.admin_schedule_performance(uuid, text, timestamptz, text) to authenticated;
grant execute on function public.admin_set_tie_break(uuid, text, integer, text) to authenticated;
grant execute on function public.admin_publish_results(text, text) to authenticated;
grant execute on function public.admin_get_audit_log() to authenticated;
grant execute on function public.admin_get_score_ledger() to authenticated;
grant execute on function public.admin_get_round_settings() to authenticated;

comment on table public.score_ledger is 'Append-only audit trail for manual vote and ticket changes. Never stores payment evidence.';
comment on table public.public_refresh_limits is 'Server-enforced one-minute public refresh gate keyed by a client-persisted random UUID.';
