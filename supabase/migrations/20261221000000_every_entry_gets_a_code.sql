-- ─────────────────────────────────────────────────────────────────────────────
-- Every entry gets a code (decided 21 Dec 2026).
--
-- Until now a repeat entry (same email or same phone as an earlier one) was not
-- a new person: it never got a code and never took a place. Now every entry not
-- marked REJECTED gets its own code and takes its own place, repeats included.
--
-- One limit stays: an email holds at most one code that has not been sent yet.
-- Zoho keeps one Voucher Code per contact, so two codes for one email in the
-- same batch would waste one. That email's other entries get their codes in
-- later batches, after the batch is marked SENT.
--
-- Run once in the Supabase SQL Editor, before or after merging: the app calls
-- the database exactly as before. Safe to run twice.
-- ─────────────────────────────────────────────────────────────────────────────

-- ─────────────────────────────────────────────────────────────────────────────
-- Same columns as before. `claimed` now counts every entry not marked REJECTED,
-- so the form shows "All vouchers have been claimed" once every code has an
-- entry waiting for it, instead of taking entries that can never get a code.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace view public.group_capacity
with (security_invoker = true) as
select
  g.group_name,
  g.active,
  g.voucher_limit,
  coalesce(c.codes_loaded, 0)::int                         as codes_loaded,
  coalesce(p.claimed, 0)::int                              as claimed,
  least(g.voucher_limit, coalesce(c.codes_loaded, 0))::int as places
from public.referral_groups g
left join (
  select v.group_name, count(*) as codes_loaded
  from public.vouchers v
  left join public.submissions s on s.id = v.assigned_to
  where s.status is distinct from 'REJECTED'
  group by v.group_name
) c on c.group_name = g.group_name
left join (
  select s.referral_code, count(*) as claimed
  from public.submissions s
  where s.status <> 'REJECTED'
  group by s.referral_code
) p on p.referral_code = g.referral_code
order by g.group_name;

-- ─────────────────────────────────────────────────────────────────────────────
-- Hands out codes to every waiting entry, oldest first, each from its own
-- group's next free row: first come, first served within each group, rows used
-- in order and never skipped. Returns how many were assigned. Safe to re-run.
--
-- An entry waits, without a code, when its email already holds a code that has
-- not been sent, or when its group has no free code. A loop rather than one
-- query, so that an email whose first entry's group has run out still gets a
-- code for its entry in another group.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.assign_pending_vouchers()
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  entry     record;
  next_code text;
  assigned  integer := 0;
begin
  -- Serialise runs so two people clicking at once cannot hand out a row twice.
  lock table public.vouchers in share row exclusive mode;

  for entry in
    select s.id, s.email, g.group_name
    from submissions s
    join referral_groups g on g.referral_code = s.referral_code
    where s.status = 'PENDING'
      and s.voucher_code is null
    order by s.submitted_at, s.id
  loop
    -- One unsent code per email, including one given earlier in this run.
    continue when exists (
      select 1 from submissions h
      where h.email = entry.email
        and h.status = 'PENDING'
        and h.voucher_code is not null
    );

    select v.code into next_code
    from vouchers v
    where v.group_name = entry.group_name
      and v.assigned_to is null
    order by v.seq
    limit 1;

    -- The group has no free code: this entry waits.
    continue when next_code is null;

    update vouchers set assigned_to = entry.id, assigned_at = now() where code = next_code;
    update submissions set voucher_code = next_code where id = entry.id;
    assigned := assigned + 1;
  end loop;

  return assigned;
end;
$$;

comment on view public.voucher_people is
  'Earliest entry per email and per phone, for review only. Since 21 Dec 2026 it no longer decides who gets a code or how many places are taken.';

comment on view public.voucher_capacity is
  'Old whole-campaign count of people. Not used by the app: group_capacity is.';

notify pgrst, 'reload schema';
