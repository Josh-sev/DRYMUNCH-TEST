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
  const driedSnacksUrl = Deno.env.get('DRIED_SNACKS_SUPABASE_URL');
  const driedSnacksSecret = Deno.env.get('DRIED_SNACKS_SUPABASE_SECRET_KEY');

  if (!centralUrl || !serviceRoleKey || !driedSnacksUrl || !driedSnacksSecret) {
    return respond({ error: 'Required server-side Supabase configuration is missing.' }, 500);
  }

  const central = createClient(centralUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // This RPC is executable only by service_role. It checks the supplied token
  // against the encrypted value kept in Supabase Vault.
  const { data: tokenValid, error: tokenError } = await central.rpc(
    'verify_dsn_sync_token',
    { p_token: syncToken },
  );
  if (tokenError || tokenValid !== true) {
    return respond({ error: 'The synchronization credential is invalid.' }, 401);
  }

  const { data: organization, error: organizationError } = await central
    .from('organizations')
    .select('id')
    .eq('org_code', 'DSN')
    .single();

  if (organizationError || !organization) {
    return respond({ error: 'The Dried Snacks organization is not configured in Central Supabase.' }, 500);
  }

  const organizationId = organization.id as string;
  const batchId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  const { data: log, error: logError } = await central
    .from('central_sync_logs')
    .insert({
      organization_id: organizationId,
      dataset: 'dried_snacks_all',
      status: 'running',
      details: { trigger: 'scheduled_or_manual', batch_id: batchId },
      started_at: startedAt,
    })
    .select('id')
    .single();

  if (logError || !log) {
    return respond({ error: 'Could not create the synchronization log.' }, 500);
  }

  try {
    const source = createClient(driedSnacksUrl, driedSnacksSecret, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Fetch complete source tables with pagination. Only safe customer fields
    // are selected; passwords, hashes, salts, reset tokens, and sessions are excluded.
    const [products, orders, stockMovements, customers, staffProfiles] = await Promise.all([
      fetchAllRows<any>((from, to) => source
        .from('products')
        .select('id, name, category, price, stock, description, image_url, status, reorder_level, created_at, updated_at, created_by_user_id')
        .order('id', { ascending: true })
        .range(from, to)),
      fetchAllRows<any>((from, to) => source
        .from('orders')
        .select('id, order_number, customer_name, contact_number, delivery_address, payment_method, items, subtotal, delivery_fee, total, status, created_at, updated_at, customer_id')
        .order('id', { ascending: true })
        .range(from, to)),
      fetchAllRows<any>((from, to) => source
        .from('stock_movements')
        .select('id, product_id, product_name, movement_type, quantity, stock_before, stock_after, reason, reference, performed_by, created_at, updated_at')
        .order('id', { ascending: true })
        .range(from, to)),
      fetchAllRows<any>((from, to) => source
        .from('users')
        .select('id, name, email, status, created_at, updated_at')
        .eq('role', 'customer')
        .order('id', { ascending: true })
        .range(from, to)),
      fetchAllRows<any>((from, to) => source
        .from('users')
        .select('id, name, email, role, status, created_at, updated_at')
        .in('role', ['staff', 'admin'])
        .order('id', { ascending: true })
        .range(from, to)),
    ]);

    // All source orders and stock movements are operational records for the
    // centralized dashboard, including rows carrying DEMO/mock/test labels.
    // The source project remains read-only; every fetched row is copied as current.
    const operationalOrders = orders;
    const operationalStockMovements = stockMovements;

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

    const customerRows = customers.map(row => ({
      organization_id: organizationId,
      source_id: String(row.id),
      customer_name: String(row.name ?? 'Unnamed customer'),
      email: row.email ?? null,
      status: row.status ?? null,
      source_created_at: row.created_at ?? null,
      source_updated_at: row.updated_at ?? null,
      source_record: row,
      sync_batch_id: batchId,
      is_current: true,
      synced_at: new Date().toISOString(),
    }));

    const orderRows = operationalOrders.map(row => ({
      organization_id: organizationId,
      source_id: String(row.id),
      transaction_number: row.order_number ?? null,
      customer_source_id: row.customer_id === null || row.customer_id === undefined ? null : String(row.customer_id),
      customer_name: row.customer_name ?? null,
      contact_number: row.contact_number ?? null,
      delivery_address: row.delivery_address ?? null,
      payment_method: row.payment_method ?? null,
      status: row.status ?? null,
      subtotal: asNumber(row.subtotal),
      delivery_fee: asNumber(row.delivery_fee),
      total_amount: asNumber(row.total),
      source_created_at: row.created_at ?? null,
      source_updated_at: row.updated_at ?? null,
      source_record: row,
      sync_batch_id: batchId,
      is_current: true,
      synced_at: new Date().toISOString(),
    }));

    const orderItemRows: Record<string, unknown>[] = [];
    for (const order of operationalOrders) {
      const items = Array.isArray(order.items) ? order.items : [];
      items.forEach((item: any, index: number) => {
        orderItemRows.push({
          organization_id: organizationId,
          order_source_id: String(order.id),
          source_item_key: String(index),
          product_source_id: item?.product === null || item?.product === undefined ? null : String(item.product),
          product_name: item?.name ?? null,
          quantity: asNumber(item?.quantity),
          unit_price: asNumber(item?.price),
          line_total: asNumber(item?.lineTotal),
          source_record: item ?? {},
          sync_batch_id: batchId,
          is_current: true,
          synced_at: new Date().toISOString(),
        });
      });
    }

    const movementRows = operationalStockMovements.map(row => ({
      organization_id: organizationId,
      source_id: String(row.id),
      product_source_id: row.product_id === null || row.product_id === undefined ? null : String(row.product_id),
      product_name: row.product_name ?? null,
      movement_type: row.movement_type ?? null,
      quantity: asNumber(row.quantity),
      stock_before: asNumber(row.stock_before),
      stock_after: asNumber(row.stock_after),
      reason: row.reason ?? null,
      reference: row.reference ?? null,
      performed_by: row.performed_by ?? null,
      source_created_at: row.created_at ?? null,
      source_updated_at: row.updated_at ?? null,
      source_record: row,
      sync_batch_id: batchId,
      is_current: true,
      synced_at: new Date().toISOString(),
    }));


    const staffRows = staffProfiles.map(row => ({
      organization_id: organizationId, source_id: String(row.id),
      full_name: String(row.name ?? 'Unnamed staff member'),
      email: row.email ?? null,
      role: row.role === 'admin' ? 'Organization Admin' : String(row.role ?? 'Staff'),
      contact: null, status: String(row.status ?? 'Active'),
      source_created_at: row.created_at ?? null, source_updated_at: row.updated_at ?? null,
      source_record: row, sync_batch_id: batchId, is_current: true,
      synced_at: new Date().toISOString(),
    }));

    const normalizeName = (value: unknown) => String(value ?? '').trim().toLowerCase();
    const actorCandidates: any[] = [...staffProfiles, ...customers];
    const resolveMovementActor = (value: string | null) => {
      if (!value?.trim()) return { actorId: null, actorRole: null };
      const matches = actorCandidates.filter(row => normalizeName(row.name) === normalizeName(value));
      if (matches.length !== 1) return { actorId: null, actorRole: null };
      const actor = matches[0];
      return {
        actorId: String(actor.id),
        actorRole: actor.role === 'admin' ? 'Organization Admin'
          : actor.role === 'staff' ? 'Staff' : actor.role === 'customer' ? 'Customer' : null,
      };
    };
    const activityRows: Record<string, unknown>[] = [];
    for (const movement of operationalStockMovements) {
      const actorName = movement.performed_by?.trim() || null;
      const resolvedActor = resolveMovementActor(actorName);
      const quantity = Number(movement.quantity ?? 0);
      const before = Number(movement.stock_before ?? 0);
      const after = Number(movement.stock_after ?? 0);
      let action = '';
      if (movement.movement_type === 'stock_in') action = `Restocked ${movement.product_name} by ${quantity} units (${before} → ${after}).`;
      else if (movement.movement_type === 'stock_out') action = `Stock decreased for ${movement.product_name} by ${quantity} units (${before} → ${after}).`;
      else if (movement.movement_type === 'adjustment') action = `Adjusted ${movement.product_name} stock from ${before} to ${after}.`;
      else action = `Recorded a ${movement.movement_type} inventory movement for ${movement.product_name}.`;
      if (movement.reason) action += ` Reason: ${movement.reason}.`;
      if (movement.reference) action += ` Reference: ${movement.reference}.`;
      activityRows.push({
        organization_id: organizationId, source_id: `stock-movement-${movement.id}`,
        module: 'Inventory', action, actor_source_id: resolvedActor.actorId,
        actor_name: actorName, actor_role: resolvedActor.actorRole,
        source_created_at: movement.created_at, source_record: movement,
        sync_batch_id: batchId, is_current: true, synced_at: new Date().toISOString(),
      });
    }
    for (const order of orders) {
      activityRows.push({
        organization_id: organizationId, source_id: `order-created-${order.id}`,
        module: 'Transactions',
        action: `Transaction recorded for ${order.order_number}, customer: ${order.customer_name ?? 'not listed'} (total ₱${Number(order.total ?? 0).toFixed(2)}; current status: ${order.status}).`,
        actor_source_id: null, actor_name: null, actor_role: null,
        source_created_at: order.created_at, source_record: order,
        sync_batch_id: batchId, is_current: true, synced_at: new Date().toISOString(),
      });
      const createdAt = new Date(order.created_at).getTime();
      const updatedAt = new Date(order.updated_at).getTime();
      if (Number.isFinite(createdAt) && Number.isFinite(updatedAt) && updatedAt - createdAt > 1000) {
        activityRows.push({
          organization_id: organizationId, source_id: `order-updated-${order.id}`,
          module: 'Transactions',
          action: `Order record last updated: ${order.order_number}. The source stores only the latest update timestamp; changed fields, previous status, and the person responsible are not available.`,
          actor_source_id: null, actor_name: null, actor_role: null,
          source_created_at: order.updated_at,
          source_record: { id: order.id, created_at: order.created_at, updated_at: order.updated_at },
          sync_batch_id: batchId, is_current: true, synced_at: new Date().toISOString(),
        });
      }
    }
    for (const product of products) {
      if (!product.created_at) continue;
      const creator = staffProfiles.find(staff => String(staff.id) === String(product.created_by_user_id));
      activityRows.push({
        organization_id: organizationId, source_id: `product-created-${product.id}`,
        module: 'Products', action: `Product added: ${product.name}.`,
        actor_source_id: creator ? String(creator.id) : null,
        actor_name: creator?.name ?? null,
        actor_role: creator?.role === 'admin' ? 'Organization Admin' : creator?.role === 'staff' ? 'Staff' : null,
        source_created_at: product.created_at, source_record: product,
        sync_batch_id: batchId, is_current: true, synced_at: new Date().toISOString(),
      });
    }
    for (const staff of staffProfiles) {
      if (!staff.created_at) continue;
      activityRows.push({
        organization_id: organizationId, source_id: `staff-created-${staff.id}`,
        module: 'Staff', action: `Staff account created: ${staff.name} (${staff.role}).`,
        actor_source_id: null, actor_name: null, actor_role: null,
        source_created_at: staff.created_at, source_record: staff,
        sync_batch_id: batchId, is_current: true, synced_at: new Date().toISOString(),
      });
    }
    for (const customer of customers) {
      if (!customer.created_at) continue;
      activityRows.push({
        organization_id: organizationId, source_id: `customer-created-${customer.id}`,
        module: 'Customers', action: `Customer account created: ${customer.name}.`,
        actor_source_id: null, actor_name: null, actor_role: null,
        source_created_at: customer.created_at, source_record: customer,
        sync_batch_id: batchId, is_current: true, synced_at: new Date().toISOString(),
      });
    }

    // Copy parent records first, then child line items and stock movements.
    await upsertInBatches(central, 'central_products', productRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_customers', customerRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_orders', orderRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_order_items', orderItemRows, 'organization_id,order_source_id,source_item_key');
    await upsertInBatches(central, 'central_inventory_movements', movementRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_staff', staffRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_activity_logs', activityRows, 'organization_id,source_id');

    // Only mark older copies as absent after all current source rows were fetched
    // and their upserts succeeded. Source records themselves are never modified.
    for (const table of [
      'central_products',
      'central_customers',
      'central_orders',
      'central_order_items',
      'central_inventory_movements',
      'central_staff',
      'central_activity_logs',
    ]) {
      await markMissingAsNotCurrent(central, table, organizationId, batchId);
    }

    const recordsFetched = products.length + customers.length + operationalOrders.length +
      orderItemRows.length + operationalStockMovements.length + staffRows.length + activityRows.length;
    const details = {
      batch_id: batchId,
      products: products.length,
      customers: customers.length,
      orders: operationalOrders.length,
      order_items: orderItemRows.length,
      inventory_movements: operationalStockMovements.length,
      staff: staffRows.length,
      activity_logs: activityRows.length,
      demo_labeled_orders_included: orders.filter(row =>
        /^demo(?:[\s_-]|$)/i.test(String(row.order_number ?? '').trim()) ||
        /^demo(?:[\s_-]|$)/i.test(String(row.customer_name ?? '').trim())
      ).length,
      demo_test_inventory_movements_included: stockMovements.filter(row => {
        const reason = String(row.reason ?? '').trim().toLowerCase();
        return reason.includes('demo') || /\btest(?:ing)?\b/.test(reason);
      }).length,
    };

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

    if (finishError) throw new Error(`Data copied, but the sync log could not be finalized: ${finishError.message}`);

    return respond({
      success: true,
      organization: 'Dried Snacks',
      message: 'Dried Snacks data copied into Central Supabase.',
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

    console.error('sync-dried-snacks-to-central failed:', error);
    return respond({ error: 'Dried Snacks synchronization failed.', details: message }, 500);
  }
});
