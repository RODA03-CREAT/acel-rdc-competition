alter table public.candidates
  add column requested_candidate_number text
    check (
      requested_candidate_number is null
      or (
        char_length(trim(requested_candidate_number)) between 1 and 32
        and requested_candidate_number ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$'
      )
    );

create unique index candidates_candidate_number_ci_unique
  on public.candidates (lower(candidate_number))
  where candidate_number is not null;

drop function public.register_candidate(text, text, text, text);

create function public.register_candidate(
  p_full_name text,
  p_discipline text,
  p_bio text,
  p_phone text,
  p_requested_candidate_number text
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
    or char_length(trim(p_phone)) not between 6 and 32
    or (
      p_requested_candidate_number is not null
      and (
        char_length(trim(p_requested_candidate_number)) not between 1 and 32
        or trim(p_requested_candidate_number) !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$'
      )
    ) then
    raise exception 'invalid_candidate_profile';
  end if;
  insert into public.candidates(
    user_id, full_name, discipline, bio, phone, requested_candidate_number
  )
  values (
    auth.uid(),
    trim(p_full_name),
    p_discipline,
    trim(coalesce(p_bio, '')),
    trim(p_phone),
    nullif(trim(p_requested_candidate_number), '')
  )
  returning id into v_id;
  insert into public.stage_scores(candidate_id, stage)
  values (v_id, 'semifinal'), (v_id, 'final');
  return v_id;
end;
$$;

create or replace function public.candidate_update_profile(
  p_full_name text,
  p_bio text,
  p_phone text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if char_length(trim(p_full_name)) not between 2 and 120
    or char_length(coalesce(p_bio, '')) > 500
    or char_length(trim(p_phone)) not between 6 and 32 then
    raise exception 'invalid_candidate_profile';
  end if;
  update public.candidates
  set full_name = trim(p_full_name),
      bio = trim(coalesce(p_bio, '')),
      phone = trim(p_phone),
      updated_at = now()
  where user_id = auth.uid()
    and status <> 'disabled';
  if not found then
    raise exception 'candidate_profile_not_editable';
  end if;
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
  where user_id = auth.uid()
    and status <> 'disabled';
  if not found then
    raise exception 'candidate_profile_not_editable';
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
    'requestedNumber', requested_candidate_number,
    'discipline', discipline,
    'bio', bio,
    'phone', phone,
    'photoPath', photo_path,
    'status', status
  )
  from public.candidates
  where user_id = auth.uid();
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
    'requestedNumber', c.requested_candidate_number,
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

create or replace function public.admin_set_candidate_number(
  p_candidate_id uuid,
  p_candidate_number text,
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
  if char_length(trim(coalesce(p_candidate_number, ''))) not between 1 and 32
    or trim(p_candidate_number) !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$'
    or char_length(trim(coalesce(p_reason, ''))) not between 5 and 500 then
    raise exception 'invalid_candidate_number_or_reason';
  end if;
  select jsonb_build_object(
    'candidateNumber', candidate_number,
    'requestedCandidateNumber', requested_candidate_number
  )
  into v_before
  from public.candidates
  where id = p_candidate_id
  for update;
  if not found then
    raise exception 'candidate_not_found';
  end if;
  if exists (
    select 1
    from public.candidates
    where lower(candidate_number) = lower(trim(p_candidate_number))
      and id <> p_candidate_id
  ) then
    raise exception 'candidate_number_in_use';
  end if;
  update public.candidates
  set candidate_number = trim(p_candidate_number),
      requested_candidate_number = null,
      updated_at = now()
  where id = p_candidate_id
  returning candidate_number into v_number;
  insert into public.audit_log(
    admin_user_id, action, entity_type, entity_id, before_value, after_value, reason
  )
  values (
    auth.uid(),
    'candidate_number_changed',
    'candidate',
    p_candidate_id::text,
    v_before,
    jsonb_build_object('candidateNumber', v_number, 'requestedCandidateNumber', null),
    trim(p_reason)
  );
  return v_number;
end;
$$;

revoke all on function public.register_candidate(text, text, text, text, text) from public, anon;
grant execute on function public.register_candidate(text, text, text, text, text) to authenticated;
revoke all on function public.candidate_update_profile(text, text, text) from public, anon;
grant execute on function public.candidate_update_profile(text, text, text) to authenticated;
revoke all on function public.admin_set_candidate_number(uuid, text, text) from public, anon;
grant execute on function public.admin_set_candidate_number(uuid, text, text) to authenticated;
