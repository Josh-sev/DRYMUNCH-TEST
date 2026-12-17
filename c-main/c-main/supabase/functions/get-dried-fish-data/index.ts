import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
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
  if (value === 'admin' || value === 'organization_admin' || value === 'owner') {
    return 'Organization Admin';
  }
  if (value === 'staff' || value === 'employee') return 'Staff';
  if (value === 'customer') return 'Customer';
  return role || null;
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (request.method !== 'POST') {
    return respond({ error: 'Method not allowed.' }, 405);
  }

  try {
    const requestPayload = await request.json().catch(() => ({}));
    const includeCustomerContacts =
      typeof requestPayload === 'object' &&
      requestPayload !== null &&
      requestPayload.includeCustomerContacts === true;
    const includeActivityEvents =
      typeof requestPayload === 'object' &&
      requestPayload !== null &&
      requestPayload.includeActivityEvents === true;

    // Verify the signed-in user against the central Super Admin project.
    const authorization = request.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ')) {
      return respond({ error: 'A signed-in session is required.' }, 401);
    }

    const centralUrl = Deno.env.get('SUPABASE_URL');
    const centralAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const centralServiceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const driedFishUrl = Deno.env.get('DRIED_FISH_SUPABASE_URL');
    const driedFishSecret = Deno.env.get('DRIED_FISH_SUPABASE_SECRET_KEY');

    if (!centralUrl || !centralAnonKey || !centralServiceRoleKey || !driedFishUrl || !driedFishSecret) {
      return respond({ error: 'Required server configuration is missing. Check the central and Dried Fish function secrets.' }, 500);
    }

    const token = authorization.slice('Bearer '.length);
    const callerClient = createClient(centralUrl, centralAnonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: authData, error: authError } = await callerClient.auth.getUser(token);
    if (authError || !authData.user) {
      return respond({ error: 'Your session is invalid or expired.' }, 401);
    }

    const centralAdmin = createClient(centralUrl, centralServiceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: account, error: accountError } = await centralAdmin
      .from('user_accounts')
      .select('role, status')
      .eq('id', authData.user.id)
      .maybeSingle();

    if (accountError) throw accountError;
    if (account?.role !== 'super_admin' || account.status === 'Inactive') {
      return respond({ error: 'Only an active Super Admin can access this data.' }, 403);
    }

    // Use the Dried Fish secret key only on the server. It never reaches the browser.
    const driedFish = createClient(driedFishUrl, driedFishSecret, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const [
      productsResult,
      ordersResult,
      itemsResult,
      movementsResult,
      transactionsResult,
      profilesResult,
      settingsResult,
    ] = await Promise.all([
      driedFish
        .from('products')
        .select('id, name, category, price, stock, description, image_url, status, archived, reorder_level, created_at, updated_at')
        .order('created_at', { ascending: false })
        .limit(1000),
      driedFish
        .from('orders')
        .select('id, order_number, customer_id, customer_name, customer_contact, delivery_address, payment_method, status, payment_status, subtotal, shipping_fee, total_amount, created_at, updated_at')
        .order('created_at', { ascending: false })
        .limit(1000),
      driedFish
        .from('order_items')
        .select('id, order_id, product_id, product_name, quantity, unit_price, line_total, created_at')
        .order('created_at', { ascending: false })
        .limit(3000),
      driedFish
        .from('inventory_movements')
        .select('id, product_id, product_name, movement_type, quantity_delta, order_id, note, created_by, created_at')
        .order('created_at', { ascending: false })
        .limit(1000),
      driedFish
        .from('transactions')
        .select('id, order_id, customer_id, customer_name, product, product_id, quantity, amount, payment_method, date, status')
        .order('date', { ascending: false })
        .limit(1000),
      driedFish
        .from('profiles')
        .select('id, email, full_name, phone, role, job_title, status, last_login_at, created_at')
        .order('created_at', { ascending: false })
        .limit(1000),
      driedFish
        .from('organization_settings')
        .select('id, organization_name, company_name, organization_code, admin_email, notifications_enabled, low_stock_alerts, report_reminders, updated_by, updated_at')
        .limit(1)
        .maybeSingle(),
    ]);

    for (const result of [
      productsResult,
      ordersResult,
      itemsResult,
      movementsResult,
      transactionsResult,
      profilesResult,
      settingsResult,
    ]) {
      if (result.error) throw result.error;
    }

    const profiles = profilesResult.data ?? [];
    const profileById = new Map(profiles.map(profile => [profile.id, profile]));
    const orderItemsByOrderId = new Map<string, Array<Record<string, unknown>>>();

    for (const item of itemsResult.data ?? []) {
      const key = String(item.order_id);
      const rows = orderItemsByOrderId.get(key) ?? [];
      rows.push({
        id: item.id,
        product_id: item.product_id,
        product_name: item.product_name,
        name: item.product_name,
        quantity: item.quantity,
        unit_price: item.unit_price,
        line_total: item.line_total,
      });
      orderItemsByOrderId.set(key, rows);
    }

    const orders = (ordersResult.data ?? []).map(order => ({
      ...order,
      // Keep aliases used by the central dashboard's shared transaction summaries.
      total: order.total_amount,
      items: orderItemsByOrderId.get(String(order.id)) ?? [],
    }));

    const staff = profiles
      .filter(profile => !['customer'].includes((profile.role ?? '').trim().toLowerCase()))
      .map(profile => ({
        id: profile.id,
        name: profile.full_name,
        email: profile.email,
        phone: profile.phone,
        role: profile.role,
        job_title: profile.job_title,
        status: profile.status,
        last_login_at: profile.last_login_at,
        created_at: profile.created_at,
      }));

    const customers = profiles
      .filter(profile => (profile.role ?? '').trim().toLowerCase() === 'customer')
      .map(profile => ({
        id: profile.id,
        email: profile.email,
        name: profile.full_name,
        status: profile.status,
        created_at: profile.created_at,
      }));

    const stockMovements = (movementsResult.data ?? []).map(movement => {
      const actor = movement.created_by ? profileById.get(movement.created_by) : null;
      return {
        id: movement.id,
        product_id: movement.product_id,
        product_name: movement.product_name,
        movement_type: movement.movement_type,
        quantity: Math.abs(Number(movement.quantity_delta ?? 0)),
        quantity_delta: Number(movement.quantity_delta ?? 0),
        order_id: movement.order_id,
        reason: movement.note,
        note: movement.note,
        actor_id: movement.created_by,
        performed_by: actor?.full_name ?? null,
        actor_role: roleLabel(actor?.role),
        created_at: movement.created_at,
        // The source table does not store before/after stock snapshots.
        stock_before: null,
        stock_after: null,
      };
    });

    let customerDetails: Record<string, unknown> | null = null;
    if (includeCustomerContacts) {
      customerDetails = {
        orderContacts: (ordersResult.data ?? []).map(order => ({
          customer_id: order.customer_id,
          contact_number: order.customer_contact,
          created_at: order.created_at,
        })),
        customers,
      };
    }

    let activityEvents: Array<Record<string, unknown>> | undefined;
    if (includeActivityEvents) {
      activityEvents = (await driedFish
        .from('activity_logs')
        .select('id, actor_id, entity_type, action, description, entity_id, created_at')
        .order('created_at', { ascending: false })
        .limit(2000)
        .then(({ data, error }) => {
          if (error) throw error;
          return (data ?? []).map(event => {
            const actor = event.actor_id ? profileById.get(event.actor_id) : null;
            return {
              id: String(event.id),
              module: event.entity_type,
              action: event.description?.trim() || event.action,
              sourceAction: event.action,
              entity_id: event.entity_id,
              actor_id: event.actor_id,
              actorName: actor?.full_name ?? null,
              actorRole: roleLabel(actor?.role),
              created_at: event.created_at,
            };
          });
        }));
    }

    return respond({
      success: true,
      organization: 'Dried Fish',
      data: {
        products: productsResult.data ?? [],
        orders,
        orderItems: itemsResult.data ?? [],
        transactions: transactionsResult.data ?? [],
        stockMovements,
        staff,
        ...(customerDetails ? { customerDetails } : {}),
        ...(includeActivityEvents ? { activityEvents: activityEvents ?? [] } : {}),
        organizationSettings: settingsResult.data ?? null,
      },
      counts: {
        products: productsResult.data?.length ?? 0,
        orders: orders.length,
        orderItems: itemsResult.data?.length ?? 0,
        transactions: transactionsResult.data?.length ?? 0,
        stockMovements: stockMovements.length,
        staff: staff.length,
        customers: customers.length,
        activityEvents: activityEvents?.length ?? 0,
      },
      sourceNotes: [
        'Activity actors are linked through activity_logs.actor_id and profiles.id.',
        'Entries with a null actor_id, or an actor_id without a matching profile, cannot be attributed from the available source records.',
        'The feed does not infer missing actors from timestamps or related records.',
      ],
    });
  } catch (error) {
    console.error('get-dried-fish-data error:', error);
    return respond({
      error: 'Unable to retrieve Dried Fish data. Check the central Edge Function logs.',
    }, 500);
  }
});
