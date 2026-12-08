-- Share the day-before delivery slot so an account cannot get both versions.
alter table public.bracket_reminder_deliveries
  drop constraint bracket_reminder_deliveries_brackets_check,
  add constraint bracket_reminder_deliveries_brackets_check
    check (
      cardinality(bracket_ids) = cardinality(bracket_names)
      and (cardinality(bracket_ids) > 0 or reminder_stage = 'tomorrow')
    );
