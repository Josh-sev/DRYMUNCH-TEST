import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { PageHeader, TableWrapper, Th, Td, Tr, StatusBadge, SearchBar, FilterSelect, OrgBadge, fmt } from '../components/ui';
import Pagination from '../components/Pagination';
import { getExternalOrganizationIds, getAssignedExternalSourceForOrganization, getActiveOrganizationIds } from '../data';
import type { OrgId } from '../data';
import { supabase } from '../lib/supabase';
import { fetchAllCentralRows } from '../lib/centralReplica';
import { logActivity } from '../lib/activityLogger';

type Organization = { id: string; org_code: string; organization_name: string; status: string; in_charge_source?: string | null; created_at?: string | null };
type Order = {
  id: string;
  organization_id: string;
  customer_id: string | null;
  product_id: string | null;
  transaction_number: string | null;
  quantity: number | null;
  total_amount: number | null;
  payment_method: string | null;
  order_date: string;
  status: string | null;
  customer_name: string;
  product_name: string;
  organization_name: string;
  org_code: string;
  source: 'central' | 'dried-snacks' | 'dried-fish' | 'beverages';
};

const STATUSES = ['Pending', 'Processing', 'Completed', 'Cancelled'];
function normalizeStatus(value: string | null) {
  const normalized = (value ?? 'Pending').trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (['completed', 'complete', 'delivered', 'fulfilled', 'paid'].includes(normalized)) return 'Completed';
  if (['processing', 'in progress', 'shipped', 'out for delivery'].includes(normalized)) return 'Processing';
  if (['cancelled', 'canceled', 'failed', 'rejected'].includes(normalized)) return 'Cancelled';
  return 'Pending';
}

