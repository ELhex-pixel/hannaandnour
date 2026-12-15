-- Mise à jour ponctuelle demandée par le propriétaire, à exécuter dans Supabase.
-- Source : sendcloud_price_list_20261026_093842.csv, FR -> BE, Total price en EUR.
-- Mondial Relay Point Relais / Locker 3-5 kg : 7,12 EUR.
-- Mondial Relay Home International 3-5 kg : 13,72 EUR.
-- Ces montants deviennent des forfaits clients ; ils ne calculent pas un tarif
-- transporteur pour les autres poids. Seuls les deux prix belges sont modifiés.

begin;

do $$
declare
  current_rules jsonb;
  new_rules jsonb;
  currency_code text;
begin
  select value->>'code' into currency_code from public.settings where key='currency' for share;
  if currency_code is distinct from 'eur' then
    raise exception 'La boutique doit être configurée en EUR avant cette mise à jour.';
  end if;

  select value into current_rules from public.settings where key='shipping_rules' for update;
  if not found or current_rules->>'version' is distinct from '1'
     or jsonb_typeof(current_rules#>'{countries,BE,standard}') is distinct from 'object'
     or jsonb_typeof(current_rules#>'{countries,BE,pickup}') is distinct from 'object' then
    raise exception 'Chargez et enregistrez d’abord les réglages Livraison par pays dans l’admin.';
  end if;

  -- Rejouer le fichier ne réinitialise ni le seuil ni les autres réglages.
  if current_rules#>'{countries,BE,standard,fee_cents}'='1372'::jsonb
     and current_rules#>'{countries,BE,pickup,fee_cents}'='712'::jsonb then
    return;
  end if;

  -- Les prix constatés lors de la préparation étaient 5,99 EUR pour chacun.
  -- Un prix différent déjà modifié par un autre onglet n’est pas écrasé.
  if current_rules#>'{countries,BE,standard,fee_cents}' is null
     or current_rules#>'{countries,BE,pickup,fee_cents}' is null
     or current_rules#>'{countries,BE,standard,fee_cents}' not in ('599'::jsonb,'1372'::jsonb)
     or current_rules#>'{countries,BE,pickup,fee_cents}' not in ('599'::jsonb,'712'::jsonb) then
    raise exception 'Les tarifs belges ont changé. Actualisez-les avant d’appliquer ce fichier.';
  end if;

  new_rules := jsonb_set(current_rules,'{countries,BE,standard,fee_cents}','1372'::jsonb,false);
  new_rules := jsonb_set(new_rules,'{countries,BE,pickup,fee_cents}','712'::jsonb,false);
  new_rules := jsonb_set(new_rules,'{revision}',to_jsonb(gen_random_uuid()::text),true);

  update public.settings set value=new_rules,updated_at=now() where key='shipping_rules';
end;
$$;

select
  (value#>>'{countries,BE,standard,fee_cents}')::numeric/100 as domicile_belgique_eur,
  (value#>>'{countries,BE,pickup,fee_cents}')::numeric/100 as relais_locker_belgique_eur,
  value#>'{countries,BE,pickup,free_enabled}' as gratuite_relais_active,
  (value#>>'{countries,BE,pickup,free_threshold_cents}')::numeric/100 as seuil_relais_eur
from public.settings where key='shipping_rules';

commit;
