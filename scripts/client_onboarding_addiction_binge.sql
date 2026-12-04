-- Run this once in the Supabase SQL editor, AFTER client_onboarding_form.sql.
-- Safe to re-run.
--
-- Adds the "Addictive behaviors & binge patterns" questions to the
-- onboarding form. New installs get them from the form's defaults
-- (ONBOARDING_FORM in client-portal/portal.js), but once the coach has saved
-- the form in the editor, the saved question list (public.form_settings, key
-- 'pf_onboarding') wins. This adds the four questions to that saved list,
-- right after "Health & life circumstances" (or at the end if that question
-- was removed). Questions already there are left alone, so a question the
-- coach later edits keeps their wording.

do $$
declare
  qs       jsonb;
  new_qs   jsonb := $json$[
    {"key":"addictive_behaviors","type":"multi","label":"Are there any habits or substances you find hard to moderate or stop?","hint":"Pick any that apply. Only your coach sees this. It helps us plan around triggers, not judge them.","options":["Alcohol","Nicotine / vaping","Cannabis","Other substances","Caffeine / energy drinks","Sugar / junk food","Gambling / sports betting","Social media / scrolling","Gaming","Pornography","Shopping / spending","None of these"]},
    {"key":"addictive_details","type":"textarea","label":"Tell us a bit more","hint":"How often, how long it’s been a pattern, and whether you want to cut back, quit or just be more aware of it.","showIf":{"key":"addictive_behaviors","values":["Alcohol","Nicotine / vaping","Cannabis","Other substances","Caffeine / energy drinks","Sugar / junk food","Gambling / sports betting","Social media / scrolling","Gaming","Pornography","Shopping / spending"]}},
    {"key":"binge_patterns","type":"multi","label":"Do any of these binge patterns show up for you?","hint":"Pick any that apply.","options":["Binge eating","Binge drinking","Binge watching (TV / streaming)","Binge scrolling","Binge gaming","Binge spending / shopping","All-or-nothing cycles (a perfect week, then off the rails)","None of these"]},
    {"key":"binge_details","type":"textarea","label":"What usually sets off a binge, and what does it look like?","hint":"e.g. stress, boredom, being alone at night, after a hard workout or a strict diet day, weekends. Include how often it happens and how you feel after.","showIf":{"key":"binge_patterns","values":["Binge eating","Binge drinking","Binge watching (TV / streaming)","Binge scrolling","Binge gaming","Binge spending / shopping","All-or-nothing cycles (a perfect week, then off the rails)"]}}
  ]$json$::jsonb;
  missing  jsonb;
  at_idx   int;
begin
  select fields->'questions' into qs
  from public.form_settings where key = 'pf_onboarding';

  -- No saved form: the defaults in portal.js already include the questions.
  if qs is null or jsonb_typeof(qs) <> 'array' then
    raise notice 'No saved onboarding form; the defaults already have the new questions.';
    return;
  end if;

  select coalesce(jsonb_agg(n), '[]'::jsonb) into missing
  from jsonb_array_elements(new_qs) n
  where not exists (select 1 from jsonb_array_elements(qs) q where q->>'key' = n->>'key');

  if jsonb_array_length(missing) = 0 then
    raise notice 'Onboarding form already has these questions.';
    return;
  end if;

  select ord::int into at_idx
  from jsonb_array_elements(qs) with ordinality as t(q, ord)
  where q->>'key' = 'health' limit 1;
  if at_idx is null then at_idx := jsonb_array_length(qs); end if;

  select coalesce(jsonb_agg(x.q order by x.o), '[]'::jsonb) into qs from (
    select t.q, t.ord::numeric as o from jsonb_array_elements(qs) with ordinality as t(q, ord)
    union all
    select m.n, at_idx + m.ord / 100.0 from jsonb_array_elements(missing) with ordinality as m(n, ord)
  ) x;

  update public.form_settings
     set fields = jsonb_set(fields, '{questions}', qs)
   where key = 'pf_onboarding';
end $$;
