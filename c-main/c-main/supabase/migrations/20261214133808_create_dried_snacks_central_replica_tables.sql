-- Dried Snacks replication layer for the Centralized Super Admin database.
-- This migration adds isolated replica tables; it does not modify existing dashboard tables
-- or write to the Dried Snacks source database.

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE TABLE IF NOT EXISTS public.central_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  source_id text NOT NULL,
  product_name text NOT NULL,
  category text,
  price numeric,
  stock numeric,
  description text,
  status text,
  reorder_level numeric,
  image_url text,
  source_created_at timestamptz,
  source_updated_at timestamptz,
  source_record jsonb NOT NULL DEFAULT '{}'::jsonb,
  sync_batch_id uuid NOT NULL,
  is_current boolean NOT NULL DEFAULT true,
  synced_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT central_products_org_source_unique UNIQUE (organization_id, source_id)
);
CREATE INDEX IF NOT EXISTS central_products_org_current_idx
  ON public.central_products (organization_id, is_current);

CREATE TABLE IF NOT EXISTS public.central_customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  source_id text NOT NULL,
  customer_name text NOT NULL,
  email text,
  status text,
  source_created_at timestamptz,
  source_updated_at timestamptz,
  source_record jsonb NOT NULL DEFAULT '{}'::jsonb,
  sync_batch_id uuid NOT NULL,
  is_current boolean NOT NULL DEFAULT true,
  synced_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT central_customers_org_source_unique UNIQUE (organization_id, source_id)
);
CREATE INDEX IF NOT EXISTS central_customers_org_current_idx
  ON public.central_customers (organization_id, is_current);

CREATE TABLE IF NOT EXISTS public.central_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  source_id text NOT NULL,
  transaction_number text,
  customer_source_id text,
  customer_name text,
  contact_number text,
  delivery_address text,
  payment_method text,
  status text,
  subtotal numeric,
  delivery_fee numeric,
  total_amount numeric,
  source_created_at timestamptz,
  source_updated_at timestamptz,
  source_record jsonb NOT NULL DEFAULT '{}'::jsonb,
  sync_batch_id uuid NOT NULL,
  is_current boolean NOT NULL DEFAULT true,
  synced_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT central_orders_org_source_unique UNIQUE (organization_id, source_id)
);
CREATE INDEX IF NOT EXISTS central_orders_org_created_idx
  ON public.central_orders (organization_id, source_created_at DESC);
CREATE INDEX IF NOT EXISTS central_orders_org_current_idx
  ON public.central_orders (organization_id, is_current);

CREATE TABLE IF NOT EXISTS public.central_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  order_source_id text NOT NULL,
  source_item_key text NOT NULL,
  product_source_id text,
  product_name text,
  quantity numeric,
  unit_price numeric,
  line_total numeric,
  source_record jsonb NOT NULL DEFAULT '{}'::jsonb,
  sync_batch_id uuid NOT NULL,
  is_current boolean NOT NULL DEFAULT true,
  synced_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT central_order_items_org_order_item_unique
    UNIQUE (organization_id, order_source_id, source_item_key)
);
CREATE INDEX IF NOT EXISTS central_order_items_org_order_idx
  ON public.central_order_items (organization_id, order_source_id);

CREATE TABLE IF NOT EXISTS public.central_inventory_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  source_id text NOT NULL,
  product_source_id text,
  product_name text,
  movement_type text,
  quantity numeric,
  stock_before numeric,
  stock_after numeric,
  reason text,
  reference text,
  performed_by text,
  source_created_at timestamptz,
  source_updated_at timestamptz,
  source_record jsonb NOT NULL DEFAULT '{}'::jsonb,
  sync_batch_id uuid NOT NULL,
  is_current boolean NOT NULL DEFAULT true,
  synced_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT central_inventory_movements_org_source_unique
    UNIQUE (organization_id, source_id)
);
CREATE INDEX IF NOT EXISTS central_inventory_movements_org_created_idx
  ON public.central_inventory_movements (organization_id, source_created_at DESC);

