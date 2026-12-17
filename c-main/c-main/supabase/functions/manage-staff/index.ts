import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const allowedRoles = new Set([
  'Organization Manager',
  'Inventory Staff',
  'Sales Staff',
  'Production Staff',
]);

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
  if (request.method !== 'POST') return respond({ error: 'Method not allowed' }, 405);

  try {
    const authorization = request.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ')) {
      return respond({ error: 'A valid signed-in session is required.' }, 401);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      return respond({ error: 'Server authentication is not configured.' }, 500);
    }

    const token = authorization.slice('Bearer '.length);
    const callerClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: authData, error: authError } = await callerClient.auth.getUser(token);
    if (authError || !authData.user) return respond({ error: 'Your session is invalid or expired.' }, 401);

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: callerProfile, error: callerProfileError } = await admin
      .from('user_accounts')
      .select('role, status')
      .eq('id', authData.user.id)
      .maybeSingle();

    if (callerProfileError) throw callerProfileError;
    if (callerProfile?.role !== 'super_admin' || callerProfile.status === 'Inactive') {
      return respond({ error: 'Only an active Super Admin can manage staff accounts.' }, 403);
    }

    const body = await request.json();
    const action = String(body?.action ?? '');

    if (action === 'create') {
      return respond({ error: 'Creating staff accounts is disabled in the centralized dashboard.' }, 403);
    }

    const userId = String(body.user_id ?? '');
    if (!userId) return respond({ error: 'A staff account ID is required.' }, 400);

    const { data: target, error: targetError } = await admin
      .from('user_accounts')
      .select('id, role, organization_id')
      .eq('id', userId)
      .maybeSingle();
    if (targetError) throw targetError;
    if (!target || target.role === 'super_admin') {
      return respond({ error: 'The selected staff account was not found or cannot be managed.' }, 404);
    }

    if (action === 'update') {
      const fullName = String(body.full_name ?? '').trim();
      const email = String(body.email ?? '').trim().toLowerCase();
      const role = String(body.role ?? '');
      const organizationId = String(body.organization_id ?? '');
      const contact = String(body.contact ?? '').trim();

      if (!fullName || !email || !organizationId || !allowedRoles.has(role)) {
        return respond({ error: 'Enter a name, valid email, organization, and permitted staff role.' }, 400);
      }

      const { data: organization, error: organizationError } = await admin
        .from('organizations')
        .select('id, status')
        .eq('id', organizationId)
        .maybeSingle();
      if (organizationError) throw organizationError;
      if (!organization || organization.status === 'Inactive') {
        return respond({ error: 'Choose an active organization.' }, 400);
      }

      const { error: authUpdateError } = await admin.auth.admin.updateUserById(userId, {
        email,
        user_metadata: { full_name: fullName },
      });
      if (authUpdateError) throw authUpdateError;

      const { error: profileUpdateError } = await admin
        .from('user_accounts')
        .update({
          full_name: fullName,
          email,
          role,
          organization_id: organizationId,
          contact: contact || null,
        })
        .eq('id', userId);
      if (profileUpdateError) throw profileUpdateError;

      return respond({ success: true, message: 'Staff account updated successfully.' });
    }

    if (action === 'status') {
      const status = body.status === 'Inactive' ? 'Inactive' : 'Active';
      const { error: authStatusError } = await admin.auth.admin.updateUserById(userId, {
        ban_duration: status === 'Inactive' ? '876000h' : 'none',
      });
      if (authStatusError) throw authStatusError;

      const { error: statusError } = await admin
        .from('user_accounts')
        .update({ status })
        .eq('id', userId);
      if (statusError) throw statusError;
      return respond({ success: true, message: `Staff account is now ${status.toLowerCase()}.` });
    }

    if (action === 'delete') {
      const { error: deleteError } = await admin.auth.admin.deleteUser(userId);
      if (deleteError) throw deleteError;
      return respond({ success: true, message: 'Staff account deleted successfully.' });
    }

    return respond({ error: 'Unsupported staff-management action.' }, 400);
  } catch (error) {
    console.error('manage-staff error:', error);
    return respond({
      error: error instanceof Error ? error.message : 'The staff operation could not be completed.',
    }, 500);
  }
});
