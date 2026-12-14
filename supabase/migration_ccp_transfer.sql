-- Virement CCP / BaridiMob (Algérie)
--
-- Ajoute un troisième flux de paiement : `ccp_transfer`.
--   * La commande est créée `pending`, SANS session Stripe ni réservation de stock.
--   * Le client envoie son reçu (table privée `order_transfer_receipts`).
--   * L'admin vérifie le virement : `ccp_verify_transfer` réserve le stock et
--     passe la commande en `paid` dans la même transaction.
--
-- À exécuter par le propriétaire AVANT publication. Le build échoue tant que
-- `transfer_orders_schema_version()` ne renvoie pas 1.

begin;

alter table public.orders drop constraint if exists orders_payment_flow_check;
alter table public.orders
  add constraint orders_payment_flow_check
  check (payment_flow in ('automatic', 'authorize_capture', 'ccp_transfer'));

-- Le statut `cancelled` est déjà autorisé par migration_order_cancel.sql.
-- On le réaffirme ici pour que ce fichier reste autonome sur une base neuve.
alter table public.orders drop constraint if exists orders_status_check;
alter table public.orders
  add constraint orders_status_check
  check (status in ('pending', 'paid', 'abandoned', 'refunded', 'cancelled', 'payment_failed'));

alter table public.orders add column if not exists transfer_reported_at timestamptz;
alter table public.orders add column if not exists transfer_verified_at timestamptz;
alter table public.orders add column if not exists transfer_verified_by text;
alter table public.orders add column if not exists transfer_note text;

create table if not exists public.order_transfer_receipts (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  file_name text,
  mime_type text not null check (mime_type in ('image/png', 'image/jpeg', 'image/webp', 'application/pdf')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 3145728),
  data_url text not null check (length(data_url) <= 4500000),
  created_at timestamptz not null default now()
);

create index if not exists order_transfer_receipts_order_idx on public.order_transfer_receipts (order_id, created_at desc);

alter table public.order_transfer_receipts enable row level security;
revoke all on public.order_transfer_receipts from public, anon, authenticated;
grant select, insert, delete on public.order_transfer_receipts to service_role;

create or replace function public.transfer_orders_schema_version()
returns integer language sql immutable set search_path = public, pg_temp as $$ select 1 $$;

-- Le client déclare avoir envoyé le virement (jeton de commande obligatoire).
create or replace function public.ccp_report_transfer(p_order_id uuid, p_token text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders%rowtype;
begin
  select * into o from orders where id = p_order_id for update;
  if not found or o.payment_flow <> 'ccp_transfer' or o.status <> 'pending' then return false; end if;
  if p_token is null or length(p_token) <> 48 or o.cart_restore_token is distinct from p_token then return false; end if;
  update orders set transfer_reported_at = coalesce(transfer_reported_at, now()) where id = o.id;
  return true;
end;
$$;

-- Annulation par le client tant que le virement n'est pas vérifié.
create or replace function public.ccp_cancel_order(p_order_id uuid, p_token text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders%rowtype;
begin
  select * into o from orders where id = p_order_id for update;
  if not found or o.payment_flow <> 'ccp_transfer' or o.status <> 'pending' then return false; end if;
  if p_token is null or length(p_token) <> 48 or o.cart_restore_token is distinct from p_token then return false; end if;
  if o.transfer_verified_at is not null then return false; end if;
  update orders set status = 'cancelled', cancelled_at = now(), transfer_note = coalesce(transfer_note, 'Annulée par le client') where id = o.id;
  return true;
end;
$$;

-- Vérification du virement par l'admin : réserve le stock puis marque payée.
create or replace function public.ccp_verify_transfer(p_order_id uuid, p_admin text)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare o orders%rowtype; r record; v product_variants%rowtype; available boolean := true;
begin
  select * into o from orders where id = p_order_id for update;
  if not found or o.payment_flow <> 'ccp_transfer' or o.status <> 'pending' then
    return jsonb_build_object('changed', false);
  end if;
  if o.transfer_reported_at is null then raise exception 'Transfer receipt required'; end if;
  if not exists (select 1 from order_transfer_receipts where order_id = o.id) then raise exception 'Transfer receipt required'; end if;
  if not o.inventory_reserved then
    -- Même ordre de verrouillage que reserve_order : produits puis variantes.
    perform p.id from products p where exists(select 1 from order_items i
      where i.order_id = o.id and (i.product_id = p.id or i.product_slug = p.slug))
      order by p.id for update;
    if exists(select 1 from order_items i join products p on i.product_id = p.id or i.product_slug = p.slug
      where i.order_id = o.id and p.catalog_deleted_at is not null) then available := false; end if;
    for r in select variant_id, sum(quantity)::integer as qty from order_items
             where order_id = o.id and variant_id is not null group by variant_id order by variant_id loop
      select * into v from product_variants where id = r.variant_id for update;
      if not found or v.stock < r.qty or not v.active then available := false; end if;
    end loop;
    if available then
      for r in select variant_id, sum(quantity)::integer as qty from order_items
               where order_id = o.id and variant_id is not null group by variant_id order by variant_id loop
        update product_variants set stock = stock - r.qty where id = r.variant_id;
      end loop;
      update order_items set stock_debited = true where order_id = o.id and variant_id is not null;
    end if;
  end if;
  update orders set status = 'paid', paid_at = now(), inventory_reserved = false,
    stock_issue = not available, admin_archived = false,
    transfer_verified_at = now(), transfer_verified_by = coalesce(nullif(btrim(p_admin), ''), 'admin')
  where id = o.id;
  update promo_codes set used_count = 1, reserved_order_id = null where code = o.promo_code and single_use;
  return jsonb_build_object('changed', true, 'stock_issue', not available);
end;
$$;

revoke all on function public.transfer_orders_schema_version(), public.ccp_report_transfer(uuid, text), public.ccp_cancel_order(uuid, text) from public, anon, authenticated;
revoke all on function public.ccp_verify_transfer(uuid, text) from public, anon, authenticated;
grant execute on function public.transfer_orders_schema_version(), public.ccp_report_transfer(uuid, text), public.ccp_cancel_order(uuid, text), public.ccp_verify_transfer(uuid, text) to service_role;

commit;
