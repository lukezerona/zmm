-- Dev/local only: this test rolls back its fixtures and all edits.
begin;

do $$
begin
  if has_function_privilege('anon','public.fill_commissioner_missing_pick(text,uuid,text,text,text,timestamptz,jsonb,uuid)','execute')
    or has_function_privilege('authenticated','public.fill_commissioner_missing_pick(text,uuid,text,text,text,timestamptz,jsonb,uuid)','execute')
    or has_table_privilege('authenticated','public.commissioner_pick_edits','select') then
    raise exception 'Browser roles must not have commissioner write or audit privileges.';
  end if;
end;
$$;

insert into auth.users (id,email) values ('70261001-0000-4000-8000-000000000001','commissioner-pick-fixture@example.invalid');
insert into public.zbowl_seasons (season_key,season_year,label,is_practice,published,entries_lock_at)
values ('missing-pick-transaction-test',2098,'Rollback fixture',true,true,now()+interval '1 hour');
insert into public.zbowl_games
  (season_key,game_key,title,kickoff_at,round_number,sort_order,top_team,bottom_team,status)
select 'missing-pick-transaction-test', k, k, now()+t, 0, i,
  '{"id":"a","name":"Team A"}', '{"id":"b","name":"Team B"}', s
from (values ('future',interval '2 hours',0,'scheduled'),
  ('saved',interval '3 hours',1,'scheduled'),
  ('live',interval '4 hours',2,'live'),
  ('past',interval '-1 hour',3,'scheduled')) f(k,t,i,s);
insert into public.zbowl_games
  (season_key,game_key,title,kickoff_at,round_number,sort_order,top_team,bottom_team,top_from,bottom_from,status)
values
  ('missing-pick-transaction-test','future-b','Feeder B',now()+interval '3 hours',1,4,
    '{"id":"c","name":"Team C"}','{"id":"d","name":"Team D"}',null,null,'scheduled'),
  ('missing-pick-transaction-test','semifinal','Semifinal',now()+interval '6 hours',2,5,
    null,null,'future','future-b','scheduled'),
  ('missing-pick-transaction-test','started-semifinal','Started semifinal',now()-interval '1 minute',2,6,
    null,null,'future','future-b','scheduled');
insert into public.zbowl_entries (id,season_key,user_id,display_name,picks,tiebreaker_total)
values ('70261001-0000-4000-8000-000000000002','missing-pick-transaction-test',
  '70261001-0000-4000-8000-000000000001','Test Bowl','{"saved":"b"}',150);
update public.zbowl_seasons set entries_lock_at=now()-interval '1 hour' where season_key='missing-pick-transaction-test';

update public.espn_sync_config set season_year=2098,lifecycle_override='picks_open',entry_deadline_override=now()-interval '1 hour'
where source='mens-college-basketball';
insert into public.espn_games (espn_event_id,season_year,starts_at,event_name,tournament_headline,region,round_code,round_number,
  status_state,completed,home_team_id,home_team_name,home_team_seed,away_team_id,away_team_name,away_team_seed,source_hash,source_updated_at)
select concat('commissioner-fixture-',r,'-',i),2098,now()+case when r='east' and i in (1,2) then interval '2 hours' else interval '-1 hour' end,
  'Fixture','NCAA Men''s Basketball Championship',r,'ROUND_OF_64',1,
  case when r='east' and i=2 then 'in' else 'pre' end,false,
  concat(r,'-h',i),'Home',(array[1,8,5,4,6,3,7,2])[i],
  concat(r,'-a',i),'Away',17-(array[1,8,5,4,6,3,7,2])[i],'fixture',now()
from unnest(array['east','west','midwest','south']) r cross join generate_series(1,8) i;
insert into public.brackets (id,user_id,season_year,display_name,picks,tiebreaker_total)
values ('70261001-0000-4000-8000-000000000003','70261001-0000-4000-8000-000000000001',2098,'Test ZMM','{"south-r1-0":"team:south-h1"}',151);

set local role service_role;
do $$
declare
  actor uuid := '70261001-0000-4000-8000-000000000001';
  bowl uuid := '70261001-0000-4000-8000-000000000002';
  zmm uuid := '70261001-0000-4000-8000-000000000003';
  blank_bowl jsonb := '{"saved":"b"}';
  first_feeder_saved jsonb := '{"saved":"b","future":"a"}';
  both_feeders_saved jsonb := '{"saved":"b","future":"a","future-b":"c"}';
  blank_zmm jsonb := '{"south-r1-0":"team:south-h1"}';
  g record;
