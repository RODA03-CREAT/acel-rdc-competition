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
    select opens_at, closes_at
    into v_open_at, v_close_at
    from public.round_settings
    where stage = p_stage
    for share;
    if not found or v_open_at is null or v_close_at is null then
      raise exception 'round_window_required';
    end if;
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

create or replace function public.register_candidate(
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
  if not exists (
    select 1 from auth.users
    where id = auth.uid() and email_confirmed_at is not null
  ) then
    raise exception 'email_verification_required' using errcode = '42501';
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

revoke all on function public.admin_schedule_performance(uuid, text, timestamptz, text)
  from public, anon, authenticated;
revoke all on function public.register_candidate(text, text, text, text, text)
  from public, anon;
revoke all on function public.admin_adjust_score(uuid, text, text, bigint, text, text, boolean)
  from public, anon;
grant execute on function public.register_candidate(text, text, text, text, text)
  to authenticated;
grant execute on function public.admin_adjust_score(uuid, text, text, bigint, text, text, boolean)
  to authenticated;

comment on table public.performances is
  'Legacy per-candidate performance schedules; retained for historical records and no longer used for vote-window enforcement.';
