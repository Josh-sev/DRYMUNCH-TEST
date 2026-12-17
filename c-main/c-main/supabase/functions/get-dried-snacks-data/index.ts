
import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function respond(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (request.method !== 'POST') {
    return respond({ error: 'Method not allowed.' }, 405);
  }

  try {
    // Customer contact details are requested only by Customer Management.
    // All requests still pass the Super Admin check below before external data is read.
    const requestPayload = await request.json().catch(() => ({}));
    const includeCustomerContacts =
      typeof requestPayload === 'object' &&
      requestPayload !== null &&
      requestPayload.includeCustomerContacts === true;
    const includeActivityEvents =
      typeof requestPayload === 'object' &&
      requestPayload !== null &&
      requestPayload.includeActivityEvents === true;

    // 1. Verify the signed-in Centralized Dashboard user.
    const authorization = request.headers.get('Authorization');

    if (!authorization?.startsWith('Bearer ')) {
      return respond({ error: 'A signed-in session is required.' }, 401);
    }

    const centralUrl = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    const driedSnacksUrl = Deno.env.get('DRIED_SNACKS_SUPABASE_URL');
    const driedSnacksSecret = Deno.env.get(
      'DRIED_SNACKS_SUPABASE_SECRET_KEY'
    );

    if (
      !centralUrl ||
      !anonKey ||
      !serviceRoleKey ||
      !driedSnacksUrl ||
      !driedSnacksSecret
    ) {
      return respond({ error: 'Required server configuration is missing.' }, 500);
    }

    const token = authorization.slice('Bearer '.length);

    const callerClient = createClient(centralUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: authData, error: authError } =
      await callerClient.auth.getUser(token);

    if (authError || !authData.user) {
      return respond({ error: 'Your session is invalid or expired.' }, 401);
    }

    // 2. Check the caller's Centralized Dashboard role.
    const centralAdmin = createClient(centralUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: profile, error: profileError } = await centralAdmin
      .from('user_accounts')
      .select('role, status')
      .eq('id', authData.user.id)
      .maybeSingle();

    if (profileError) throw profileError;

    if (profile?.role !== 'super_admin' || profile.status === 'Inactive') {
      return respond({ error: 'Only an active Super Admin can access this data.' }, 403);
    }

    // 3. Connect to the Dried Snacks Supabase project.
    const driedSnacks = createClient(driedSnacksUrl, driedSnacksSecret, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // 4. Retrieve the required business data.
    const [productsResult, ordersResult, stockResult, staffResult] = await Promise.all([
      driedSnacks
        .from('products')
        .select(
          'id, name, category, price, stock, description, image_id, status, reorder_level, created_at, updated_at, created_by_user_id'
        )
        .order('created_at', { ascending: false })
        .limit(500),

      driedSnacks
        .from('orders')
        .select(
          'id, order_number, customer_name, payment_method, items, subtotal, delivery_fee, total, status, created_at, updated_at, customer_id'
        )
        .order('created_at', { ascending: false })
        .limit(500),

      driedSnacks
        .from('stock_movements')
        .select(
          'id, product_id, product_name, movement_type, quantity, stock_before, stock_after, reason, reference, performed_by, created_at, updated_at'
        )
        .order('created_at', { ascending: false })
        .limit(500),

      // Return only safe staff directory fields. Never select password hashes,
      // salts, reset tokens, or login/session data from the external users table.
      driedSnacks
        .from('users')
        .select('id, name, email, role, status, created_at')
        .in('role', ['staff', 'admin'])
        .order('created_at', { ascending: false })
        .limit(500),
    ]);

    if (productsResult.error) throw productsResult.error;
    if (ordersResult.error) throw ordersResult.error;
    if (stockResult.error) throw stockResult.error;
    if (staffResult.error) throw staffResult.error;

    // All source orders and stock movements, including rows with DEMO/mock/test
    // labels, are included in Super Admin operational views.
    const operationalOrders = ordersResult.data ?? [];
    const operationalStockMovements = stockResult.data ?? [];

    // Return the complete customer account directory so Organization Management
    // and Organization Details count the same source records, including customers
    // who have not placed an order yet. Only safe, display-ready fields are selected.
    let customerDetails: {
      orderContacts: Array<{
        id: number;
        customer_id: number | null;
        contact_number: string | null;
        created_at: string;
      }>;
      customers: Array<{
        id: number;
        name: string;
        email: string;
        status: string;
        created_at: string;
      }>;
    } | null = null;

    if (includeCustomerContacts) {
      const [orderContactsResult, customerAccountsResult] = await Promise.all([
        driedSnacks
          .from('orders')
          .select('id, customer_id, contact_number, created_at, order_number, customer_name')
          .order('created_at', { ascending: false })
          .limit(500),
        driedSnacks
          .from('users')
          .select('id, name, email, status, created_at')
          .eq('role', 'customer')
          .order('created_at', { ascending: false })
          .limit(1000),
      ]);

      if (orderContactsResult.error) throw orderContactsResult.error;
      if (customerAccountsResult.error) throw customerAccountsResult.error;

      customerDetails = {
        orderContacts: orderContactsResult.data ?? [],
        customers: customerAccountsResult.data ?? [],
      };
    }

    // Activity history is derived only from source records that actually exist.
    // Some source tables do not store the actor or previous values, so those events
    // are explicitly marked as not captured instead of guessing.
    let activityEvents: Array<{
      id: string;
      module: string;
      action: string;
      actorName: string | null;
      actorRole: string | null;
      created_at: string;
    }> = [];

    if (includeActivityEvents) {
      const { data: activityCustomers, error: activityCustomersError } = await driedSnacks
        .from('users')
        .select('id, name, created_at')
        .eq('role', 'customer')
        .order('created_at', { ascending: false })
        .limit(500);

      if (activityCustomersError) throw activityCustomersError;

      const staffActorRole = (name: string | null) => {
        if (!name) return null;
        const normalizedName = name.trim().toLowerCase();
        const matchingStaff = (staffResult.data ?? []).filter(
          staff => (staff.name ?? '').trim().toLowerCase() === normalizedName
        );
        const matchingCustomers = (activityCustomers ?? []).filter(
          customer => (customer.name ?? '').trim().toLowerCase() === normalizedName
        );

        // A name alone is not enough to assign a role when multiple source users
        // share it. Keep the recorded name, but leave the role unverified.
        if (matchingStaff.length + matchingCustomers.length !== 1) return null;

        const matchedRole = matchingStaff[0]?.role?.toLowerCase() ?? 'customer';
        if (matchedRole === 'admin') return 'Organization Admin';
        if (matchedRole === 'staff') return 'Staff';
        if (matchedRole === 'customer') return 'Customer';
        return null;
      };

      // Inventory movements contain an explicit performed_by field.
      // All inventory movements are represented, including demo/test-labelled rows.
      for (const movement of operationalStockMovements) {

        const actorName = movement.performed_by?.trim() || null;
        const quantity = Number(movement.quantity ?? 0);
        const before = Number(movement.stock_before ?? 0);
        const after = Number(movement.stock_after ?? 0);
        let action = '';

        if (movement.movement_type === 'stock_in') {
          action = `Restocked ${movement.product_name} by ${quantity} units (${before} → ${after}).`;
        } else if (movement.movement_type === 'stock_out') {
          action = `Stock decreased for ${movement.product_name} by ${quantity} units (${before} → ${after}).`;
        } else if (movement.movement_type === 'adjustment') {
          action = `Adjusted ${movement.product_name} stock from ${before} to ${after}.`;
        } else {
          action = `Recorded a ${movement.movement_type} inventory movement for ${movement.product_name}.`;
        }

        if (movement.reason) action += ` Reason: ${movement.reason}.`;
        if (movement.reference) action += ` Reference: ${movement.reference}.`;

        activityEvents.push({
          id: `stock-movement-${movement.id}`,
          module: 'Inventory',
          action,
          actorName,
          actorRole: staffActorRole(actorName),
          created_at: movement.created_at,
        });
      }

      // Orders provide creation and last-update timestamps, but do not retain
      // a complete status-change history or the person who made each update.
      for (const order of operationalOrders) {

        activityEvents.push({
          id: `order-created-${order.id}`,
          module: 'Transactions',
          action: `Transaction recorded for ${order.order_number}, customer: ${order.customer_name ?? 'not listed'} (total ₱${Number(order.total ?? 0).toFixed(2)}; current status: ${order.status}).`,
          actorName: null,
          actorRole: null,
          created_at: order.created_at,
        });

        const createdAt = new Date(order.created_at).getTime();
        const updatedAt = new Date(order.updated_at).getTime();
        if (
          Number.isFinite(createdAt) &&
          Number.isFinite(updatedAt) &&
          updatedAt - createdAt > 1_000
        ) {
          activityEvents.push({
            id: `order-updated-${order.id}`,
            module: 'Transactions',
            action: `Order record last updated: ${order.order_number}. The source stores only the latest update timestamp; changed fields, previous status, and the person responsible are not available.`,
            actorName: null,
            actorRole: null,
            created_at: order.updated_at,
          });
        }
      }

      // Product creation timestamps are available. Product update timestamps
      // are omitted because stock operations also update the product row.
      for (const product of productsResult.data ?? []) {
        if (!product.created_at) continue;
        const creator = (staffResult.data ?? []).find(
          staff => staff.id === product.created_by_user_id
        );
        activityEvents.push({
          id: `product-created-${product.id}`,
          module: 'Products',
          action: `Product added: ${product.name}.`,
          actorName: creator?.name ?? null,
          actorRole: creator?.role?.toLowerCase() === 'admin'
            ? 'Organization Admin'
            : creator?.role?.toLowerCase() === 'staff'
              ? 'Staff'
              : null,
          created_at: product.created_at,
        });
      }

      // Record account creation for actual staff/admin and customer rows.
      for (const user of staffResult.data ?? []) {
        if (!user.created_at) continue;
        activityEvents.push({
          id: `staff-created-${user.id}`,
          module: 'Staff',
          action: `Staff account created: ${user.name} (${user.role}).`,
          actorName: null,
          actorRole: null,
          created_at: user.created_at,
        });
      }

      for (const customer of activityCustomers ?? []) {
        if (!customer.created_at) continue;
        activityEvents.push({
          id: `customer-created-${customer.id}`,
          module: 'Customers',
          action: `Customer account created: ${customer.name}.`,
          actorName: null,
          actorRole: null,
          created_at: customer.created_at,
        });
      }

      activityEvents.sort(
        (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      );
    }

    return respond({
      success: true,
      organization: 'Dried Snacks',
      data: {
        products: productsResult.data,
        orders: operationalOrders,
        stockMovements: operationalStockMovements,
        staff: staffResult.data,
        ...(customerDetails ? { customerDetails } : {}),
        ...(includeActivityEvents ? { activityEvents } : {}),
      },
      counts: {
        products: productsResult.data.length,
        orders: operationalOrders.length,
        stockMovements: operationalStockMovements.length,
        staff: staffResult.data.length,
        demoLabeledOrdersIncluded: operationalOrders.filter(order =>
          /^demo(?:[\s_-]|$)/i.test(String(order.order_number ?? '').trim()) ||
          /^demo(?:[\s_-]|$)/i.test(String(order.customer_name ?? '').trim())
        ).length,
        demoTestStockMovementsIncluded: operationalStockMovements.filter(movement => {
          const reason = String(movement.reason ?? '').trim().toLowerCase();
          return reason.includes('demo') || /\btest(?:ing)?\b/.test(reason);
        }).length,
      },
      sourceNotes: [
        'Inventory actor names come from stock_movements.performed_by; a role is shown only when exactly one source user matches that name.',
        'Product creators are linked through products.created_by_user_id when the matching staff record exists.',
        'Order rows contain creation and latest-update timestamps only; changed fields, status history, and the person responsible for an update are not stored.',
        'Staff and customer account creation records do not identify who created those accounts.',
        'All source orders and inventory movements are included in Super Admin operational views, even when labels contain DEMO, mock, or test; source records remain untouched.',
      ],
    });
  } catch (error) {
    console.error('get-dried-snacks-data error:', error);

    return respond({
      error: 'Unable to retrieve Dried Snacks data. Check the function logs.',
    }, 500);
  }
});