begin
  for g in select game_key,kickoff_at from public.zbowl_games
    where season_key='missing-pick-transaction-test' and game_key in ('saved','live','past','semifinal') loop
    begin
      perform public.fill_commissioner_missing_pick('z-bowl',bowl,g.game_key,'a',g.game_key,g.kickoff_at,blank_bowl,actor);
      raise exception 'Bowl accepted an existing pick or a game that started: %',g.game_key;
    exception when check_violation then null;
    end;
  end loop;
  begin
    update public.zbowl_entries set picks = picks || '{"future":"b"}' where id=bowl;
    raise exception 'A generic service update skipped the closed-entry trigger.';
  exception when check_violation then null;
  end;
  select kickoff_at into g from public.zbowl_games where season_key='missing-pick-transaction-test' and game_key='future';
  begin
    perform public.fill_commissioner_missing_pick('z-bowl',bowl,'future','c','future',g.kickoff_at,blank_bowl,actor);
    raise exception 'Bowl accepted an invalid team.';
  exception when check_violation then null;
  end;
  begin
    perform public.fill_commissioner_missing_pick('z-bowl',bowl,'future','a','future',g.kickoff_at,'{}',actor);
    raise exception 'Bowl accepted a stale bracket.';
  exception when check_violation then null;
  end;
  perform public.fill_commissioner_missing_pick('z-bowl',bowl,'future','a','future',g.kickoff_at,blank_bowl,actor);
  select kickoff_at into g from public.zbowl_games where season_key='missing-pick-transaction-test' and game_key='semifinal';
  begin
    perform public.fill_commissioner_missing_pick('z-bowl',bowl,'semifinal','a','semifinal',g.kickoff_at,first_feeder_saved,actor);
    raise exception 'Bowl accepted a semifinal pick before both feeder picks were saved.';
  exception when check_violation then null;
  end;
  select kickoff_at into g from public.zbowl_games where season_key='missing-pick-transaction-test' and game_key='future-b';
  perform public.fill_commissioner_missing_pick('z-bowl',bowl,'future-b','c','future-b',g.kickoff_at,first_feeder_saved,actor);
  select kickoff_at into g from public.zbowl_games where season_key='missing-pick-transaction-test' and game_key='started-semifinal';
  begin
    perform public.fill_commissioner_missing_pick('z-bowl',bowl,'started-semifinal','a','started-semifinal',g.kickoff_at,both_feeders_saved,actor);
    raise exception 'Bowl accepted a projected semifinal pick after kickoff.';
  exception when check_violation then null;
  end;
  select kickoff_at into g from public.zbowl_games where season_key='missing-pick-transaction-test' and game_key='semifinal';
  perform public.fill_commissioner_missing_pick('z-bowl',bowl,'semifinal','c','semifinal',g.kickoff_at,both_feeders_saved,actor);
  if not exists (select 1 from public.zbowl_entries where id=bowl and picks=(both_feeders_saved || '{"semifinal":"c"}') and tiebreaker_total=150) then
    raise exception 'Bowl did not preserve the existing pick and tiebreaker.';
  end if;
  select starts_at into g from public.espn_games where espn_event_id='commissioner-fixture-east-2';
  begin
    perform public.fill_commissioner_missing_pick('zmm',zmm,'east-r1-1','team:east-h2','commissioner-fixture-east-2',g.starts_at,blank_zmm,actor);
    raise exception 'ZMM accepted a live game with a future listed tipoff.';
  exception when check_violation then null;
  end;
  select starts_at into g from public.espn_games where espn_event_id='commissioner-fixture-east-1';
  begin
    perform public.fill_commissioner_missing_pick('zmm',zmm,'east-r1-1','team:east-h1','commissioner-fixture-east-1',g.starts_at,blank_zmm,actor);
    raise exception 'ZMM allowed a pick mapped to the wrong game.';
  exception when check_violation then null;
  end;
  perform public.fill_commissioner_missing_pick('zmm',zmm,'east-r1-0','team:east-h1','commissioner-fixture-east-1',g.starts_at,blank_zmm,actor);
  if not exists (select 1 from public.brackets where id=zmm and picks='{"south-r1-0":"team:south-h1","east-r1-0":"team:east-h1"}' and tiebreaker_total=151) then
    raise exception 'ZMM did not preserve the existing pick and tiebreaker.';
  end if;
  if (select count(*) from public.commissioner_pick_edits where bracket_id in (zmm,bowl) and actor_user_id=actor and created_at <= clock_timestamp()) <> 4 then
    raise exception 'Expected four timestamped, successful edits and no audit rows from rejected edits.';
  end if;
