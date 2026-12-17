import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Edit2, UserX, UserCheck, Key, RefreshCw, Trash2, ShieldCheck } from 'lucide-react';
import { PageHeader, TableWrapper, Th, Td, Tr, StatusBadge, SearchBar, FilterSelect, OrgBadge } from '../components/ui';
import Pagination from '../components/Pagination';
import { getExternalOrganizationIds, getActiveOrganizationIds } from '../data';
import type { OrgId } from '../data';
import { supabase } from '../lib/supabase';
import { fetchAllCentralRows } from '../lib/centralReplica';
import { logActivity } from '../lib/activityLogger';

type Organization = { id: string; org_code: string; organization_name: string; status: string; in_charge_source?: string | null; created_at?: string | null };
type StaffRecord = {
  id: string;
  full_name: string;
  email: string | null;
  role: string;
  organization_id: string | null;
  contact: string | null;
  status: string;
  created_at: string;
  source: 'central' | 'dried-snacks' | 'dried-fish' | 'beverages';
};
type DriedFishStaffResponse = {
  success?: boolean;
  error?: string;
  data?: {
    staff?: Array<{
      id: string;
      name: string | null;
      email: string | null;
      phone: string | null;
      role: string | null;
      job_title: string | null;
      status: string | null;
      created_at: string | null;
      last_login_at: string | null;
    }>;
  };
};
type BeveragesStaffResponse = {
  success?: boolean;
  error?: string;
  data?: {
    staff?: Array<{
      id: string;
      name: string | null;
      email: string | null;
      phone: string | null;
      role: string | null;
      job_title: string | null;
      employee_code: string | null;
      hired_at: string | null;
      status: string | null;
      created_at: string | null;
      last_login_at: string | null;
    }>;
  };
};
type StaffForm = { full_name: string; email: string; organization_id: string; role: string; contact: string };
const STAFF_ROLES = ['Organization Manager', 'Inventory Staff', 'Sales Staff', 'Production Staff'];
const emptyForm: StaffForm = { full_name: '', email: '', organization_id: '', role: 'Sales Staff', contact: '' };

function formatDriedFishStaffRole(role: string | null, jobTitle: string | null) {
  const normalizedRole = (role ?? '').trim().toLowerCase();
  if (['admin', 'organization_admin', 'owner'].includes(normalizedRole)) return 'Organization Admin';
  if (['staff', 'employee'].includes(normalizedRole)) return jobTitle?.trim() || 'Staff';
  return jobTitle?.trim()
    || normalizedRole.split(/[_-]+/).filter(Boolean).map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' ')
    || 'Staff';
}

function formatBeveragesStaffRole(role: string | null, jobTitle: string | null) {
  const normalizedRole = (role ?? '').trim().toLowerCase();
  if (['admin', 'organization_admin', 'owner'].includes(normalizedRole)) return 'Organization Admin';
  if (normalizedRole === 'manager') return jobTitle?.trim() || 'Organization Manager';
  return jobTitle?.trim()
    || normalizedRole.split(/[_-]+/).filter(Boolean).map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' ')
    || 'Staff';
}