function formatPaymentMethod(value: string | null | undefined) {
  return value
    ? value.replace(/[_-]+/g, ' ').replace(/\b\w/g, character => character.toUpperCase())
    : 'Not specified';
}
function csvCell(value: string | number) {
  return `"${String(value).replace(/"/g, '""')}"`;
}
function exportCsv(rows: (string | number)[][]) {
  const csv = rows.map(row => row.map(csvCell).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'drymunch-transactions.csv';
  link.click();
  URL.revokeObjectURL(url);
}

export default function TransactionManagement() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [search, setSearch] = useState('');
  const [orgFilter, setOrgFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const [
        orderResult,
        orgResult,
        customerResult,
        productResult,
        replicaOrders,
        replicaItems,
      ] = await Promise.all([
        supabase
          .from('orders')
          .select('id, organization_id, customer_id, product_id, transaction_number, quantity, total_amount, payment_method, order_date, status')
          .order('order_date', { ascending: false }),
        supabase
          .from('organizations')
          .select('id, org_code, organization_name, status, in_charge_source, created_at'),
        supabase.from('customers').select('id, organization_id, customer_name, status'),
        supabase.from('products').select('id, organization_id, product_name, price, status'),
        fetchAllCentralRows<{
          organization_id: string;
          source_id: string;
          transaction_number: string | null;
          customer_source_id: string | null;
          customer_name: string | null;
          payment_method: string | null;
          status: string | null;
          total_amount: number | null;
          source_created_at: string | null;
          source_updated_at: string | null;
        }>((from, to) =>
          supabase.from('central_orders')
            .select('organization_id, source_id, transaction_number, customer_source_id, customer_name, payment_method, status, total_amount, source_created_at, source_updated_at')
            .eq('is_current', true)
            .order('organization_id')
            .range(from, to)
        ),
        fetchAllCentralRows<{
          organization_id: string;
          order_source_id: string;
          product_name: string | null;
          quantity: number | null;
          source_record: Record<string, unknown> | null;
        }>((from, to) =>
          supabase.from('central_order_items')
            .select('organization_id, order_source_id, product_name, quantity, source_record')
            .eq('is_current', true)
            .order('organization_id')
            .range(from, to)
        ),
      ]);

      const failure = orderResult.error || orgResult.error || customerResult.error || productResult.error;
      if (failure) throw failure;

      const orgs = orgResult.data ?? [];
      const activeOrganizationIds = getActiveOrganizationIds(orgs);
      const customerRows = customerResult.data ?? [];
      const productRows = productResult.data ?? [];
      const orgById = new Map(orgs.map(org => [org.id, org]));
      const customerById = new Map(customerRows.map(customer => [customer.id, customer]));
      const productById = new Map(productRows.map(product => [product.id, product]));
      const externalOrganizationIds = getExternalOrganizationIds(orgs);

      const centralOrders: Order[] = (orderResult.data ?? [])
        .filter(order =>
          activeOrganizationIds.has(order.organization_id) &&
          !externalOrganizationIds.has(order.organization_id)
        )
        .map(order => {
          const org = orgById.get(order.organization_id);
          const customer = order.customer_id ? customerById.get(order.customer_id) : null;
          const product = order.product_id ? productById.get(order.product_id) : null;
          return {
            ...order,
            quantity: Number(order.quantity ?? 0),
            total_amount: Number(order.total_amount ?? 0),
            payment_method: order.payment_method ?? 'Not specified',
            customer_name: customer?.customer_name ?? 'Deleted customer',
            product_name: product?.product_name ?? 'Deleted product',
            organization_name: org?.organization_name ?? 'Unknown organization',
            org_code: org?.org_code ?? '',
            source: 'central' as const,
          };
        });

      const itemsByOrderId = new Map<string, typeof replicaItems>();
      replicaItems.forEach(item => {
        if (!activeOrganizationIds.has(item.organization_id) ||
            !externalOrganizationIds.has(item.organization_id)) return;
        const key = `${item.organization_id}:${item.order_source_id}`;
        const rows = itemsByOrderId.get(key) ?? [];
        rows.push(item);
        itemsByOrderId.set(key, rows);
      });

      const externalOrders: Order[] = replicaOrders.flatMap(order => {
        if (!activeOrganizationIds.has(order.organization_id) ||
            !externalOrganizationIds.has(order.organization_id)) return [];

        const organization = orgById.get(order.organization_id);
        if (!organization) return [];
        const source = getAssignedExternalSourceForOrganization(organization, orgs);
        if (!source) return [];

        const orderItems = itemsByOrderId.get(`${order.organization_id}:${order.source_id}`) ?? [];
        const itemNames = [...new Set(orderItems.map(item => {
          const productName = item.product_name?.trim() || '';
          const sourceRecord = item.source_record && typeof item.source_record === 'object'
            ? item.source_record
            : {};
          const variantLabel = typeof sourceRecord.variant_label === 'string'
            ? sourceRecord.variant_label.trim()
            : '';
          return productName && variantLabel ? `${productName} (${variantLabel})` : productName;
        }).filter(Boolean))];
        const quantity = orderItems.reduce(
          (total, item) => total + Math.max(0, Number(item.quantity ?? 0)),
          0
        );
        const orderId = String(order.source_id);
        const date = order.source_created_at ?? order.source_updated_at ?? new Date(0).toISOString();

        return [{
          id: `${organization.org_code}-${orderId}`,
          organization_id: organization.id,
          customer_id: order.customer_source_id ?? null,
          product_id: null,
          transaction_number: order.transaction_number?.trim() || `${organization.org_code}-${orderId}`,
          quantity: quantity || orderItems.length,
          total_amount: Number(order.total_amount ?? 0),
          payment_method: formatPaymentMethod(order.payment_method),
          order_date: date,
          status: order.status ?? 'Pending',
          customer_name: order.customer_name?.trim() || 'Guest customer',
          product_name: itemNames.length > 0
            ? itemNames.slice(0, 3).join(', ') + (itemNames.length > 3 ? ` +${itemNames.length - 3} more` : '')
            : orderItems.length > 0
              ? `${orderItems.length} order item${orderItems.length === 1 ? '' : 's'}`
              : 'Order items',
          organization_name: organization.organization_name,
          org_code: organization.org_code,
          source,
        }];
      });

      const combinedOrders = [...centralOrders, ...externalOrders]
        .sort((a, b) => new Date(b.order_date).getTime() - new Date(a.order_date).getTime());

      setOrders(combinedOrders.filter(order => activeOrganizationIds.has(order.organization_id)));
      setOrganizations(orgs.filter(org => activeOrganizationIds.has(org.id)));
    } catch (loadError) {
      console.error('Transaction loading error:', loadError);
      setError(loadError instanceof Error ? loadError.message : 'Unable to load transactions from Central Supabase.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadData(); }, [loadData]);

  const orgOptions = useMemo(() => [
    { value: 'all', label: 'All Organizations' },
    ...organizations.map(org => ({ value: org.id, label: org.organization_name })),
  ], [organizations]);
  // Keep each filter independent from search matching.
  const visibleOrders = orders.filter(order => {
    const query = search.toLowerCase();
    const matchesSearch = (order.transaction_number ?? order.id).toLowerCase().includes(query)
      || order.customer_name.toLowerCase().includes(query)
      || order.product_name.toLowerCase().includes(query);
    return matchesSearch
      && (orgFilter === 'all' || order.organization_id === orgFilter)
      && (statusFilter === 'all' || normalizeStatus(order.status) === statusFilter);
  });

  const PAGE_SIZE = 20;
  const totalPages = Math.max(1, Math.ceil(visibleOrders.length / PAGE_SIZE));
  const activePage = Math.min(currentPage, totalPages);
  const paginatedOrders = visibleOrders.slice(
    (activePage - 1) * PAGE_SIZE,
    activePage * PAGE_SIZE,
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [search, orgFilter, statusFilter]);

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  // Summary cards follow the selected organization, not the search or status filter.
  // This keeps the cards as a full overview of the chosen organization's transactions.
  const organizationOrders = orders.filter(order =>
    orgFilter === 'all' || order.organization_id === orgFilter
  );
  const completed = organizationOrders.filter(order => normalizeStatus(order.status) === 'Completed');
  const processing = organizationOrders.filter(order => normalizeStatus(order.status) === 'Processing').length;
  const totalRevenue = completed.reduce((sum, order) => sum + Number(order.total_amount ?? 0), 0);

  const updateStatus = async (order: Order, nextStatus: string) => {
    if (order.source !== 'central') return;
    const currentStatus = normalizeStatus(order.status);
    if (currentStatus === 'Cancelled' || currentStatus === 'Completed' || currentStatus === nextStatus) return;
    if (nextStatus === 'Cancelled' && !window.confirm(`Cancel ${order.transaction_number ?? 'this transaction'}? The reserved stock will be returned to inventory.`)) return;

    const { error: updateError } = await supabase.from('orders').update({ status: nextStatus }).eq('id', order.id);
    if (updateError) {
      setError(updateError.message);
    } else {
      setNotice(`Transaction ${order.transaction_number ?? order.id} updated to ${nextStatus}.`);
      await loadData();
    }
  };

  const handleExport = () => {
    exportCsv([
      ['Transaction ID', 'Organization', 'Customer', 'Product', 'Quantity', 'Total Amount', 'Payment Method', 'Date', 'Status'],
      ...visibleOrders.map(order => [
        order.transaction_number ?? order.id, order.organization_name, order.customer_name,
        order.product_name, order.quantity ?? 0, order.total_amount ?? 0,
        order.payment_method ?? '', new Date(order.order_date).toLocaleString(), normalizeStatus(order.status),
      ]),
    ]);
    void logActivity('Exported transactions as CSV');
  };

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader title="Transaction Management" sub="View, update, and export transactions across all organizations" action={<div className="flex gap-2">
        <button onClick={() => void loadData()} disabled={loading} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-600 disabled:opacity-50"><RefreshCw size={14} /> Refresh</button>
        <button onClick={handleExport} disabled={loading || visibleOrders.length === 0} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-600 disabled:opacity-50"><Download size={14} /> Export</button>
      </div>} />

      {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {notice && <div className="rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-700">{notice}</div>}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: 'Total Transactions', val: organizationOrders.length, color: '#3B82F6' },
          { label: 'Completed', val: completed.length, color: '#22C55E' },
          { label: 'Processing', val: processing, color: '#2563EB' },
          { label: 'Completed Revenue', val: fmt(totalRevenue), color: '#8B5CF6' },
        ].map(stat => <div key={stat.label} className="rounded-xl bg-white p-4" style={{ border: `1px solid ${stat.color}20` }}>
          <div style={{ fontFamily: 'Outfit', fontSize: 22, fontWeight: 800, color: stat.color }}>{stat.val}</div>
          <div className="text-xs text-slate-500">{stat.label}</div>
        </div>)}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <SearchBar value={search} onChange={setSearch} placeholder="Search transactions..." />
        <FilterSelect value={orgFilter} onChange={setOrgFilter} options={orgOptions} />
        <FilterSelect value={statusFilter} onChange={setStatusFilter} options={[
          { value: 'all', label: 'All Status' }, ...STATUSES.map(status => ({ value: status, label: status })),
        ]} />
        <span className="ml-auto text-xs text-slate-500">{visibleOrders.length} records · {fmt(visibleOrders.reduce((sum, order) => sum + Number(order.total_amount ?? 0), 0))} value</span>
      </div>

      <TableWrapper><table>
        <thead><tr><Th>Transaction ID</Th><Th>Organization</Th><Th>Customer</Th><Th>Product</Th><Th right>Qty</Th><Th right>Total Amount</Th><Th>Payment</Th><Th>Date</Th><Th>Status</Th><Th>Update Status</Th></tr></thead>
        <tbody>
          {loading ? <tr><td colSpan={10} className="p-6 text-center text-slate-500">Loading transactions...</td></tr>
          : visibleOrders.length === 0 ? <tr><td colSpan={11} className="p-6 text-center text-slate-500">No transactions match your filters.</td></tr>
          : paginatedOrders.map(order => <Tr key={order.id}>
            <Td mono><span className="text-blue-600">{order.transaction_number ?? order.id.slice(0, 8)}</span></Td>
            <Td><OrgBadge org={order.org_code as OrgId} /></Td>
            <Td><span className="font-semibold text-slate-800">{order.customer_name}</span></Td>
            <Td>{order.product_name}</Td>
            <Td right mono>{order.quantity}</Td>
            <Td right mono><span className="text-blue-600">{fmt(Number(order.total_amount ?? 0))}</span></Td>
            <Td>{order.payment_method}</Td>
            <Td mono>{new Date(order.order_date).toLocaleDateString()}</Td>
            <Td><StatusBadge status={normalizeStatus(order.status)} /></Td>
            <Td>
              {order.source !== 'central'
                ? <span className="text-xs font-medium text-slate-500">External · Read only</span>
                : normalizeStatus(order.status) === 'Cancelled' || normalizeStatus(order.status) === 'Completed'
                  ? <span className="text-xs text-slate-400">Closed</span>
                  : <select value={normalizeStatus(order.status)} onChange={event => void updateStatus(order, event.target.value)} className="rounded-lg border border-slate-300 px-2 py-1 text-xs">
                      {(normalizeStatus(order.status) === 'Pending'
                        ? ['Pending', 'Processing', 'Completed', 'Cancelled']
                        : ['Processing', 'Completed', 'Cancelled']).map(status => <option key={status}>{status}</option>)}
                    </select>}
            </Td>
          </Tr>)}
        </tbody>
      </table></TableWrapper>
      <Pagination
        currentPage={activePage}
        totalItems={visibleOrders.length}
        pageSize={PAGE_SIZE}
        onPageChange={setCurrentPage}
      />

    </div>
  );
}
