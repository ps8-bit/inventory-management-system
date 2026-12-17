-- ═══════════════════════════════════════════════════════════════════════════
--  ราคาหน้าร้าน (storefront prices, app_state key 'store_prices') — OWNER ONLY.
--  2026-12-17
--
--  The shop price list is one app_state row { "<sku>": { price, by, at } | null }.
--  Without this, every write role (manager / staff) could rewrite it through the
--  generic app_state policies — the very people who read the price at the till.
--  This adds 'store_prices' to the admin-only key list next to role_perms and
--  the pack notes; everyone signed in can still READ it (the read policy is
--  unchanged). merge_app_state is SECURITY INVOKER, so the RPC path the app
--  uses is gated by these same policies.
--
--  Reproduces the live expressions (checked 2026-12-17 via pg_policies) and only
--  widens the admin-only key list. Idempotent — safe to re-run.
-- ═══════════════════════════════════════════════════════════════════════════
drop policy if exists "insert" on public.app_state;
drop policy if exists "update" on public.app_state;
drop policy if exists "delete" on public.app_state;

create policy "insert" on public.app_state for insert with check (
  (public.auth_role() in ('admin','manager','staff') and (key not in ('role_perms','pack_loc_notes','pack_order_notes','store_prices') or public.auth_role() = 'admin'))
  or (public.auth_role() = 'packer' and key in ('pack_progress','order_overrides'))
);
create policy "update" on public.app_state for update using (
  (public.auth_role() in ('admin','manager','staff') and (key not in ('role_perms','pack_loc_notes','pack_order_notes','store_prices') or public.auth_role() = 'admin'))
  or (public.auth_role() = 'packer' and key in ('pack_progress','order_overrides'))
) with check (
  (public.auth_role() in ('admin','manager','staff') and (key not in ('role_perms','pack_loc_notes','pack_order_notes','store_prices') or public.auth_role() = 'admin'))
  or (public.auth_role() = 'packer' and key in ('pack_progress','order_overrides'))
);
create policy "delete" on public.app_state for delete using (
  public.auth_role() in ('admin','manager') and (key not in ('role_perms','pack_loc_notes','pack_order_notes','store_prices') or public.auth_role() = 'admin')
);

-- Check
select policyname, cmd, coalesce(with_check, qual) as rule
  from pg_policies where schemaname = 'public' and tablename = 'app_state' order by policyname;
