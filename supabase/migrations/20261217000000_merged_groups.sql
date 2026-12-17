-- ─────────────────────────────────────────────────────────────────────────────
-- Merged groups — when two groups become one, the retired group's referral code
-- keeps working. People who still have it in an old email are entered under the
-- group it was merged into, against that group's limit.
--
-- Set `merged_into` on the retired group only. Leave the retired group active:
-- switching it off would make its code show the wrong-code error.
--
-- Run once in the Supabase SQL Editor, before or after the app deploy. The app
-- calls `enter_campaign` exactly as before, and nothing changes until a group
-- has `merged_into` set.
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.referral_groups
  add column merged_into text references public.referral_groups (group_name) on update cascade
    check (merged_into <> group_name);

comment on column public.referral_groups.merged_into is
  'Empty for a normal group. Otherwise the group that now takes this code''s new entries.';

-- ─────────────────────────────────────────────────────────────────────────────
-- Same as before, except that a merged group's code stands for the group it was
-- merged into: that group's limit applies and the entry is stored under that
-- group's code. One hop only, so always point at a group that is not merged.
--
-- Returns ENTERED, INVALID_CODE or FULL. Only ENTERED can store a row, and a
-- person who already entered keeps their place without a second row.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.enter_campaign(
  p_referral_code     text,
  p_full_name         text,
  p_phone             text,
  p_email             text,
  p_company_name      text,
  p_terms_accepted_at timestamptz
)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  grp     referral_groups%rowtype;
  target  text;
  is_full boolean;
begin
  select coalesce(g.merged_into, g.group_name) into target
  from referral_groups g
  where g.referral_code = p_referral_code and g.active;

  -- Locks this group's row: entries to one group queue up here, while entries
  -- to other groups go straight through.
  select * into grp
  from referral_groups
  where group_name = target and active
  for update;

  if not found then
    return 'INVALID_CODE';
  end if;

  select c.claimed >= c.places into is_full
  from group_capacity c
  where c.group_name = grp.group_name;

  if is_full then
    if exists (
      select 1 from submissions s
      where s.email = p_email and s.phone = p_phone and s.status <> 'REJECTED'
    ) then
      return 'ENTERED';
    end if;
    return 'FULL';
  end if;

  insert into submissions (referral_code, full_name, phone, email, company_name, terms_accepted_at)
  values (grp.referral_code, p_full_name, p_phone, p_email, p_company_name, p_terms_accepted_at);

  return 'ENTERED';
end;
$$;

-- Make the new column visible to the app straight away.
notify pgrst, 'reload schema';
