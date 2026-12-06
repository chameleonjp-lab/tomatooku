-- Isolated candidate. Does not turn on the game or change existing verified ranking tables.
begin;
create table private.tomatoku_guest_start_control_v1 (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  first_day date
);
insert into private.tomatoku_guest_start_control_v1(singleton) values(true);
create table private.tomatoku_guest_starts_v1 (
  play_id uuid primary key,
  play_day date not null,
  accepted_at timestamptz not null default statement_timestamp()
);
create index tomatoku_guest_starts_v1_day on private.tomatoku_guest_starts_v1(play_day);
create table private.tomatoku_guest_start_admission_v1 (
  lane integer primary key check (lane between 0 and 7),
  bucket timestamptz not null,
  used integer not null check (used between 0 and 60)
);
alter table private.tomatoku_guest_starts_v1 enable row level security;
alter table private.tomatoku_guest_start_control_v1 enable row level security;
alter table private.tomatoku_guest_start_admission_v1 enable row level security;
revoke all on private.tomatoku_guest_starts_v1,private.tomatoku_guest_start_control_v1,private.tomatoku_guest_start_admission_v1
  from public,anon,authenticated,service_role;

-- The original competition table expires old records, including started
-- runs. Preserve only a one-way proof and timestamp for future named starts;
-- do not retain the run token, player name, transcript, or score.
create table private.tomatoku_named_start_receipts_v1 (
  run_hash bytea primary key check (octet_length(run_hash)=32),
  started_at timestamptz not null
);
create index tomatoku_named_start_receipts_v1_at
  on private.tomatoku_named_start_receipts_v1(started_at);
alter table private.tomatoku_named_start_receipts_v1 enable row level security;
revoke all on private.tomatoku_named_start_receipts_v1 from public,anon,authenticated,service_role;

create function private.remember_tomatoku_verified_start_v1()
returns trigger language plpgsql security definer set search_path='' as $fn$
begin
  if new.status='active' and old.started_at is null and new.started_at is not null and exists (
    select 1 from private.tomatoku_guest_start_control_v1 where singleton and enabled
  ) then
    insert into private.tomatoku_named_start_receipts_v1(run_hash,started_at)
    values (pg_catalog.sha256(pg_catalog.convert_to(new.run_token::text,'UTF8')),new.started_at)
    on conflict (run_hash) do nothing;
  end if;
  return new;
end;
$fn$;
revoke all on function private.remember_tomatoku_verified_start_v1() from public,anon,authenticated,service_role;
create trigger remember_tomatoku_verified_start_v1 after update of started_at on private.tomatoku_runs_v1
  for each row when (new.game_slug='tomatoku_competition_v1')
  execute function private.remember_tomatoku_verified_start_v1();

-- Future dedicated Lab reader can select this. It must replace the current
-- bucket for Tomatoku, not be added to it. No Lab reader is changed here.
create view private.tomatoku_canonical_start_evidence_v1 as
  select 'verified'::text as kind, r.started_at, null::date as guest_day
    from private.tomatoku_runs_v1 r where game_slug='tomatoku_competition_v1' and started_at is not null
  union all
  select 'verified', s.started_at, null::date
    from private.tomatoku_named_start_receipts_v1 s
    where not exists (select 1 from private.tomatoku_runs_v1 r where r.started_at is not null
       and game_slug='tomatoku_competition_v1'
       and pg_catalog.sha256(pg_catalog.convert_to(r.run_token::text,'UTF8'))=s.run_hash)
  union all
  select 'guest', null::timestamptz, play_day from private.tomatoku_guest_starts_v1;
revoke all on private.tomatoku_canonical_start_evidence_v1 from public,anon,authenticated,service_role;

create function public.tomatoku_record_guest_start_batch_v1(p_receipts jsonb)
returns jsonb language plpgsql security definer set search_path='' set lock_timeout='100ms' as $fn$
declare
  cfg private.tomatoku_guest_start_control_v1;
  slot record;
  items jsonb := '{}'::jsonb;
  today date := (statement_timestamp() at time zone 'Asia/Tokyo')::date;
  lane_no integer;
  minute_at timestamptz;
  used_now integer;
  day date;
  event_id uuid;
  event_text text;
  existing_day date;
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
  if jsonb_typeof(p_receipts) is distinct from 'array' or octet_length(p_receipts::text)>6000 then
    return jsonb_build_object('status','invalid');
  end if;
  if jsonb_array_length(p_receipts) not between 1 and 24 then return jsonb_build_object('status','invalid'); end if;
  select * into strict cfg from private.tomatoku_guest_start_control_v1 where singleton;
  if not cfg.enabled or cfg.first_day is null or not exists (
    select 1 from public.games where game_slug='tomatoku_competition_v1' and is_active and submission_mode='verified'
  ) then return jsonb_build_object('status','disabled','retry_after_seconds',300); end if;

  lane_no:=((coalesce(hashtext(p_receipts->0->>'id'),0)::bigint+2147483648) % 8)::integer;
  if not pg_try_advisory_xact_lock(199034102,lane_no) then
    return jsonb_build_object('status','retry','retry_after_seconds',2);
  end if;
  minute_at:=date_trunc('minute',clock_timestamp());
  select used into used_now from private.tomatoku_guest_start_admission_v1 where lane=lane_no and bucket=minute_at;
  used_now:=coalesce(used_now,0);
  for slot in select val from jsonb_array_elements(p_receipts) j(val) order by (val->>'id') collate "C" loop
    event_text:=coalesce(slot.val->>'id','');
    if event_text !~ v_uuid then continue; end if;
    begin
      if jsonb_typeof(slot.val) is distinct from 'object'
        or slot.val-array['id','play_day'] <> '{}'::jsonb
        or coalesce(slot.val->>'play_day','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      then raise exception using errcode='PT400'; end if;
      event_id:=event_text::uuid;
      day:=(slot.val->>'play_day')::date;
      select play_day into existing_day from private.tomatoku_guest_starts_v1 where play_id=event_id;
      if found then
        items:=items||jsonb_build_object(event_text,case when day=existing_day then 'accepted' else 'invalid' end);
      elsif day > today or day < cfg.first_day or used_now>=60 then
        items:=items||jsonb_build_object(event_text,'retry');
      else
        insert into private.tomatoku_guest_starts_v1(play_id,play_day) values(event_id,day) on conflict do nothing;
        if found then
          used_now:=used_now+1;
          items:=items||jsonb_build_object(event_text,'accepted');
        else
          select play_day into existing_day from private.tomatoku_guest_starts_v1 where play_id=event_id;
          items:=items||jsonb_build_object(event_text,case when day=existing_day then 'accepted' else 'invalid' end);
        end if;
      end if;
    exception
      when sqlstate 'PT400' or invalid_datetime_format or datetime_field_overflow then
        items:=items||jsonb_build_object(event_text,'invalid');
      when lock_not_available or serialization_failure or deadlock_detected then
        items:=items||jsonb_build_object(event_text,'retry');
    end;
  end loop;
  insert into private.tomatoku_guest_start_admission_v1(lane,bucket,used) values(lane_no,minute_at,used_now)
  on conflict(lane) do update set bucket=excluded.bucket,used=excluded.used;
  return jsonb_build_object('status','processed','items',items);
end;
$fn$;
revoke all on function public.tomatoku_record_guest_start_batch_v1(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.tomatoku_record_guest_start_batch_v1(jsonb) to anon;
notify pgrst,'reload schema';
commit;