CREATE TABLE IF NOT EXISTS public.central_sync_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  dataset text NOT NULL,
  status text NOT NULL CHECK (status IN ('running', 'success', 'failed')),
  records_fetched integer NOT NULL DEFAULT 0,
  records_upserted integer NOT NULL DEFAULT 0,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS central_sync_logs_org_started_idx
  ON public.central_sync_logs (organization_id, started_at DESC);

ALTER TABLE public.central_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.central_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.central_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.central_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.central_inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.central_sync_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Super Admin read central products" ON public.central_products;
CREATE POLICY "Super Admin read central products"
  ON public.central_products FOR SELECT TO authenticated
  USING (private.is_super_admin());

DROP POLICY IF EXISTS "Super Admin read central customers" ON public.central_customers;
CREATE POLICY "Super Admin read central customers"
  ON public.central_customers FOR SELECT TO authenticated
  USING (private.is_super_admin());

DROP POLICY IF EXISTS "Super Admin read central orders" ON public.central_orders;
CREATE POLICY "Super Admin read central orders"
  ON public.central_orders FOR SELECT TO authenticated
  USING (private.is_super_admin());

DROP POLICY IF EXISTS "Super Admin read central order items" ON public.central_order_items;
CREATE POLICY "Super Admin read central order items"
  ON public.central_order_items FOR SELECT TO authenticated
  USING (private.is_super_admin());

DROP POLICY IF EXISTS "Super Admin read central inventory movements" ON public.central_inventory_movements;
CREATE POLICY "Super Admin read central inventory movements"
  ON public.central_inventory_movements FOR SELECT TO authenticated
  USING (private.is_super_admin());

DROP POLICY IF EXISTS "Super Admin read central sync logs" ON public.central_sync_logs;
CREATE POLICY "Super Admin read central sync logs"
  ON public.central_sync_logs FOR SELECT TO authenticated
  USING (private.is_super_admin());

GRANT SELECT ON public.central_products, public.central_customers, public.central_orders,
  public.central_order_items, public.central_inventory_movements, public.central_sync_logs
  TO authenticated;
GRANT ALL ON public.central_products, public.central_customers, public.central_orders,
  public.central_order_items, public.central_inventory_movements, public.central_sync_logs
  TO service_role;

CREATE OR REPLACE FUNCTION public.verify_dsn_sync_token(p_token text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT p_token IS NOT NULL AND EXISTS (
    SELECT 1
    FROM vault.decrypted_secrets
    WHERE name = 'dried_snacks_central_sync_token'
      AND decrypted_secret = p_token
  );
$function$;

REVOKE ALL ON FUNCTION public.verify_dsn_sync_token(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_dsn_sync_token(text) TO service_role;

DO $vault$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'dried_snacks_central_sync_token') THEN
    PERFORM vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'dried_snacks_central_sync_token',
      'Private token used only by the scheduled Dried Snacks replication function'
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'central_dsn_sync_project_url') THEN
    PERFORM vault.create_secret(
      'https://awwhdaqdspnucubgmjfd.supabase.co',
      'central_dsn_sync_project_url',
      'Central Supabase URL for scheduled Dried Snacks replication'
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'central_dsn_sync_publishable_key') THEN
    PERFORM vault.create_secret(
      'sb_publishable_Es3qdV-hFhjNjBQgXZM6xQ_ZCt-28WP',
      'central_dsn_sync_publishable_key',
      'Publishable API key used by the Central Supabase scheduler to invoke its Edge Function'
    );
  END IF;
END
$vault$;

-- Run the central copy on a five-minute schedule.
DO $schedule$
BEGIN
  PERFORM cron.unschedule(jobid)
  FROM cron.job
  WHERE jobname = 'sync-dried-snacks-central-every-5-minutes';
END
$schedule$;

SELECT cron.schedule(
  'sync-dried-snacks-central-every-5-minutes',
  '*/5 * * * *',
  $job$
    SELECT net.http_post(
      url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'central_dsn_sync_project_url')
             || '/functions/v1/sync-dried-snacks-to-central',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'central_dsn_sync_publishable_key'),
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'central_dsn_sync_publishable_key'),
        'x-sync-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'dried_snacks_central_sync_token')
      ),
      body := jsonb_build_object('source', 'cron'),
      timeout_milliseconds := 120000
    );
  $job$
);
