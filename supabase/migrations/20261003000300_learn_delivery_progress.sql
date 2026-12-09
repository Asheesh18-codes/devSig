-- The delivery worker records item refs before settling a successful send.
-- Keep the delivery status and Learn progress in the same transaction.
create or replace function public.record_sent_learn_progress()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into public.learn_progress as progress (user_id, item_id, sent_at)
  select new.user_id, item.id, new.sent_at
    from public.delivery_items delivered
    join public.learn_items item on item.id::text = delivered.ref
   where delivered.delivery_id = new.id
     and delivered.user_id = new.user_id
     and delivered.module = 'learn'
     and delivered.item_type = 'question'
  on conflict (user_id, item_id) do update
    set sent_at = excluded.sent_at
    where progress.sent_at is null;
  return new;
end;
$$;

drop trigger if exists deliveries_record_sent_learn_progress on public.deliveries;
create trigger deliveries_record_sent_learn_progress
  after update of status on public.deliveries
  for each row
  when (
    new.status = 'sent' and new.sent_at is not null
    and new.kind in ('scheduled', 'manual') and 'learn' = any(new.modules)
  )
  execute function public.record_sent_learn_progress();
