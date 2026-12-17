import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Eye, Edit2, RefreshCw, Power, Crown } from 'lucide-react';
import { getExternalOrganizationIds, getActiveOrganizationIds } from '../data';
import type { OrgId } from '../data';
import { PageHeader, TableWrapper, Th, Td, Tr, StatusBadge, SearchBar, FilterSelect, OrgBadge, fmt } from '../components/ui';
import Pagination from '../components/Pagination';
import { supabase } from '../lib/supabase';
import { fetchAllCentralRows } from '../lib/centralReplica';

type Organization = { id: string; org_code: string; organization_name: string; status: string; in_charge_source?: string | null; created_at?: string | null };
type DriedSnacksCustomerResponse = {
  success?: boolean;
  error?: string;
  data?: {
    orders?: Array<{
      id: number | string;
      customer_id?: number | string | null;
      customer_name?: string | null;
      total?: number | string | null;
      status?: string | null;
    }>;
    customerDetails?: {
      orderContacts?: Array<{
        customer_id: number | string;
        contact_number?: string | null;
        created_at?: string | null;
      }>;
      customers?: Array<{
        id: number | string;
        email?: string | null;
        status?: string | null;
      }>;
    };
  };
};
type DriedFishCustomerResponse = {
  success?: boolean;
  error?: string;
  data?: {
    orders?: Array<{ id: string | number; customer_id?: string | null; customer_name?: string | null; total?: number | string | null; status?: string | null }>;
    customerDetails?: {
      orderContacts?: Array<{ customer_id: string; contact_number?: string | null; created_at?: string | null }>;
      customers?: Array<{ id: string; email?: string | null; name?: string | null; status?: string | null }>;
    };
  };
};
type BeveragesCustomerResponse = {
  success?: boolean;
  error?: string;
  data?: {
    orders?: Array<{ id: string | number; customer_id?: string | null; customer_name?: string | null; total?: number | string | null; status?: string | null }>;
    customerDetails?: {
      orderContacts?: Array<{ customer_id: string; contact_number?: string | null; created_at?: string | null }>;
      customers?: Array<{ id: string; email?: string | null; name?: string | null; phone?: string | null; status?: string | null }>;
    };
  };
};
type CustomerRecord = {
  id: string;
  organization_id: string;
  org_code: string;
  organization_name: string;
  name: string;
  email: string;
  contact: string;
  totalOrders: number;
  totalSpending: number;
  status: string;
  source: 'central' | 'dried-snacks' | 'dried-fish' | 'beverages';
};
type CustomerForm = { organization_id: string; name: string; email: string; contact: string; status: string };
type OrganizationOrderMetrics = { recorded: number; completed: number };
const emptyForm: CustomerForm = { organization_id: '', name: '', email: '', contact: '', status: 'Active' };

function isCompletedExternalOrder(status: string | null | undefined) {
  const value = (status ?? '').trim().toLowerCase().replace(/[_-]+/g, ' ');
  return ['completed', 'complete', 'delivered', 'fulfilled', 'paid'].includes(value);
}

function normalizeCustomerStatus(status: string | null | undefined) {
  return (status ?? '').trim().toLowerCase() === 'inactive' ? 'Inactive' : 'Active';
}

