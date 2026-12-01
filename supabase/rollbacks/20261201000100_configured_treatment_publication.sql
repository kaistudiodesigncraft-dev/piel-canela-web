-- Restore the prior publication validator and remove only the trigger added by this migration.
begin;

drop trigger if exists treatments_enforce_configured_publication on public.treatments;

create or replace function public.validate_treatment_publication()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not new.is_active then return new; end if;
  if new.selection_mode = 'simple' and new.price_cents <= 0 then
    raise exception using errcode = '23514', message = 'published_treatment_requires_positive_price';
  end if;
  if new.selection_mode = 'simple' and exists (
    select 1 from public.treatment_combos combo
    where combo.treatment_id = new.id and combo.is_active
  ) then
    raise exception using errcode = '23514', message = 'simple_treatment_cannot_keep_active_combos';
  end if;
  if new.selection_mode = 'simple' and exists (
    select 1 from public.monthly_specials special
    where special.treatment_id = new.id
      and special.is_active
      and special.pricing_mode <> 'special_price'
  ) then
    raise exception using errcode = '23514', message = 'simple_special_requires_price';
  end if;
  if nullif(trim(coalesce(new.image_path, '')), '') is not null
    and char_length(trim(coalesce(new.image_alt, ''))) < 3 then
    raise exception using errcode = '23514', message = 'treatment_image_requires_accessible_description';
  end if;
  if not exists (select 1 from public.treatment_categories where id = new.category_id and is_active) then
    raise exception using errcode = '23514', message = 'published_treatment_requires_active_category';
  end if;
  if not exists (select 1 from public.specialties where id = new.specialty_id and is_active) then
    raise exception using errcode = '23514', message = 'published_treatment_requires_active_specialty';
  end if;
  if new.requires_professional_assignment and not exists (
    select 1 from public.treatment_professionals link
    join public.professionals professional on professional.id = link.professional_id and professional.is_active
    where link.treatment_id = new.id and link.is_active
  ) then
    raise exception using errcode = '23514', message = 'published_treatment_requires_active_professional';
  end if;
  if new.selection_mode in ('closed_combo', 'combo_with_extras') and not exists (
    select 1 from public.treatment_combos combo
    where combo.treatment_id = new.id and combo.is_active
  ) then
    raise exception using errcode = '23514', message = 'published_treatment_requires_active_combo';
  end if;
  if new.selection_mode in ('closed_combo', 'combo_with_extras') and not exists (
    select 1 from public.business_settings settings
    where settings.singleton and settings.depilation_combos_enabled
  ) then
    raise exception using errcode = '23514', message = 'published_combo_treatment_requires_feature_enabled';
  end if;
  if new.selection_mode in ('closed_combo', 'combo_with_extras') and exists (
    select 1 from public.monthly_specials special
    where special.treatment_id = new.id
      and special.is_active
      and special.pricing_mode <> 'combo_catalog'
  ) then
    raise exception using errcode = '23514', message = 'closed_combo_special_requires_marketing_mode';
  end if;
  return new;
end;
$$;

commit;
