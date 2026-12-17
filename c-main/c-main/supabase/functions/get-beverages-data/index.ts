import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const ROW_LIMIT = 1000;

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
  if (value === 'customer') return 'Customer';
  return role || null;
}

function isCompletedOrder(status: string | null | undefined) {
  return ['completed', 'delivered'].includes((status ?? '').trim().toLowerCase());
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
    const includeCustomerContacts = requestPayload?.includeCustomerContacts === true;
    const includeActivityEvents = requestPayload?.includeActivityEvents === true;

    // Verify the signed-in user against the Central Super Admin project.
    const authorization = request.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ')) {
      return respond({ error: 'A signed-in Central Super Admin session is required.' }, 401);
    }

    const centralUrl = Deno.env.get('SUPABASE_URL');
    const centralAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const centralServiceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const beveragesUrl = Deno.env.get('BEVERAGES_SUPABASE_URL');
    const beveragesSecret = Deno.env.get('BEVERAGES_SUPABASE_SECRET_KEY');

    if (!centralUrl || !centralAnonKey || !centralServiceRoleKey || !beveragesUrl || !beveragesSecret) {
      return respond({
        error: 'Required server configuration is missing. Check the Central and Beverages Edge Function secrets.',
      }, 500);
    }

    const token = authorization.slice('Bearer '.length);
    const callerClient = createClient(centralUrl, centralAnonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: authData, error: authError } = await callerClient.auth.getUser(token);
    if (authError || !authData.user) {
      return respond({ error: 'Your Central Super Admin session is invalid or expired.' }, 401);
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
    if (account?.role !== 'super_admin' || String(account.status ?? '').toLowerCase() === 'inactive') {
      return respond({ error: 'Only an active Central Super Admin can access Beverages data.' }, 403);
    }

    // The Beverages secret is used only server-side and is never returned to the browser.
    const beverages = createClient(beveragesUrl, beveragesSecret, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const [
      productsResult,
      variantsResult,
      ordersResult,
      itemsResult,
      paymentsResult,
      profilesResult,
      movementsResult,
    ] = await Promise.all([
      beverages.from('products')
        .select('id, sku, name, description, image_url, category, price, stock, reorder_level, status, created_at, updated_at')
        .order('created_at', { ascending: false }).limit(ROW_LIMIT),
      beverages.from('product_variants')
        .select('id, product_id, label, weight_grams, price, stock, is_active, created_at, updated_at')
        .order('created_at', { ascending: false }).limit(ROW_LIMIT * 3),
      beverages.from('orders')
        .select('id, order_number, customer_id, status, subtotal, shipping_fee, total, payment_method, delivery_address, contact_number, notes, created_at, updated_at')
        .order('created_at', { ascending: false }).limit(ROW_LIMIT),
      beverages.from('order_items')
        .select('id, order_id, product_id, product_name, unit_price, quantity, line_total, variant_id, variant_label, weight_grams')
        .limit(ROW_LIMIT * 3),
      beverages.from('payments')
        .select('id, order_id, amount, method, status, reference_number, paid_at, created_at')
        .order('created_at', { ascending: false }).limit(ROW_LIMIT * 2),
      beverages.from('profiles')
        .select('id, full_name, phone, address, role, is_active, created_at, updated_at, email')
        .order('created_at', { ascending: false }).limit(ROW_LIMIT),
      beverages.from('inventory_movements')
        .select('id, product_id, quantity_change, movement_type, note, created_by, created_at')
        .order('created_at', { ascending: false }).limit(ROW_LIMIT * 2),
    ]);

    for (const result of [
      productsResult,
      variantsResult,
      ordersResult,
      itemsResult,
      paymentsResult,
      profilesResult,
      movementsResult,
    ]) {
      if (result.error) throw result.error;
    }

    const productsSource = productsResult.data ?? [];
    const variants = variantsResult.data ?? [];
    const ordersSource = ordersResult.data ?? [];
    const orderItems = itemsResult.data ?? [];
    const payments = paymentsResult.data ?? [];
    const profiles = profilesResult.data ?? [];
    const movements = movementsResult.data ?? [];

    const profileById = new Map(profiles.map((profile: any) => [String(profile.id), profile]));
    const productById = new Map(productsSource.map((product: any) => [String(product.id), product]));

    const variantsByProductId = new Map<string, Array<Record<string, unknown>>>();
    for (const variant of variants as any[]) {
      const key = String(variant.product_id);
      const rows = variantsByProductId.get(key) ?? [];
      rows.push({
        id: variant.id,
        label: variant.label,
        weight_grams: variant.weight_grams,
        price: variant.price,
        stock: variant.stock,
        is_active: variant.is_active,
        created_at: variant.created_at,
        updated_at: variant.updated_at,
      });
      variantsByProductId.set(key, rows);
    }

    const products = (productsSource as any[]).map(product => ({
      ...product,
      variants: variantsByProductId.get(String(product.id)) ?? [],
    }));

    const itemsByOrderId = new Map<string, Array<Record<string, unknown>>>();
    for (const item of orderItems as any[]) {
      const key = String(item.order_id);
      const rows = itemsByOrderId.get(key) ?? [];
      rows.push({
        id: item.id,
        product_id: item.product_id,
        product_name: item.product_name,
        name: item.product_name,
        quantity: item.quantity,
        unit_price: item.unit_price,
        line_total: item.line_total,
        variant_id: item.variant_id,
        variant_label: item.variant_label,
        weight_grams: item.weight_grams,
      });
      itemsByOrderId.set(key, rows);
    }

    const orders = (ordersSource as any[]).map(order => {
      const customer = order.customer_id ? profileById.get(String(order.customer_id)) : null;
      return {
        ...order,
        total_amount: order.total,
        customer_name: customer?.full_name ?? null,
        customer_email: customer?.email ?? null,
        customer_contact: order.contact_number ?? customer?.phone ?? null,
        items: itemsByOrderId.get(String(order.id)) ?? [],
      };
    });

    const completedSpendByCustomer = new Map<string, number>();
    const orderCountByCustomer = new Map<string, number>();
    for (const order of orders as any[]) {
      if (!order.customer_id) continue;
      const customerId = String(order.customer_id);
      orderCountByCustomer.set(customerId, (orderCountByCustomer.get(customerId) ?? 0) + 1);
      if (isCompletedOrder(order.status)) {
        completedSpendByCustomer.set(
          customerId,
          (completedSpendByCustomer.get(customerId) ?? 0) + Number(order.total ?? 0),
        );
      }
    }

    const customers = (profiles as any[])
      .filter(profile => String(profile.role ?? '').trim().toLowerCase() === 'customer')
      .map(profile => ({
        id: profile.id,
        email: profile.email,
        name: profile.full_name,
        status: profile.is_active ? 'Active' : 'Inactive',
        is_active: profile.is_active,
        order_count: orderCountByCustomer.get(String(profile.id)) ?? 0,
        total_spent: completedSpendByCustomer.get(String(profile.id)) ?? 0,
        created_at: profile.created_at,
      }));

    // The connected Beverages project stores personnel directly in public.profiles.
    // It does not have a public.staff_profiles table, so derive the staff directory
    // from the profile role enum and keep optional HR-only fields empty.
    const staff = (profiles as any[])
      .filter(profile => {
        const role = String(profile.role ?? '').trim().toLowerCase();
        return [
          'admin',
          'organization_admin',
          'owner',
          'staff',
          'employee',
          'manager',
          'sales_manager',
          'inventory_manager',
        ].includes(role);
      })
      .map(profile => ({
        id: profile.id,
        name: profile.full_name,
        email: profile.email,
        phone: profile.phone,
        role: profile.role,
        job_title: null,
        employee_code: null,
        hired_at: null,
        status: profile.is_active ? 'Active' : 'Inactive',
        is_active: profile.is_active,
        last_login_at: null,
        created_at: profile.created_at,
      }));

    const stockMovements = (movements as any[]).map(movement => {
      const product = productById.get(String(movement.product_id));
      const actor = movement.created_by ? profileById.get(String(movement.created_by)) : null;
      const delta = Number(movement.quantity_change ?? 0);
      return {
        id: movement.id,
        product_id: movement.product_id,
        product_name: product?.name ?? null,
        movement_type: movement.movement_type,
        quantity: Math.abs(delta),
        quantity_delta: delta,
        note: movement.note,
        reason: movement.note,
        actor_id: movement.created_by,
        performed_by: actor?.full_name ?? null,
        actor_role: roleLabel(actor?.role),
        created_at: movement.created_at,
        stock_before: null,
        stock_after: null,
      };
    });

    const orderById = new Map((orders as any[]).map(order => [String(order.id), order]));
    const transactions = (payments as any[]).map(payment => {
      const order = orderById.get(String(payment.order_id));
      const itemNames = (order?.items ?? []).map((item: any) =>
        item.variant_label ? `${item.product_name} (${item.variant_label})` : item.product_name
      ).filter(Boolean);
      return {
        id: payment.id,
        order_id: payment.order_id,
        order_number: order?.order_number ?? null,
        customer_id: order?.customer_id ?? null,
        customer_name: order?.customer_name ?? null,
        product: itemNames.join(', '),
        quantity: (order?.items ?? []).reduce((sum: number, item: any) => sum + Number(item.quantity ?? 0), 0),
        amount: payment.amount,
        payment_method: payment.method ?? order?.payment_method ?? null,
        date: payment.paid_at ?? payment.created_at,
        status: payment.status,
        reference_number: payment.reference_number,
        created_at: payment.created_at,
      };
    });

    let customerDetails: Record<string, unknown> | null = null;
    if (includeCustomerContacts) {
      customerDetails = {
        customers: (customers as any[]).map(customer => {
          const profile = profileById.get(String(customer.id));
          return { ...customer, phone: profile?.phone ?? null, address: profile?.address ?? null };
        }),
        orderContacts: (ordersSource as any[]).map(order => ({
          customer_id: order.customer_id,
          contact_number: order.contact_number,
          delivery_address: order.delivery_address,
          created_at: order.created_at,
        })),
      };
    }

    let activityEvents: Array<Record<string, unknown>> | undefined;
    if (includeActivityEvents) {
      const movementEvents = (movements as any[]).map(movement => {
        const product = productById.get(String(movement.product_id));
        const actor = movement.created_by ? profileById.get(String(movement.created_by)) : null;
        const quantity = Number(movement.quantity_change ?? 0);
        const sign = quantity > 0 ? '+' : '';
        return {
          id: String(movement.id),
          module: 'inventory_movements',
          action: `Inventory movement for ${product?.name ?? 'product'}: ${movement.movement_type} (${sign}${quantity})${movement.note ? ` — ${movement.note}` : ''}`,
          sourceAction: movement.movement_type,
          entity_id: movement.product_id,
          actor_id: movement.created_by ?? null,
          actorName: actor?.full_name ?? null,
          actorRole: roleLabel(actor?.role),
          created_at: movement.created_at,
        };
      });

      const orderEvents = (ordersSource as any[]).map(order => {
        const customer = order.customer_id
          ? profileById.get(String(order.customer_id))
          : null;
        const customerReference = customer?.full_name
          ? ` for customer ${customer.full_name}`
          : '';

        return {
          id: `order-${order.id}`,
          module: 'orders',
          action: `Order created${customerReference} (${order.order_number}). The source customer link does not identify the staff member who processed the order.`,
          sourceAction: 'insert',
          entity_id: order.id,
          // customer_id identifies the customer associated with the order,
          // not the staff member who created or processed the transaction.
          actor_id: null,
          actorName: null,
          actorRole: null,
          created_at: order.created_at,
        };
      });

      const paymentEvents = (payments as any[]).map(payment => {
        const order = orderById.get(String(payment.order_id));
        return {
          id: `payment-${payment.id}`,
          module: 'payments',
          action: `Payment ${payment.status ?? 'recorded'} for order ${order?.order_number ?? payment.order_id} — ${payment.method ?? 'method not recorded'}`,
          sourceAction: payment.status,
          entity_id: payment.id,
          actor_id: null,
          actorName: null,
          actorRole: null,
          created_at: payment.paid_at ?? payment.created_at,
        };
      });

      activityEvents = [...movementEvents, ...orderEvents, ...paymentEvents]
        .sort((a, b) => new Date(String(b.created_at)).getTime() - new Date(String(a.created_at)).getTime())
        .slice(0, 2000);
    }

    return respond({
      success: true,
      organization: 'Beverages',
      data: {
        products,
        productVariants: variants,
        orders,
        orderItems,
        payments,
        transactions,
        stockMovements,
        staff,
        customers,
        ...(customerDetails ? { customerDetails } : {}),
        ...(includeActivityEvents ? { activityEvents: activityEvents ?? [] } : {}),
        organizationSettings: null,
      },
      counts: {
        products: products.length,
        productVariants: variants.length,
        orders: orders.length,
        orderItems: orderItems.length,
        payments: payments.length,
        transactions: transactions.length,
        stockMovements: stockMovements.length,
        staff: staff.length,
        customers: customers.length,
        activityEvents: activityEvents?.length ?? 0,
      },
      sourceNotes: [
        'Beverages exposes no dedicated activity_logs table. Activity events are derived from orders, payments, and inventory_movements.',
        'inventory_movements.created_by identifies inventory actors. orders.customer_id identifies the customer linked to an order, not the staff member who processed it. Payment records have no processor/actor field.',
        'The source schema has no organization settings table or last-login field; those values are not invented.',
        'Product variants are returned separately and nested under their parent products. Parent product stock is preserved as stored.',
      ],
    });
  } catch (error) {
    console.error('get-beverages-data error:', error);
    return respond({
      error: 'Unable to retrieve Beverages data. Check the central Edge Function logs.',
    }, 500);
  }
});