export default function CustomerManagement() {
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [orderMetricsByOrganization, setOrderMetricsByOrganization] = useState<Record<string, OrganizationOrderMetrics>>({});
  const [search, setSearch] = useState('');
  const [orgFilter, setOrgFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [dataWarning, setDataWarning] = useState('');
  const [notice, setNotice] = useState('');
  const [modalMode, setModalMode] = useState<'add' | 'edit' | 'view' | null>(null);
  const [selected, setSelected] = useState<CustomerRecord | null>(null);
  const [form, setForm] = useState<CustomerForm>(emptyForm);

  // Keep the page behind the customer view/edit dialog from scrolling.
  // The dialog content itself remains independently scrollable.
  useEffect(() => {
    if (!modalMode) return;
    const previousBodyOverflow = document.body.style.overflow;
    const previousDocumentOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overflow = previousDocumentOverflow;
    };
  }, [modalMode]);

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    setError('');
    const [customersResult, ordersResult, organizationsResult] = await Promise.all([
      supabase.from('customers').select('id, organization_id, customer_name, email, contact, status, created_at').order('created_at', { ascending: false }),
      supabase.from('orders').select('customer_id, organization_id, total_amount, status'),
      supabase.from('organizations').select('id, org_code, organization_name, status, in_charge_source, created_at').order('organization_name'),
    ]);
    const failure = customersResult.error || ordersResult.error || organizationsResult.error;
    if (failure) {
      setError(failure.message);
      setLoading(false);
      return;
    }

    let replicaCustomers: any[] = [];
    let replicaOrders: any[] = [];
    try {
      [replicaCustomers, replicaOrders] = await Promise.all([
        fetchAllCentralRows<any>((from, to) => supabase.from('central_customers')
          .select('organization_id, source_id, customer_name, email, status, source_created_at, source_record')
          .eq('is_current', true)
          .order('source_created_at', { ascending: false })
          .range(from, to)),
        fetchAllCentralRows<any>((from, to) => supabase.from('central_orders')
          .select('organization_id, customer_source_id, customer_name, contact_number, status, total_amount, source_created_at')
          .eq('is_current', true)
          .order('source_created_at', { ascending: false })
          .range(from, to)),
      ]);
    } catch (replicaError) {
      setError(replicaError instanceof Error ? replicaError.message : 'Unable to load centralized customer records.');
      setLoading(false);
      return;
    }

    const organizationRows = organizationsResult.data ?? [];
    const activeOrganizationIds = getActiveOrganizationIds(organizationRows);
    const externalOrganizationIds = getExternalOrganizationIds(organizationRows);
    const orgById = new Map(organizationRows.map(org => [org.id, org]));
    const centralCustomers = (customersResult.data ?? []).filter(
      customer => !externalOrganizationIds.has(customer.organization_id ?? '')
    );
    const centralOrders = (ordersResult.data ?? []).filter(
      order => !externalOrganizationIds.has(order.organization_id ?? '')
    );
    const externalCustomers = replicaCustomers.filter(customer =>
      activeOrganizationIds.has(customer.organization_id)
      && externalOrganizationIds.has(customer.organization_id)
    );
    const externalOrders = replicaOrders.filter(order =>
      activeOrganizationIds.has(order.organization_id)
      && externalOrganizationIds.has(order.organization_id)
    );

    const orderMetricsByOrg = new Map<string, OrganizationOrderMetrics>();
    const addOrganizationOrder = (organizationId: string | null | undefined, status: string | null | undefined) => {
      if (!organizationId) return;
      const metrics = orderMetricsByOrg.get(organizationId) ?? { recorded: 0, completed: 0 };
      metrics.recorded += 1;
      if (isCompletedExternalOrder(status)) metrics.completed += 1;
      orderMetricsByOrg.set(organizationId, metrics);
    };
    centralOrders.forEach(order => addOrganizationOrder(order.organization_id, order.status));
    externalOrders.forEach(order => addOrganizationOrder(order.organization_id, order.status));
    setOrderMetricsByOrganization(Object.fromEntries(
      [...orderMetricsByOrg].filter(([organizationId]) => activeOrganizationIds.has(organizationId))
    ));

    const totalsByCustomer = new Map<string, { count: number; spending: number }>();
    centralOrders.forEach(order => {
      if (!order.customer_id) return;
      const totals = totalsByCustomer.get(order.customer_id) ?? { count: 0, spending: 0 };
      totals.count += 1;
      if ((order.status ?? '').trim().toLowerCase() === 'completed') {
        totals.spending += Number(order.total_amount ?? 0);
      }
      totalsByCustomer.set(order.customer_id, totals);
    });

    const mapped: CustomerRecord[] = centralCustomers.flatMap(customer => {
      const organization = orgById.get(customer.organization_id);
      if (!organization || !activeOrganizationIds.has(customer.organization_id)) return [];
      const totals = totalsByCustomer.get(customer.id) ?? { count: 0, spending: 0 };
      return [{
        id: customer.id,
        organization_id: customer.organization_id,
        org_code: organization.org_code ?? '',
        organization_name: organization.organization_name,
        name: customer.customer_name ?? 'Unnamed customer',
        email: customer.email ?? '',
        contact: customer.contact ?? '',
        totalOrders: totals.count,
        totalSpending: totals.spending,
        status: customer.status ?? 'Active',
        source: 'central' as const,
      }];
    });

    const externalTotals = new Map<string, { count: number; spending: number; contact: string }>();
    externalOrders.forEach(order => {
      if (!order.customer_source_id) return;
      const key = `${order.organization_id}:${order.customer_source_id}`;
      const totals = externalTotals.get(key) ?? { count: 0, spending: 0, contact: '' };
      totals.count += 1;
      if (isCompletedExternalOrder(order.status)) {
        totals.spending += Number(order.total_amount ?? 0);
      }
      if (!totals.contact && order.contact_number?.trim()) totals.contact = order.contact_number.trim();
      externalTotals.set(key, totals);
    });

    const externalMapped: CustomerRecord[] = externalCustomers.flatMap(customer => {
      const organization = orgById.get(customer.organization_id);
      if (!organization) return [];
      const source = organization.org_code === 'DSN' ? 'dried-snacks'
        : organization.org_code === 'DRF' ? 'dried-fish'
        : organization.org_code === 'BEV' ? 'beverages'
        : null;
      if (!source) return [];
      const totals = externalTotals.get(`${customer.organization_id}:${customer.source_id}`)
        ?? { count: 0, spending: 0, contact: '' };
      return [{
        id: `${organization.org_code}-CUSTOMER-${customer.source_id}`,
        organization_id: customer.organization_id,
        org_code: organization.org_code,
        organization_name: organization.organization_name,
        name: customer.customer_name ?? 'Unnamed customer',
        email: customer.email ?? '',
        contact: totals.contact,
        totalOrders: totals.count,
        totalSpending: totals.spending,
        status: normalizeCustomerStatus(customer.status),
        source,
      }];
    });

    setDataWarning('');
    setCustomers([...mapped, ...externalMapped]
      .filter(customer => activeOrganizationIds.has(customer.organization_id)));
    setOrganizations(organizationRows.filter(org => activeOrganizationIds.has(org.id)));
    setLoading(false);
  }, []);

  useEffect(() => { void loadCustomers(); }, [loadCustomers]);

  const orgOptions = useMemo(() => [
    { value: 'all', label: 'All Organizations' },
    ...organizations.map(org => ({ value: org.id, label: org.organization_name })),
  ], [organizations]);

  const filtered = customers.filter(customer => {
    const query = search.toLowerCase();
    return (customer.name.toLowerCase().includes(query)
      || customer.email.toLowerCase().includes(query)
      || customer.contact.toLowerCase().includes(query)
      || customer.id.toLowerCase().includes(query))
      && (orgFilter === 'all' || customer.organization_id === orgFilter)
      && (statusFilter === 'all' || customer.status === statusFilter);
  });

  const PAGE_SIZE = 20;
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const activePage = Math.min(currentPage, totalPages);
  const paginatedCustomers = filtered.slice(
    (activePage - 1) * PAGE_SIZE,
    activePage * PAGE_SIZE,
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [search, orgFilter, statusFilter]);

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  const organizationCustomers = orgFilter === 'all'
    ? customers
    : customers.filter(customer => customer.organization_id === orgFilter);
  const activeCount = organizationCustomers.filter(customer => customer.status === 'Active').length;
  const totalSpend = organizationCustomers.reduce((sum, customer) => sum + customer.totalSpending, 0);
  const selectedOrderMetrics = orgFilter === 'all'
    ? Object.values(orderMetricsByOrganization).reduce(
        (totals, metrics) => ({
          recorded: totals.recorded + metrics.recorded,
          completed: totals.completed + metrics.completed,
        }),
        { recorded: 0, completed: 0 }
      )
    : orderMetricsByOrganization[orgFilter] ?? { recorded: 0, completed: 0 };
  const totalOrders = selectedOrderMetrics.recorded;
  const completedOrders = selectedOrderMetrics.completed;
  const topCustomers = [...organizationCustomers].sort((a, b) => b.totalSpending - a.totalSpending).slice(0, 3);

  const openEdit = (customer: CustomerRecord) => {
    if (customer.source !== 'central') return;
    setSelected(customer);
    setForm({
      organization_id: customer.organization_id,
      name: customer.name,
      email: customer.email,
      contact: customer.contact,
      status: customer.status,
    });
    setModalMode('edit');
    setError('');
  };
  const openView = (customer: CustomerRecord) => {
    setSelected(customer);
    setModalMode('view');
    setError('');
  };

  const saveCustomer = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (selected && selected.source !== 'central') {
      setError('Dried Snacks, Dried Fish, and Beverages customer records are read-only because they are managed in their own organization systems.');
      return;
    }
    if (!form.organization_id || !form.name.trim()) {
      setError('Choose an organization and enter the customer name.');
      return;
    }
    if (!organizations.some(org => org.id === form.organization_id && org.status === 'Active')) {
      setError('Choose an active organization.');
      return;
    }
    setSaving(true);
    setError('');
    const payload = {
      organization_id: form.organization_id,
      customer_name: form.name.trim(),
      email: form.email.trim() || null,
      contact: form.contact.trim() || null,
      status: form.status,
    };
    const result = selected && modalMode === 'edit'
      ? await supabase.from('customers').update(payload).eq('id', selected.id)
      : await supabase.from('customers').insert(payload);
    if (result.error) {
      setError(result.error.message);
    } else {
      setNotice(selected ? 'Customer details updated successfully.' : 'Customer added successfully.');
      setModalMode(null);
      setSelected(null);
      await loadCustomers();
    }
    setSaving(false);
  };

  const toggleStatus = async (customer: CustomerRecord) => {
    if (customer.source !== 'central') return;
    const status = customer.status === 'Active' ? 'Inactive' : 'Active';
    if (!window.confirm(`${status === 'Inactive' ? 'Deactivate' : 'Activate'} ${customer.name}?`)) return;
    const { error: updateError } = await supabase.from('customers').update({ status }).eq('id', customer.id);
    if (updateError) setError(updateError.message);
    else {
      setNotice(`${customer.name} is now ${status.toLowerCase()}.`);
      await loadCustomers();
    }
  };

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader title="Customer Management" sub="Manage customer records across Drymunch organizations" action={<div className="flex gap-2">
        <button onClick={() => void loadCustomers()} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-600"><RefreshCw size={14} /> Refresh</button>
      </div>} />

      {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {dataWarning && <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">{dataWarning}</div>}
      {notice && <div className="rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-700">{notice}</div>}

      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        {[
          { label: 'Total Customers', val: organizationCustomers.length, color: '#3B82F6' },
          { label: 'Active', val: activeCount, color: '#22C55E' },
          { label: 'Recorded Orders', val: totalOrders, color: '#8B5CF6' },
          { label: 'Completed Orders', val: completedOrders, color: '#0D9488' },
          { label: 'Completed Spending', val: fmt(totalSpend), color: '#2563EB' },
        ].map(stat => <div key={stat.label} className="rounded-xl bg-white p-4" style={{ border: `1px solid ${stat.color}20` }}>
          <div style={{ fontFamily: 'Outfit', fontSize: 24, fontWeight: 800, color: stat.color }}>{stat.val}</div><div className="text-xs text-slate-500">{stat.label}</div>
        </div>)}
      </div>

      <div>
        <div className="mb-3 flex items-center gap-2"><Crown size={17} className="text-blue-600" /><span className="font-bold text-slate-800">Top Customers</span></div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {topCustomers.map((customer, index) => <div key={customer.id} className="flex items-center gap-3 rounded-xl border border-blue-100 bg-white p-4">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-50 font-bold text-blue-700">{index + 1}</div>
            <div className="min-w-0"><div className="truncate text-sm font-semibold text-slate-800">{customer.name}</div><div className="text-xs text-slate-500">{customer.totalOrders} orders · {customer.organization_name}</div></div>
            <div className="ml-auto text-sm font-bold text-blue-600">{fmt(customer.totalSpending)}</div>
          </div>)}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <SearchBar value={search} onChange={setSearch} placeholder="Search customers..." />
        <FilterSelect value={orgFilter} onChange={setOrgFilter} options={orgOptions} />
        <FilterSelect value={statusFilter} onChange={setStatusFilter} options={[{ value: 'all', label: 'All' }, { value: 'Active', label: 'Active' }, { value: 'Inactive', label: 'Inactive' }]} />
        <span className="ml-auto text-xs text-slate-500">{filtered.length} of {customers.length} customers</span>
      </div>

      <TableWrapper><table>
        <thead><tr><Th>Customer ID</Th><Th>Customer Name</Th><Th>Organization</Th><Th>Contact</Th><Th>Email</Th><Th right>Orders</Th><Th right>Spending</Th><Th>Status</Th><Th>Actions</Th></tr></thead>
        <tbody>
          {loading ? <tr><td colSpan={9} className="p-6 text-center text-slate-500">Loading customers...</td></tr>
          : filtered.length === 0 ? <tr><td colSpan={9} className="p-6 text-center text-slate-500">No customers found.</td></tr>
          : paginatedCustomers.map(customer => <Tr key={customer.id}>
            <Td mono><span className="text-blue-600">{customer.id.slice(0, 8)}</span></Td>
            <Td><span className="font-semibold text-slate-800">{customer.name}</span></Td>
            <Td><OrgBadge org={customer.org_code as OrgId} /></Td>
            <Td mono>{customer.contact || '—'}</Td><Td>{customer.email || '—'}</Td>
            <Td right mono>{customer.totalOrders}</Td><Td right mono>{fmt(customer.totalSpending)}</Td><Td><StatusBadge status={customer.status} /></Td>
            <Td><div className="flex gap-1.5">
              <button onClick={() => openView(customer)} className="rounded-lg p-1.5 text-sky-600" title="View customer"><Eye size={14} /></button>
              {customer.source === 'central' && <>
                <button onClick={() => openEdit(customer)} className="rounded-lg p-1.5 text-blue-600" title="Edit customer"><Edit2 size={14} /></button>
                <button onClick={() => void toggleStatus(customer)} className="rounded-lg p-1.5" style={{ color: customer.status === 'Active' ? '#DC2626' : '#16A34A' }} title={customer.status === 'Active' ? 'Deactivate' : 'Activate'}><Power size={14} /></button>
              </>}
              {customer.source !== 'central' && <span className="self-center text-[10px] font-semibold text-slate-500">Read only</span>}
            </div></Td>
          </Tr>)}
        </tbody>
      </table></TableWrapper>
      <Pagination
        currentPage={activePage}
        totalItems={filtered.length}
        pageSize={PAGE_SIZE}
        onPageChange={setCurrentPage}
      />

      {modalMode && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto p-4" style={{ background: 'rgba(15,23,42,0.65)' }}>
        <form onSubmit={saveCustomer} className="w-full max-w-lg max-h-[90vh] space-y-4 overflow-y-auto rounded-2xl bg-white p-6">
          <h3 className="text-lg font-bold text-slate-900">{modalMode === 'add' ? 'Add Customer' : modalMode === 'edit' ? 'Edit Customer' : 'Customer Details'}</h3>
          {modalMode === 'view' && selected ? <div className="space-y-3 text-sm">
            <p><strong>Name:</strong> {selected.name}</p><p><strong>Organization:</strong> {selected.organization_name}</p><p><strong>Email:</strong> {selected.email || (selected.source !== 'central' ? 'Not provided by source' : 'Not provided')}</p><p><strong>Contact:</strong> {selected.contact || (selected.source !== 'central' ? 'Not provided by source' : 'Not provided')}</p><p><strong>Orders:</strong> {selected.totalOrders}</p><p><strong>Completed spending:</strong> {fmt(selected.totalSpending)}</p><p><strong>Status:</strong> {selected.status}</p><p><strong>Record source:</strong> {selected.source === 'dried-snacks' ? 'Dried Snacks · Read only' : selected.source === 'dried-fish' ? 'Dried Fish · Read only' : selected.source === 'beverages' ? 'Beverages · Read only' : 'Central database'}</p>
          </div> : <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="text-xs font-semibold text-slate-600">ORGANIZATION
              <select value={form.organization_id} required onChange={event => setForm({ ...form, organization_id: event.target.value })} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm">{organizations.filter(org => org.status === 'Active' && org.org_code !== 'DSN' && org.org_code !== 'DRF').map(org => <option key={org.id} value={org.id}>{org.organization_name}</option>)}</select>
            </label>
            <label className="text-xs font-semibold text-slate-600">CUSTOMER NAME
              <input required value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
            </label>
            <label className="text-xs font-semibold text-slate-600">EMAIL
              <input type="email" value={form.email} onChange={event => setForm({ ...form, email: event.target.value })} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
            </label>
            <label className="text-xs font-semibold text-slate-600">CONTACT NUMBER
              <input value={form.contact} onChange={event => setForm({ ...form, contact: event.target.value })} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
            </label>
            {modalMode === 'edit' && <label className="text-xs font-semibold text-slate-600">STATUS
              <select value={form.status} onChange={event => setForm({ ...form, status: event.target.value })} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm"><option>Active</option><option>Inactive</option></select>
            </label>}
          </div>}
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex justify-end gap-3"><button type="button" disabled={saving} onClick={() => { setModalMode(null); setSelected(null); }} className="rounded-xl border border-slate-300 px-4 py-2 text-sm">Close</button>
            {modalMode !== 'view' && <button type="submit" disabled={saving} className="rounded-xl bg-blue-600 px-5 py-2 text-sm font-bold text-white disabled:opacity-50">{saving ? 'Saving...' : 'Save Customer'}</button>}
          </div>
        </form>
        </div>,
        document.body,
      )}
    </div>
  );
}