end;
$$;

reset role;
update public.zbowl_seasons set entries_lock_at=now()+interval '1 hour',is_practice=false
where season_key='missing-pick-transaction-test';
insert into public.zbowl_games
  (season_key,game_key,title,kickoff_at,round_number,sort_order,top_team,bottom_team,status)
values ('missing-pick-transaction-test','open-bowl','Open bowl',now()+interval '2 hours',0,7,
  '{"id":"a","name":"Team A"}','{"id":"b","name":"Team B"}','scheduled');
update public.espn_sync_config set lifecycle_override=null,entry_deadline_override=null
where source='mens-college-basketball';
update public.espn_games set starts_at=now()+interval '2 hours'
where season_year=2098 and espn_event_id like 'commissioner-fixture-%';

set local role service_role;
do $$
declare
  actor uuid := '70261001-0000-4000-8000-000000000001';
  bowl uuid := '70261001-0000-4000-8000-000000000002';
  zmm uuid := '70261001-0000-4000-8000-000000000003';
  bowl_picks jsonb;
  zmm_picks jsonb;
  bowl_start timestamptz;
  zmm_start timestamptz;
begin
  select picks into strict bowl_picks from public.zbowl_entries where id=bowl;
  select picks into strict zmm_picks from public.brackets where id=zmm;
  select kickoff_at into strict bowl_start from public.zbowl_games where season_key='missing-pick-transaction-test' and game_key='open-bowl';
  select starts_at into strict zmm_start from public.espn_games where espn_event_id='commissioner-fixture-east-3';
  begin
    perform public.fill_commissioner_missing_pick('z-bowl',bowl,'open-bowl','a','open-bowl',bowl_start,bowl_picks,actor);
    raise exception 'Bowl allowed a commissioner pick before entries were approved.';
  exception when check_violation then null;
  end;
  begin
    perform public.fill_commissioner_missing_pick('zmm',zmm,'east-r1-2','team:east-h3','commissioner-fixture-east-3',zmm_start,zmm_picks,actor);
    raise exception 'ZMM allowed a commissioner pick before entries were approved.';
  exception when check_violation then null;
  end;

  insert into public.zbowl_launches (season_year,field_signature,field_ready_at,approved_at,approved_by)
  values (2098,repeat('a',64),now(),now(),actor);
  insert into public.tournament_launches (season_year,field_signature,field_ready_at,approved_at,approved_by)
  values (2098,repeat('a',64),now(),now(),actor);
  perform public.fill_commissioner_missing_pick('z-bowl',bowl,'open-bowl','a','open-bowl',bowl_start,bowl_picks,actor);
  perform public.fill_commissioner_missing_pick('zmm',zmm,'east-r1-2','team:east-h3','commissioner-fixture-east-3',zmm_start,zmm_picks,actor);
  if not exists (select 1 from public.zbowl_entries where id=bowl and picks=bowl_picks || '{"open-bowl":"a"}')
    or not exists (select 1 from public.brackets where id=zmm and picks=zmm_picks || '{"east-r1-2":"team:east-h3"}') then
    raise exception 'An approved open-entry pick failed to save.';
  end if;
end;
$$;

reset role;
insert into public.zbowl_games
  (season_key,game_key,title,kickoff_at,round_number,sort_order,top_from,bottom_from,is_championship,status)
values ('missing-pick-transaction-test','fixture-final','Championship',now()+interval '8 hours',3,8,'future','future-b',true,'scheduled');
insert into public.espn_games (espn_event_id,season_year,starts_at,event_name,tournament_headline,round_code,round_number,
  status_state,completed,home_team_id,home_team_name,away_team_id,away_team_name,source_hash,source_updated_at)
values ('commissioner-fixture-final',2098,now()+interval '8 hours','Fixture Final','NCAA Men''s Basketball Championship',
  'CHAMPIONSHIP',6,'pre',false,'tbd-home','TBD','tbd-away','TBD','fixture',now());
insert into public.zbowl_entries (id,season_key,user_id,display_name,picks,tiebreaker_total)
values ('70261001-0000-4000-8000-000000000004','missing-pick-transaction-test',
  null,'Unlinked Bowl','{}',null);