export default function StaffManagement() {
  const [staff, setStaff] = useState<StaffRecord[]>([]);
  const [admins, setAdmins] = useState<StaffRecord[]>([]);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [search, setSearch] = useState('');
  const [orgFilter, setOrgFilter] = useState('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [dataWarning, setDataWarning] = useState('');
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState<StaffRecord | null>(null);
  const [form, setForm] = useState<StaffForm>(emptyForm);

  const loadStaff = useCallback(async () => {
    setLoading(true);
    setError('');
    setDataWarning('');

    const [usersResult, organizationsResult] = await Promise.all([
      supabase.from('user_accounts').select('id, full_name, email, role, organization_id, contact, status, created_at').order('created_at', { ascending: false }),
      supabase.from('organizations').select('id, org_code, organization_name, status, in_charge_source, created_at').order('organization_name'),
    ]);
    const failure = usersResult.error || organizationsResult.error;
    if (failure) {
      setError(failure.message);
      setLoading(false);
      return;
    }

    let replicaStaff: any[] = [];
    try {
      replicaStaff = await fetchAllCentralRows<any>((from, to) => supabase.from('central_staff')
        .select('organization_id, source_id, full_name, email, role, contact, status, source_created_at, synced_at')
        .eq('is_current', true)
        .order('full_name')
        .range(from, to));
    } catch (replicaError) {
      setError(replicaError instanceof Error ? replicaError.message : 'Unable to load centralized staff records.');
      setLoading(false);
      return;
    }

    const centralUsers = (usersResult.data ?? []) as Omit<StaffRecord, 'source'>[];
    const loadedOrganizations = organizationsResult.data ?? [];
    const activeOrganizationIds = getActiveOrganizationIds(loadedOrganizations);
    const externalOrganizationIds = getExternalOrganizationIds(loadedOrganizations);

    setAdmins(centralUsers
      .filter(user => user.role === 'super_admin')
      .map(user => ({ ...user, source: 'central' as const })));
    setOrganizations(loadedOrganizations.filter(org => activeOrganizationIds.has(org.id)));

    const centralStaff = centralUsers
      .filter(user => user.role !== 'super_admin'
        && activeOrganizationIds.has(user.organization_id ?? '')
        && !externalOrganizationIds.has(user.organization_id ?? ''))
      .map(user => ({ ...user, source: 'central' as const }));

    const externalStaff: StaffRecord[] = replicaStaff.flatMap(user => {
      const organization = loadedOrganizations.find(org => org.id === user.organization_id);
      if (!organization || !activeOrganizationIds.has(user.organization_id)
        || !externalOrganizationIds.has(user.organization_id)) return [];
      const source = organization.org_code === 'DSN' ? 'dried-snacks'
        : organization.org_code === 'DRF' ? 'dried-fish'
        : organization.org_code === 'BEV' ? 'beverages'
        : null;
      if (!source) return [];
      return [{
        id: `${organization.org_code}-${user.source_id}`,
        full_name: user.full_name ?? 'Unnamed staff member',
        email: user.email ?? null,
        role: user.role ?? 'Staff',
        organization_id: user.organization_id,
        contact: user.contact ?? null,
        status: String(user.status ?? '').trim().toLowerCase() === 'inactive' ? 'Inactive' : 'Active',
        created_at: user.source_created_at ?? user.synced_at,
        source,
      }];
    });

    setDataWarning('');
    setStaff([...centralStaff, ...externalStaff]);
    setLoading(false);
  }, []);

  useEffect(() => { void loadStaff(); }, [loadStaff]);

  const orgOptions = useMemo(() => [
    { value: 'all', label: 'All Organizations' },
    ...organizations.map(org => ({ value: org.id, label: org.organization_name })),
  ], [organizations]);

  const filtered = staff.filter(user => {
    const query = search.toLowerCase();
    const matchesSearch = user.full_name.toLowerCase().includes(query)
      || (user.email ?? '').toLowerCase().includes(query)
      || user.role.toLowerCase().includes(query);
    return matchesSearch && (orgFilter === 'all' || user.organization_id === orgFilter);
  });

  const PAGE_SIZE = 20;
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const activePage = Math.min(currentPage, totalPages);
  const paginatedStaff = filtered.slice(
    (activePage - 1) * PAGE_SIZE,
    activePage * PAGE_SIZE,
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [search, orgFilter]);

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  const activeCount = staff.filter(user => user.status !== 'Inactive').length;
  const organizationAdminCount = staff.filter(user => user.role === 'Organization Admin').length;

  const invokeStaffFunction = async (body: Record<string, unknown>) => {
    const { data, error: functionError } = await supabase.functions.invoke('manage-staff', { body });
    if (functionError) throw new Error(functionError.message);
    if (data?.error) throw new Error(String(data.error));
    return data;
  };

  const openEdit = (user: StaffRecord) => {
    setSelected(user);
    setForm({
      full_name: user.full_name,
      email: user.email ?? '',
      organization_id: user.organization_id ?? '',
      role: user.role,
      contact: user.contact ?? '',
    });
    setError('');
  };

  const saveStaff = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected) {
      setError('Select a staff account to edit.');
      return;
    }
    if (!form.full_name.trim() || !form.email.trim() || !form.organization_id || !STAFF_ROLES.includes(form.role)) {
      setError('Enter the staff name, email, organization, and a valid staff role.');
      return;
    }
    if (!organizations.some(org => org.id === form.organization_id && org.status === 'Active')) {
      setError('Choose an active organization.');
      return;
    }

    setSaving(true);
    setError('');
    try {
      const result = await invokeStaffFunction({
        action: 'update',
        user_id: selected.id,
        full_name: form.full_name.trim(),
        email: form.email.trim().toLowerCase(),
        organization_id: form.organization_id,
        role: form.role,
        contact: form.contact.trim(),
      });
      setNotice(result?.message ?? 'Staff account updated.');
      setSelected(null);
      setForm(emptyForm);
      await loadStaff();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to update the staff account.');
    } finally {
      setSaving(false);
    }
  };

  const toggleStatus = async (user: StaffRecord) => {
    const status = user.status === 'Inactive' ? 'Active' : 'Inactive';
    if (!window.confirm(`${status === 'Inactive' ? 'Deactivate' : 'Activate'} ${user.full_name}?`)) return;
    setError('');
    try {
      const result = await invokeStaffFunction({ action: 'status', user_id: user.id, status });
      setNotice(result?.message ?? `Staff account set to ${status}.`);
      await loadStaff();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'Unable to change staff status.');
    }
  };

  const resetPassword = async (user: StaffRecord) => {
    if (!user.email) {
      setError('This staff account has no email address saved.');
      return;
    }
    const { error: resetError } = await supabase.auth.resetPasswordForEmail(user.email, {
      redirectTo: window.location.origin,
    });
    if (resetError) setError(resetError.message);
    else {
      setNotice(`Password reset email sent to ${user.email}.`);
      void logActivity(`Requested password reset for staff account: ${user.full_name}`, user.organization_id);
    }
  };

  const deleteStaff = async (user: StaffRecord) => {
    if (!window.confirm(`Permanently delete the staff account for ${user.full_name}? This also removes its Supabase Auth user and cannot be undone.`)) return;
    setError('');
    try {
      const result = await invokeStaffFunction({ action: 'delete', user_id: user.id });
      setNotice(result?.message ?? 'Staff account deleted.');
      await loadStaff();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'Unable to delete this staff account.');
    }
  };

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader title="User & Staff Management" sub="Review and manage organization staff accounts" action={
        <button onClick={() => void loadStaff()} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-600"><RefreshCw size={14} /> Refresh</button>
      } />

      {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {notice && <div className="rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-700">{notice}</div>}
      {dataWarning && <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">{dataWarning}</div>}

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {[
          { label: 'Total Personnel', value: staff.length, color: '#3B82F6' },
          { label: 'Active Personnel', value: activeCount, color: '#22C55E' },
          { label: 'Organization Admins', value: organizationAdminCount, color: '#0D9488' },
          { label: 'Super Admins', value: admins.length, color: '#8B5CF6' },
        ].map(stat => <div key={stat.label} className="rounded-xl bg-white p-4" style={{ border: `1px solid ${stat.color}20` }}>
          <div style={{ fontFamily: 'Outfit', fontSize: 26, fontWeight: 800, color: stat.color }}>{stat.value}</div><div className="text-xs text-slate-500">{stat.label}</div>
        </div>)}
      </div>

      <div className="rounded-xl border border-blue-100 bg-blue-50/60 p-5">
        <div className="mb-3 flex items-center gap-2 font-bold text-blue-800"><ShieldCheck size={17} /> Super Administrator Accounts</div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {admins.map(admin => <div key={admin.id} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-600 font-bold text-white">{admin.full_name.charAt(0)}</div>
            <div className="min-w-0"><div className="truncate text-sm font-bold text-slate-800">{admin.full_name}</div><div className="truncate text-xs text-slate-500">{admin.email ?? 'Email not saved'}</div></div>
            <span className="ml-auto text-xs font-semibold text-green-600">{admin.status}</span>
          </div>)}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <SearchBar value={search} onChange={setSearch} placeholder="Search staff..." />
        <FilterSelect value={orgFilter} onChange={setOrgFilter} options={orgOptions} />
        <span className="ml-auto text-xs text-slate-500">{filtered.length} of {staff.length} staff</span>
      </div>

      <TableWrapper><table>
        <thead><tr><Th>Staff ID</Th><Th>Name</Th><Th>Organization</Th><Th>Role</Th><Th>Email</Th><Th>Created</Th><Th>Status</Th><Th>Actions</Th></tr></thead>
        <tbody>
          {loading ? <tr><td colSpan={8} className="p-6 text-center text-slate-500">Loading staff accounts...</td></tr>
          : filtered.length === 0 ? <tr><td colSpan={8} className="p-6 text-center text-slate-500">No staff accounts found.</td></tr>
          : paginatedStaff.map(user => {
            const org = organizations.find(item => item.id === user.organization_id);
            return <Tr key={user.id}>
              <Td mono><span className="text-blue-600">{user.id.slice(0, 8)}</span></Td>
              <Td><div className="font-semibold text-slate-800">{user.full_name}</div>{user.source !== 'central' && <span className="text-[11px] font-medium text-slate-500">External · Read only</span>}</Td>
              <Td>{org ? <OrgBadge org={org.org_code as OrgId} /> : '—'}</Td>
              <Td>{user.role}</Td><Td>{user.email ?? '—'}</Td>
              <Td mono>{user.created_at ? new Date(user.created_at).toLocaleDateString() : '—'}</Td>
              <Td><StatusBadge status={user.status} /></Td>
              <Td>{user.source === 'central' ? <div className="flex gap-1.5">
                <button onClick={() => openEdit(user)} title="Edit staff" className="rounded-lg p-1.5 text-blue-600"><Edit2 size={14} /></button>
                <button onClick={() => void resetPassword(user)} title="Send password reset email" className="rounded-lg p-1.5 text-violet-600"><Key size={14} /></button>
                <button onClick={() => void toggleStatus(user)} title={user.status === 'Inactive' ? 'Activate' : 'Deactivate'} className="rounded-lg p-1.5" style={{ color: user.status === 'Inactive' ? '#16A34A' : '#D97706' }}>{user.status === 'Inactive' ? <UserCheck size={14} /> : <UserX size={14} />}</button>
                <button onClick={() => void deleteStaff(user)} title="Delete staff account" className="rounded-lg p-1.5 text-red-600"><Trash2 size={14} /></button>
              </div> : <span className="text-xs text-slate-400">Read only</span>}</Td>
            </Tr>;
          })}
        </tbody>
      </table></TableWrapper>
      <Pagination
        currentPage={activePage}
        totalItems={filtered.length}
        pageSize={PAGE_SIZE}
        onPageChange={setCurrentPage}
      />

      {selected && <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(15,23,42,0.65)' }}>
        <form onSubmit={saveStaff} className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-6">
          <h3 className="text-lg font-bold text-slate-900">Edit Staff Account</h3>
          <label className="block text-xs font-semibold text-slate-600">FULL NAME
            <input required value={form.full_name} onChange={event => setForm({ ...form, full_name: event.target.value })} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
          </label>
          <label className="block text-xs font-semibold text-slate-600">EMAIL ADDRESS
            <input required type="email" value={form.email} onChange={event => setForm({ ...form, email: event.target.value })} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
          </label>
          <label className="block text-xs font-semibold text-slate-600">ORGANIZATION
            <select required value={form.organization_id} onChange={event => setForm({ ...form, organization_id: event.target.value })} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm"><option value="">Select organization</option>{organizations.filter(org => org.status === 'Active').map(org => <option value={org.id} key={org.id}>{org.organization_name}</option>)}</select>
          </label>
          <label className="block text-xs font-semibold text-slate-600">ROLE
            <select required value={form.role} onChange={event => setForm({ ...form, role: event.target.value })} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm">{STAFF_ROLES.map(role => <option key={role}>{role}</option>)}</select>
          </label>
          <label className="block text-xs font-semibold text-slate-600">CONTACT NUMBER
            <input value={form.contact} onChange={event => setForm({ ...form, contact: event.target.value })} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
          </label>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex justify-end gap-3"><button type="button" disabled={saving} onClick={() => { setSelected(null); setForm(emptyForm); }} className="rounded-xl border border-slate-300 px-4 py-2 text-sm">Cancel</button><button type="submit" disabled={saving} className="rounded-xl bg-blue-600 px-5 py-2 text-sm font-bold text-white disabled:opacity-50">{saving ? 'Saving...' : 'Save Changes'}</button></div>
        </form>
      </div>}
    </div>
  );
}
