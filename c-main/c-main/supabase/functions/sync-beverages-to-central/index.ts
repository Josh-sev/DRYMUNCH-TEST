import { createClient } from 'npm:@supabase/supabase-js@2';

const PAGE_SIZE = 500;
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info, x-sync-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function respond(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function roleLabel(role: string | null | undefined) {
  const value = (role ?? '').trim().toLowerCase();
  if (['admin', 'organization_admin', 'owner'].includes(value)) return 'Organization Admin';
  if (['staff', 'employee'].includes(value)) return 'Staff';
  if (value === 'sales_manager') return 'Sales Manager';
  if (value === 'inventory_manager') return 'Inventory Manager';
  return role || null;
}

function asNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function fetchAllRows<T>(
  fetchPage: (from: number, to: number) => Promise<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await fetchPage(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const page = data ?? [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
  }
  return rows;
}

async function upsertInBatches(
  client: any,
  table: string,
  rows: Record<string, unknown>[],
  onConflict: string,
) {
  for (let offset = 0; offset < rows.length; offset += PAGE_SIZE) {
    const chunk = rows.slice(offset, offset + PAGE_SIZE);
    const { error } = await client.from(table).upsert(chunk, { onConflict });
    if (error) throw new Error(`Could not copy ${table}: ${error.message}`);
  }
}

async function markMissingAsNotCurrent(
  client: any,
  table: string,
  organizationId: string,
  batchId: string,
) {
  const { error } = await client
    .from(table)
    .update({ is_current: false })
    .eq('organization_id', organizationId)
    .neq('sync_batch_id', batchId);
  if (error) throw new Error(`Could not reconcile ${table}: ${error.message}`);
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (request.method !== 'POST') {
    return respond({ error: 'Method not allowed.' }, 405);
  }

  const syncToken = request.headers.get('x-sync-secret');
  if (!syncToken) return respond({ error: 'A synchronization credential is required.' }, 401);

  const centralUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const beveragesUrl = Deno.env.get('BEVERAGES_SUPABASE_URL');
  const beveragesSecret = Deno.env.get('BEVERAGES_SUPABASE_SECRET_KEY');

  if (!centralUrl || !serviceRoleKey || !beveragesUrl || !beveragesSecret) {
    return respond({ error: 'Required server-side Central or Beverages configuration is missing.' }, 500);
  }

  const central = createClient(centralUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: tokenValid, error: tokenError } = await central.rpc(
    'verify_bev_sync_token',
    { p_token: syncToken },
  );
  if (tokenError || tokenValid !== true) {
    return respond({ error: 'The synchronization credential is invalid.' }, 401);
  }

  const { data: organization, error: organizationError } = await central
    .from('organizations')
    .select('id')
    .eq('org_code', 'BEV')
    .single();

  if (organizationError || !organization) {
    return respond({ error: 'The Beverages organization is not configured in Central Supabase.' }, 500);
  }

  const organizationId = organization.id as string;
  const batchId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  const { data: log, error: logError } = await central
    .from('central_sync_logs')
    .insert({
      organization_id: organizationId,
      dataset: 'beverages_all',
      status: 'running',
      details: {
        trigger: 'scheduled_or_manual',
        batch_id: batchId,
        sample_orders_included: true,
        newer_sample_orders_excluded: true,
        historical_sample_order_cutoff: '2026-12-10T04:00:00.000Z',
      },
      started_at: startedAt,
    })
    .select('id')
    .single();

  if (logError || !log) {
    return respond({ error: 'Could not create the synchronization log.' }, 500);
  }

  try {
    // The Beverages source is read-only. All writes below target Central Supabase.
    const source = createClient(beveragesUrl, beveragesSecret, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const [
      products,
      variants,
      profiles,
      allOrders,
      allOrderItems,
      allPayments,
      movements,
    ] = await Promise.all([
      fetchAllRows<any>((from, to) => source
        .from('products')
        .select('id, sku, name, description, image_url, category, price, stock, reorder_level, status, created_at, updated_at, is_archived')
        .order('id', { ascending: true })
        .range(from, to)),
      fetchAllRows<any>((from, to) => source
        .from('product_variants')
        .select('id, product_id, label, weight_grams, price, stock, is_active, created_at, updated_at')
        .order('id', { ascending: true })
        .range(from, to)),
      fetchAllRows<any>((from, to) => source
        .from('profiles')
        .select('id, full_name, email, phone, role, is_active, created_at, updated_at, is_sample')
        .order('id', { ascending: true })
        .range(from, to)),
      fetchAllRows<any>((from, to) => source
        .from('orders')
        .select('id, order_number, customer_id, status, subtotal, shipping_fee, total, payment_method, delivery_address, contact_number, notes, created_at, updated_at, is_sample')
        .order('id', { ascending: true })
        .range(from, to)),
      fetchAllRows<any>((from, to) => source
        .from('order_items')
        .select('id, order_id, product_id, product_name, unit_price, quantity, line_total, variant_id, variant_label, weight_grams, created_at')
        .order('id', { ascending: true })
        .range(from, to)),
      fetchAllRows<any>((from, to) => source
        .from('payments')
        .select('id, order_id, amount, method, status, reference_number, paid_at, created_at')
        .order('id', { ascending: true })
        .range(from, to)),
      fetchAllRows<any>((from, to) => source
        .from('inventory_movements')
        .select('id, product_id, quantity_change, movement_type, note, created_by, created_at')
        .order('id', { ascending: true })
        .range(from, to)),
    ]);

    // The source admin confirmed the existing sample-flagged historical orders as legitimate.
    // Their latest created_at is 2026-12-10 04:00:00 UTC. Exclude later sample/demo rows by default.
    const HISTORICAL_SAMPLE_ORDERS_CUTOFF = Date.parse('2026-12-10T04:00:00.000Z');
    const orders = allOrders.filter(row =>
      row.is_sample !== true
      || (row.created_at && Date.parse(String(row.created_at)) <= HISTORICAL_SAMPLE_ORDERS_CUTOFF)
    );

    const realOrderIds = new Set(orders.map(row => String(row.id)));
    const realProductIds = new Set(products.map(row => String(row.id)));
    const realOrderItems = allOrderItems.filter(row => realOrderIds.has(String(row.order_id)));
    const realPayments = allPayments.filter(row => realOrderIds.has(String(row.order_id)));
    const realVariants = variants.filter(row => realProductIds.has(String(row.product_id)));

    const profileById = new Map(profiles.map((profile: any) => [String(profile.id), profile]));
    const nonSampleProfileById = new Map(
      profiles
        .filter((profile: any) => profile.is_sample !== true)
        .map((profile: any) => [String(profile.id), profile]),
    );
    const referencedCustomerProfileIds = new Set(
      orders
        .map(row => row.customer_id === null || row.customer_id === undefined ? '' : String(row.customer_id))
        .filter(Boolean),
    );
    const productById = new Map(products.map((product: any) => [String(product.id), product]));

    const customerRows = profiles
      .filter(row =>
        String(row.role ?? '').trim().toLowerCase() === 'customer'
        && (row.is_sample !== true || referencedCustomerProfileIds.has(String(row.id)))
      )
      .map(row => ({
        organization_id: organizationId,
        source_id: String(row.id),
        customer_name: String(row.full_name ?? 'Unnamed customer'),
        email: row.email ?? null,
        status: row.is_active ? 'Active' : 'Inactive',
        source_created_at: row.created_at ?? null,
        source_updated_at: row.updated_at ?? null,
        source_record: {
          id: row.id,
          full_name: row.full_name,
          email: row.email,
          role: row.role,
          is_active: row.is_active,
          is_sample: row.is_sample === true,
          created_at: row.created_at,
          updated_at: row.updated_at,
        },
        sync_batch_id: batchId,
        is_current: true,
        synced_at: new Date().toISOString(),
      }));

    const productRows = products.map(row => ({
      organization_id: organizationId,
      source_id: String(row.id),
      product_name: String(row.name ?? 'Unnamed product'),
      category: row.category ?? null,
      price: asNumber(row.price),
      stock: asNumber(row.stock),
      description: row.description ?? null,
      status: row.status ?? null,
      reorder_level: asNumber(row.reorder_level),
      image_url: row.image_url ?? null,
      source_created_at: row.created_at ?? null,
      source_updated_at: row.updated_at ?? null,
      source_record: row,
      sync_batch_id: batchId,
      is_current: true,
      synced_at: new Date().toISOString(),
    }));

    const variantRows = realVariants.map(row => ({
      organization_id: organizationId,
      source_id: String(row.id),
      product_source_id: String(row.product_id),
      variant_label: String(row.label ?? 'Unnamed variant'),
      weight_grams: asNumber(row.weight_grams),
      price: asNumber(row.price),
      stock: asNumber(row.stock),
      is_active: row.is_active !== false,
      source_created_at: row.created_at ?? null,
      source_updated_at: row.updated_at ?? null,
      source_record: row,
      sync_batch_id: batchId,
      is_current: true,
      synced_at: new Date().toISOString(),
    }));

    const orderRows = orders.map(row => {
      const customer = row.customer_id ? profileById.get(String(row.customer_id)) : null;
      return {
        organization_id: organizationId,
        source_id: String(row.id),
        transaction_number: row.order_number ?? null,
        customer_source_id: row.customer_id === null || row.customer_id === undefined ? null : String(row.customer_id),
        customer_name: customer?.full_name ?? null,
        contact_number: row.contact_number ?? null,
        delivery_address: row.delivery_address ?? null,
        payment_method: row.payment_method ?? null,
        status: row.status ?? null,
        subtotal: asNumber(row.subtotal),
        delivery_fee: asNumber(row.shipping_fee),
        total_amount: asNumber(row.total),
        source_created_at: row.created_at ?? null,
        source_updated_at: row.updated_at ?? null,
        source_record: row,
        sync_batch_id: batchId,
        is_current: true,
        synced_at: new Date().toISOString(),
      };
    });

    const orderItemRows = realOrderItems.map(row => ({
      organization_id: organizationId,
      order_source_id: String(row.order_id),
      source_item_key: String(row.id),
      product_source_id: row.product_id === null || row.product_id === undefined ? null : String(row.product_id),
      product_name: row.product_name ?? null,
      quantity: asNumber(row.quantity),
      unit_price: asNumber(row.unit_price),
      line_total: asNumber(row.line_total),
      source_record: row,
      sync_batch_id: batchId,
      is_current: true,
      synced_at: new Date().toISOString(),
    }));

    const paymentRows = realPayments.map(row => ({
      organization_id: organizationId,
      source_id: String(row.id),
      order_source_id: String(row.order_id),
      amount: asNumber(row.amount),
      payment_method: row.method ?? null,
      status: row.status ?? null,
      reference_number: row.reference_number ?? null,
      paid_at: row.paid_at ?? null,
      source_created_at: row.created_at ?? null,
      source_record: row,
      sync_batch_id: batchId,
      is_current: true,
      synced_at: new Date().toISOString(),
    }));

    const movementRows = movements.map(row => {
      const product = productById.get(String(row.product_id));
      const actor = row.created_by ? nonSampleProfileById.get(String(row.created_by)) : null;
      const delta = Number(row.quantity_change ?? 0);
      return {
        organization_id: organizationId,
        source_id: String(row.id),
        product_source_id: row.product_id === null || row.product_id === undefined ? null : String(row.product_id),
        product_name: product?.name ?? null,
        movement_type: row.movement_type ?? null,
        quantity: Math.abs(delta),
        stock_before: null,
        stock_after: null,
        reason: row.note ?? null,
        reference: null,
        performed_by: actor?.full_name ?? null,
        source_created_at: row.created_at ?? null,
        source_updated_at: row.created_at ?? null,
        source_record: {
          ...row,
          quantity_change: delta,
          actor_name: actor?.full_name ?? null,
          actor_role: actor?.role ?? null,
        },
        sync_batch_id: batchId,
        is_current: true,
        synced_at: new Date().toISOString(),
      };
    });


    const allowedStaffRoles = new Set([
      'admin', 'organization_admin', 'owner', 'staff', 'employee',
      'manager', 'sales_manager', 'inventory_manager',
    ]);
    const staffRows = profiles
      .filter((profile: any) =>
        allowedStaffRoles.has(String(profile.role ?? '').trim().toLowerCase())
        && profile.is_sample !== true
      )
      .map((profile: any) => ({
        organization_id: organizationId, source_id: String(profile.id),
        full_name: String(profile.full_name ?? 'Unnamed staff member'),
        email: profile.email ?? null,
        role: roleLabel(profile.role) ?? String(profile.role ?? 'Staff'),
        contact: profile.phone ?? null,
        status: profile.is_active ? 'Active' : 'Inactive',
        source_created_at: profile.created_at ?? null,
        source_updated_at: profile.updated_at ?? null,
        source_record: {
          id: profile.id, full_name: profile.full_name, email: profile.email,
          phone: profile.phone, role: profile.role, is_active: profile.is_active,
          created_at: profile.created_at, updated_at: profile.updated_at,
        },
        sync_batch_id: batchId, is_current: true, synced_at: new Date().toISOString(),
      }));

    const activityRows: Record<string, unknown>[] = [];
    for (const movement of movements as any[]) {
      const actor = movement.created_by ? nonSampleProfileById.get(String(movement.created_by)) : null;
      const product = productById.get(String(movement.product_id));
      const delta = Number(movement.quantity_change ?? 0);
      const sign = delta > 0 ? '+' : '';
      activityRows.push({
        organization_id: organizationId, source_id: `inventory-movement-${movement.id}`,
        module: 'Inventory',
        action: `Inventory movement for ${product?.name ?? 'product'}: ${movement.movement_type} (${sign}${delta})${movement.note ? ` — ${movement.note}` : ''}`,
        actor_source_id: actor ? String(actor.id) : null,
        actor_name: actor?.full_name ?? null, actor_role: roleLabel(actor?.role),
        source_created_at: movement.created_at ?? null, source_record: movement,
        sync_batch_id: batchId, is_current: true, synced_at: new Date().toISOString(),
      });
    }
    for (const order of orders as any[]) {
      const customer = order.customer_id ? profileById.get(String(order.customer_id)) : null;
      const suffix = customer?.full_name ? ` for customer ${customer.full_name}` : '';
      activityRows.push({
        organization_id: organizationId, source_id: `order-${order.id}`,
        module: 'Transactions',
        action: `Order created${suffix} (${order.order_number}). The source customer link does not identify the staff member who processed the order.`,
        actor_source_id: null, actor_name: null, actor_role: null,
        source_created_at: order.created_at ?? null, source_record: order,
        sync_batch_id: batchId, is_current: true, synced_at: new Date().toISOString(),
      });
    }
    for (const payment of realPayments as any[]) {
      const order = orders.find((row: any) => String(row.id) === String(payment.order_id));
      activityRows.push({
        organization_id: organizationId, source_id: `payment-${payment.id}`,
        module: 'Transactions',
        action: `Payment ${payment.status ?? 'recorded'} for order ${order?.order_number ?? payment.order_id} — ${payment.method ?? 'method not recorded'}`,
        actor_source_id: null, actor_name: null, actor_role: null,
        source_created_at: payment.paid_at ?? payment.created_at ?? null, source_record: payment,
        sync_batch_id: batchId, is_current: true, synced_at: new Date().toISOString(),
      });
    }

    // Upsert source rows by stable source IDs. No source records are modified.
    await upsertInBatches(central, 'central_products', productRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_product_variants', variantRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_customers', customerRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_orders', orderRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_order_items', orderItemRows, 'organization_id,order_source_id,source_item_key');
    await upsertInBatches(central, 'central_payments', paymentRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_inventory_movements', movementRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_staff', staffRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_activity_logs', activityRows, 'organization_id,source_id');

    // Reconcile older snapshots only after every dataset was fetched and upserted.
    for (const table of [
      'central_products',
      'central_product_variants',
      'central_customers',
      'central_orders',
      'central_order_items',
      'central_payments',
      'central_inventory_movements',
      'central_staff',
      'central_activity_logs',
    ]) {
      await markMissingAsNotCurrent(central, table, organizationId, batchId);
    }

    const details = {
      batch_id: batchId,
      sample_orders_included: orders.filter(row => row.is_sample === true).length,
      newer_sample_orders_excluded: allOrders.length - orders.length,
      historical_sample_customers_included: customerRows.filter(row => row.source_record?.is_sample === true).length,
      products: productRows.length,
      product_variants: variantRows.length,
      customers: customerRows.length,
      orders: orderRows.length,
      order_items: orderItemRows.length,
      payments: paymentRows.length,
      inventory_movements: movementRows.length,
      staff: staffRows.length,
      activity_logs: activityRows.length,
    };
    const recordsFetched = Object.entries(details)
      .filter(([key]) => ![
        'batch_id',
        'sample_orders_included',
        'newer_sample_orders_excluded',
        'historical_sample_customers_included',
      ].includes(key))
      .reduce((sum, [, value]) => sum + Number(value), 0);

    const { error: finishError } = await central
      .from('central_sync_logs')
      .update({
        status: 'success',
        records_fetched: recordsFetched,
        records_upserted: recordsFetched,
        details,
        finished_at: new Date().toISOString(),
      })
      .eq('id', log.id);

    if (finishError) {
      throw new Error(`Data copied, but the sync log could not be finalized: ${finishError.message}`);
    }

    return respond({
      success: true,
      organization: 'Beverages',
      message: 'Beverages data, including the confirmed historical sample-marked sales set, copied into Central Supabase.',
      counts: details,
      synced_at: new Date().toISOString(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown synchronization error.';
    await central
      .from('central_sync_logs')
      .update({
        status: 'failed',
        error_message: message.slice(0, 2000),
        finished_at: new Date().toISOString(),
      })
      .eq('id', log.id);

    console.error('sync-beverages-to-central failed:', error);
    return respond({ error: 'Beverages synchronization failed.', details: message }, 500);
  }
});
