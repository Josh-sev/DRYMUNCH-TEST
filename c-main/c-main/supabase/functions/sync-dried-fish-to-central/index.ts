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
    if (error) throw new Error('Could not copy ' + table + ': ' + error.message);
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
  if (error) throw new Error('Could not reconcile ' + table + ': ' + error.message);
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
  const driedFishUrl = Deno.env.get('DRIED_FISH_SUPABASE_URL');
  const driedFishSecret = Deno.env.get('DRIED_FISH_SUPABASE_SECRET_KEY');

  if (!centralUrl || !serviceRoleKey || !driedFishUrl || !driedFishSecret) {
    return respond({ error: 'Required server-side Central or Dried Fish configuration is missing.' }, 500);
  }

  const central = createClient(centralUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: tokenValid, error: tokenError } = await central.rpc(
    'verify_drf_sync_token',
    { p_token: syncToken },
  );
  if (tokenError || tokenValid !== true) {
    return respond({ error: 'The synchronization credential is invalid.' }, 401);
  }

  const { data: organization, error: organizationError } = await central
    .from('organizations')
    .select('id')
    .eq('org_code', 'DRF')
    .single();

  if (organizationError || !organization) {
    return respond({ error: 'The Dried Fish organization is not configured in Central Supabase.' }, 500);
  }

  const organizationId = organization.id as string;
  const batchId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  const { data: log, error: logError } = await central
    .from('central_sync_logs')
    .insert({
      organization_id: organizationId,
      dataset: 'dried_fish_all',
      status: 'running',
      details: {
        trigger: 'scheduled_or_manual',
        batch_id: batchId,
        customer_policy: 'all customer profiles are classified as live in Central; original source record_source is preserved separately',
        central_customer_classification: 'live',
        original_source_record_source_preserved: true,
        mock_linked_orders_excluded: false,
      },
      started_at: startedAt,
    })
    .select('id')
    .single();

  if (logError || !log) {
    return respond({ error: 'Could not create the synchronization log.' }, 500);
  }

  try {
    // The Dried Fish project is read-only in this integration. All writes target Central Supabase.
    const source = createClient(driedFishUrl, driedFishSecret, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const [products, profiles, allOrders, allOrderItems, allMovements, sourceActivityLogs] = await Promise.all([
      fetchAllRows<any>((from, to) => source
        .from('products')
        .select('id, name, category, price, stock, description, image_url, status, archived, reorder_level, created_at, updated_at')
        .order('id', { ascending: true })
        .range(from, to)),
      fetchAllRows<any>((from, to) => source
        .from('profiles')
        .select('id, email, full_name, phone, role, job_title, status, created_at, updated_at, record_source')
        .order('id', { ascending: true })
        .range(from, to)),
      fetchAllRows<any>((from, to) => source
        .from('orders')
        .select('id, order_number, customer_id, customer_name, customer_contact, delivery_address, payment_method, status, payment_status, subtotal, shipping_fee, total_amount, created_at, updated_at')
        .order('id', { ascending: true })
        .range(from, to)),
      fetchAllRows<any>((from, to) => source
        .from('order_items')
        .select('id, order_id, product_id, product_name, quantity, unit_price, line_total, created_at')
        .order('id', { ascending: true })
        .range(from, to)),
      fetchAllRows<any>((from, to) => source
        .from('inventory_movements')
        .select('id, product_id, product_name, movement_type, quantity_delta, order_id, note, created_by, created_at')
        .order('id', { ascending: true })
        .range(from, to)),
      fetchAllRows<any>((from, to) => source
        .from('activity_logs')
        .select('id, actor_id, entity_type, action, description, entity_id, created_at')
        .order('created_at', { ascending: true })
        .range(from, to)),
    ]);

    const profileById = new Map(profiles.map((profile: any) => [String(profile.id), profile]));
    const customerProfiles = profiles.filter((profile: any) =>
      String(profile.role ?? '').trim().toLowerCase() === 'customer'
    );
    const liveCustomerProfiles = customerProfiles.filter((profile: any) =>
      String(profile.record_source ?? '').trim().toLowerCase() === 'live'
    );
    const mockCustomerProfiles = customerProfiles.filter((profile: any) =>
      String(profile.record_source ?? '').trim().toLowerCase() === 'mock'
    );
    // Preserve all source customer profiles in the Central replica. Their original
    // record_source value is retained so the dashboard can clearly mark sample/mock rows.
    // This changes Central only; the Dried Fish source remains read-only.
    const orders = allOrders;
    const allOrderIds = new Set(orders.map((order: any) => String(order.id)));
    const orderItems = allOrderItems.filter((item: any) => allOrderIds.has(String(item.order_id)));

    // Preserve inventory movements linked to any operational order. For standalone
    // movements, retain unattributed entries and entries attributed to live profiles.
    // Mock-profile actor IDs/names are redacted below, not copied into central attribution.
    const movements = allMovements.filter((movement: any) => {
      if (movement.order_id) return allOrderIds.has(String(movement.order_id));
      if (!movement.created_by) return true;
      const actor = profileById.get(String(movement.created_by));
      return String(actor?.record_source ?? '').trim().toLowerCase() === 'live';
    });


    const staffRows = profiles
      .filter((profile: any) =>
        String(profile.role ?? '').trim().toLowerCase() !== 'customer'
        && String(profile.role ?? '').trim().toLowerCase() !== 'super_admin'
        && String(profile.record_source ?? '').trim().toLowerCase() === 'live'
      )
      .map((profile: any) => {
        const normalizedRole = String(profile.role ?? '').trim().toLowerCase();
        const displayRole = ['admin', 'organization_admin', 'owner'].includes(normalizedRole)
          ? 'Organization Admin'
          : ['staff', 'employee'].includes(normalizedRole)
            ? profile.job_title?.trim() || 'Staff'
            : profile.job_title?.trim() || String(profile.role ?? 'Staff');
        return {
          organization_id: organizationId, source_id: String(profile.id),
          full_name: String(profile.full_name ?? 'Unnamed staff member'),
          email: profile.email ?? null, role: displayRole, contact: profile.phone ?? null,
          status: String(profile.status ?? 'Active'),
          source_created_at: profile.created_at ?? null,
          source_updated_at: profile.updated_at ?? null,
          source_record: {
            id: profile.id, full_name: profile.full_name, email: profile.email,
            role: profile.role, job_title: profile.job_title, status: profile.status,
            record_source: profile.record_source, created_at: profile.created_at,
            updated_at: profile.updated_at,
          },
          sync_batch_id: batchId, is_current: true, synced_at: new Date().toISOString(),
        };
      });

    const liveProfileById = new Map(
      profiles
        .filter((profile: any) => String(profile.record_source ?? '').trim().toLowerCase() === 'live')
        .map((profile: any) => [String(profile.id), profile]),
    );
    const activityRows = sourceActivityLogs.map((event: any) => {
      const actor = event.actor_id ? liveProfileById.get(String(event.actor_id)) : null;
      const rawRole = String(actor?.role ?? '').trim().toLowerCase();
      const actorRole = rawRole === 'staff' || rawRole === 'employee'
        ? 'Staff'
        : rawRole === 'customer' ? 'Customer'
        : rawRole === 'admin' || rawRole === 'organization_admin' || rawRole === 'owner'
          ? 'Organization Admin'
          : actor?.job_title?.trim() || (actor?.role ?? null);
      return {
        organization_id: organizationId, source_id: String(event.id),
        module: event.entity_type ?? null,
        action: String(event.description?.trim() || event.action || 'Activity recorded'),
        actor_source_id: actor ? String(actor.id) : null,
        actor_name: actor?.full_name ?? null, actor_role: actorRole,
        source_created_at: event.created_at ?? null, source_record: event,
        sync_batch_id: batchId, is_current: true, synced_at: new Date().toISOString(),
      };
    });

    const productRows = products.map((row: any) => ({
      organization_id: organizationId,
      source_id: String(row.id),
      product_name: String(row.name ?? 'Unnamed product'),
      category: row.category ?? null,
      price: asNumber(row.price),
      stock: asNumber(row.stock),
      description: row.description ?? null,
      status: row.status ?? (row.archived ? 'archived' : 'active'),
      reorder_level: asNumber(row.reorder_level),
      image_url: row.image_url ?? null,
      source_created_at: row.created_at ?? null,
      source_updated_at: row.updated_at ?? null,
      source_record: row,
      sync_batch_id: batchId,
      is_current: true,
      synced_at: new Date().toISOString(),
    }));

    const customerRows = customerProfiles.map((row: any) => ({
      organization_id: organizationId,
      source_id: String(row.id),
      customer_name: String(row.full_name ?? 'Unnamed customer'),
      email: row.email ?? null,
      status: row.status ?? null,
      source_created_at: row.created_at ?? null,
      source_updated_at: row.updated_at ?? null,
      source_record: {
        id: row.id,
        full_name: row.full_name,
        email: row.email,
        role: row.role,
        status: row.status,
        record_source: 'live',
        original_record_source: row.record_source ?? null,
        central_classification: 'live',
        created_at: row.created_at,
        updated_at: row.updated_at,
      },
      sync_batch_id: batchId,
      is_current: true,
      synced_at: new Date().toISOString(),
    }));

    const orderRows = orders.map((row: any) => {
      const customer = profileById.get(String(row.customer_id));
      return {
        organization_id: organizationId,
        source_id: String(row.id),
        transaction_number: row.order_number ?? null,
        customer_source_id: String(row.customer_id),
        customer_name: row.customer_name ?? customer?.full_name ?? null,
        contact_number: row.customer_contact ?? null,
        delivery_address: row.delivery_address ?? null,
        payment_method: row.payment_method ?? null,
        status: row.status ?? null,
        subtotal: asNumber(row.subtotal),
        delivery_fee: asNumber(row.shipping_fee),
        total_amount: asNumber(row.total_amount),
        source_created_at: row.created_at ?? null,
        source_updated_at: row.updated_at ?? null,
        source_record: row,
        sync_batch_id: batchId,
        is_current: true,
        synced_at: new Date().toISOString(),
      };
    });

    const orderItemRows = orderItems.map((row: any) => ({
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

    const productById = new Map(products.map((product: any) => [String(product.id), product]));
    const movementRows = movements.map((row: any) => {
      const product = productById.get(String(row.product_id));
      const actor = row.created_by ? profileById.get(String(row.created_by)) : null;
      const actorIsLive = String(actor?.record_source ?? '').trim().toLowerCase() === 'live';
      const delta = Number(row.quantity_delta ?? 0);
      return {
        organization_id: organizationId,
        source_id: String(row.id),
        product_source_id: row.product_id === null || row.product_id === undefined ? null : String(row.product_id),
        product_name: row.product_name ?? product?.name ?? null,
        movement_type: row.movement_type ?? null,
        quantity: Math.abs(delta),
        stock_before: null,
        stock_after: null,
        reason: row.note ?? null,
        reference: row.order_id ? String(row.order_id) : null,
        performed_by: actorIsLive ? actor?.full_name ?? null : null,
        source_created_at: row.created_at ?? null,
        source_updated_at: row.created_at ?? null,
        source_record: {
          ...row,
          created_by: actorIsLive ? row.created_by : null,
          quantity_delta: delta,
          actor_name: actorIsLive ? actor?.full_name ?? null : null,
          actor_role: actorIsLive ? actor?.role ?? null : null,
        },
        sync_batch_id: batchId,
        is_current: true,
        synced_at: new Date().toISOString(),
      };
    });

    // Upsert parent rows before their children. No source rows are inserted, updated, or deleted.
    await upsertInBatches(central, 'central_products', productRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_customers', customerRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_orders', orderRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_order_items', orderItemRows, 'organization_id,order_source_id,source_item_key');
    await upsertInBatches(central, 'central_inventory_movements', movementRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_staff', staffRows, 'organization_id,source_id');
    await upsertInBatches(central, 'central_activity_logs', activityRows, 'organization_id,source_id');

    // Reconcile only after the complete live dataset was fetched and all upserts succeeded.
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

    const details = {
      batch_id: batchId,
      products: productRows.length,
      customers: customerRows.length,
      orders: orderRows.length,
      order_items: orderItemRows.length,
      inventory_movements: movementRows.length,
      staff: staffRows.length,
      activity_logs: activityRows.length,
      central_live_customer_profiles: customerRows.length,
      original_source_live_customer_profiles: liveCustomerProfiles.length,
      original_source_mock_customer_profiles: mockCustomerProfiles.length,
      included_orders_linked_to_mock_labeled_profiles: orders.filter((order: any) => {
        const customer = profileById.get(String(order.customer_id));
        return String(customer?.role ?? '').trim().toLowerCase() === 'customer'
          && String(customer?.record_source ?? '').trim().toLowerCase() !== 'live';
      }).length,
      excluded_mock_linked_orders: 0,
      excluded_order_items: allOrderItems.length - orderItems.length,
      excluded_inventory_movements: allMovements.length - movements.length,
    };
    const recordsFetched = productRows.length + customerRows.length + orderRows.length +
      orderItemRows.length + movementRows.length + staffRows.length + activityRows.length;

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

    if (finishError) throw new Error('Data copied, but the sync log could not be finalized: ' + finishError.message);

    return respond({
      success: true,
      organization: 'Dried Fish',
      message: 'All Dried Fish customer profiles and operational orders copied; all customer profiles are classified as live in Central while original source labels are retained separately.',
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

    console.error('sync-dried-fish-to-central failed:', error);
    return respond({ error: 'Dried Fish synchronization failed.', details: message }, 500);
  }
});