insert into public.brackets (id,user_id,season_year,display_name,picks,tiebreaker_total)
values ('70261001-0000-4000-8000-000000000005',null,2098,'Unlinked ZMM','{}',null);
update public.zbowl_seasons set entries_lock_at=now()-interval '1 hour' where season_key='missing-pick-transaction-test';
update public.espn_sync_config set lifecycle_override='picks_open',entry_deadline_override=now()-interval '1 hour'
where source='mens-college-basketball';

set local role service_role;
do $$
declare
  actor uuid := '70261001-0000-4000-8000-000000000001';
  bowl uuid := '70261001-0000-4000-8000-000000000004';
  zmm uuid := '70261001-0000-4000-8000-000000000005';
  bowl_start timestamptz;
  zmm_start timestamptz;
  bowl_first_start timestamptz;
  zmm_first_start timestamptz;
begin
  if has_function_privilege('authenticated','public.fill_commissioner_tiebreaker(text,uuid,integer,text,timestamptz,uuid)','execute')
    or has_function_privilege('anon','public.fill_commissioner_tiebreaker(text,uuid,integer,text,timestamptz,uuid)','execute') then
    raise exception 'Browser roles can call the tiebreaker function directly.';
  end if;
  select kickoff_at into strict bowl_start from public.zbowl_games where season_key='missing-pick-transaction-test' and game_key='fixture-final';
  select starts_at into strict zmm_start from public.espn_games where espn_event_id='commissioner-fixture-final';
  begin
    update public.zbowl_entries set tiebreaker_total=50 where id=bowl;
    raise exception 'A generic update skipped the closed-entry trigger.';
  exception when check_violation then null;
  end;
  begin
    perform public.fill_commissioner_tiebreaker('z-bowl',bowl,-1,'fixture-final',bowl_start,actor);
    raise exception 'The commissioner function accepted a negative tiebreaker.';
  exception when check_violation then null;
  end;
  begin
    perform public.fill_commissioner_tiebreaker('zmm',zmm,100,'commissioner-fixture-final',zmm_start+interval '1 minute',actor);
    raise exception 'The commissioner function accepted a changed championship start.';
  exception when check_violation then null;
  end;
  begin
    update public.zbowl_games set kickoff_at=now()-interval '1 minute'
      where season_key='missing-pick-transaction-test' and game_key='fixture-final';
    perform public.fill_commissioner_tiebreaker('z-bowl',bowl,55,'fixture-final',now()-interval '1 minute',actor);
    raise exception 'The commissioner function accepted a tiebreaker after kickoff.';
  exception when check_violation then null;
  end;
  perform public.fill_commissioner_tiebreaker('z-bowl',bowl,0,'fixture-final',bowl_start,actor);
  perform public.fill_commissioner_tiebreaker('zmm',zmm,149,'commissioner-fixture-final',zmm_start,actor);
  begin
    perform public.fill_commissioner_tiebreaker('z-bowl',bowl,60,'fixture-final',bowl_start,actor);
    raise exception 'The commissioner function overwrote a previously saved zero.';
  exception when check_violation then null;
  end;
  if not exists (select 1 from public.zbowl_entries where id=bowl and picks='{}' and tiebreaker_total=0)
    or not exists (select 1 from public.brackets where id=zmm and picks='{}' and tiebreaker_total=149)
    or (select count(*) from public.commissioner_pick_edits where bracket_id in (bowl,zmm) and matchup_key='tiebreaker') <> 2 then
    raise exception 'Expected saved tiebreakers, no new picks, and two audit records.';
  end if;
  select kickoff_at into strict bowl_first_start from public.zbowl_games
    where season_key='missing-pick-transaction-test' and game_key='future';
  select starts_at into strict zmm_first_start from public.espn_games
    where espn_event_id='commissioner-fixture-east-1';
  perform public.fill_commissioner_missing_pick('z-bowl',bowl,'future','a','future',bowl_first_start,'{}',actor);
  perform public.fill_commissioner_missing_pick('zmm',zmm,'east-r1-0','team:east-h1','commissioner-fixture-east-1',zmm_first_start,'{}',actor);
  if not exists (select 1 from public.zbowl_entries where id=bowl and user_id is null and picks='{"future":"a"}' and tiebreaker_total=0)
    or not exists (select 1 from public.brackets where id=zmm and user_id is null and picks='{"east-r1-0":"team:east-h1"}' and tiebreaker_total=149) then
    raise exception 'Expected saved picks and tiebreakers without assigning either bracket.';
  end if;
end;
$$;
rollback;
select 'Both pools: unlinked blanks, tiebreakers, kickoff locks, projected feeders and audit passed' as result;
