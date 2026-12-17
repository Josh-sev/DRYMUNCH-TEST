import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Download, RefreshCw, Edit2, Eye, X } from 'lucide-react';
import { getExternalOrganizationIds, getActiveOrganizationIds } from '../data';
import type { OrgId } from '../data';
import { PageHeader, TableWrapper, Th, Td, Tr, StatusBadge, SearchBar, FilterSelect, OrgBadge } from '../components/ui';
import Pagination from '../components/Pagination';
import { supabase } from '../lib/supabase';
import { fetchAllCentralRows } from '../lib/centralReplica';
import { logActivity } from '../lib/activityLogger';

type InventoryRow = {
  id: string;
  organization_id: string;
  product_id: string;
  product_name: string;
  org_code: string;
  organization_name: string;
  quantity: number;
  reorder_level: number;
  updated_at: string;
  source: 'central' | 'dried-snacks' | 'dried-fish' | 'beverages';
};



type DriedSnacksFunctionResponse = {
  success?: boolean;
  error?: string;
  data?: {
    products?: Array<{
      id: number | string;
      name: string;
      stock: number | null;
      reorder_level: number | null;
      updated_at: string | null;
    }>;

  };
};

type BeveragesInventoryResponse = {
  success?: boolean;
  error?: string;
  data?: {
    products?: Array<{
      id: string;
      name: string;
      stock: number | null;
      reorder_level: number | null;
      updated_at: string | null;
    }>;

  };
};

type DriedFishInventoryResponse = {
  success?: boolean;
  error?: string;
  data?: {
    products?: Array<{
      id: string;
      name: string;
      stock: number | null;
      reorder_level: number | null;
      updated_at: string | null;
    }>;

  };
};

function getStockStatus(quantity: number, reorderLevel: number) {
  if (quantity <= 0) return 'Out of Stock';
  if (quantity <= reorderLevel) return 'Low Stock';
  return 'In Stock';
}
function csvCell(value: string | number) {
  return `"${String(value).replace(/"/g, '""')}"`;
}
function downloadCsv(filename: string, rows: (string | number)[][]) {
  const csv = rows.map(row => row.map(csvCell).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export default function InventoryManagement() {
  const [items, setItems] = useState<InventoryRow[]>([]);
  const [dataWarning, setDataWarning] = useState('');
  const [search, setSearch] = useState('');
  const [orgFilter, setOrgFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showLowStockAlerts, setShowLowStockAlerts] = useState(true);
  const [editing, setEditing] = useState<InventoryRow | null>(null);
  const [viewingItem, setViewingItem] = useState<InventoryRow | null>(null);
  const [quantity, setQuantity] = useState('0');
  const [reorderLevel, setReorderLevel] = useState('30');

  // Lock background scrolling while the stock editor is open. Scrolling is
  // restricted to the dialog when its content needs more room than the screen.
  useEffect(() => {
    if (!editing && !viewingItem) return;
    const previousBodyOverflow = document.body.style.overflow;
    const previousDocumentOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overflow = previousDocumentOverflow;
    };
  }, [editing, viewingItem]);

  const loadInventory = useCallback(async () => {
    setLoading(true);
    setError('');
    setDataWarning('');

    const [inventoryResult, productsResult, organizationsResult, settingsResult] = await Promise.all([
      supabase.from('inventory').select('id, organization_id, product_id, quantity, reorder_level, updated_at').order('updated_at', { ascending: false }),
      supabase.from('products').select('id, product_name, status'),
      supabase.from('organizations').select('id, org_code, organization_name, status, in_charge_source, created_at'),
      supabase.from('system_settings').select('setting_value').eq('setting_key', 'global').maybeSingle(),
    ]);

    const loadFailure = inventoryResult.error || productsResult.error || organizationsResult.error || settingsResult.error;
    if (loadFailure) {
      setError(loadFailure.message);
      setLoading(false);
      return;
    }

    let replicaProducts: any[] = [];
    try {
      replicaProducts = await fetchAllCentralRows<any>((from, to) => supabase.from('central_products')
        .select('organization_id, source_id, product_name, stock, reorder_level, source_updated_at')
        .eq('is_current', true)
        .range(from, to));
    } catch (replicaError) {
      setError(replicaError instanceof Error ? replicaError.message : 'Unable to load centralized inventory snapshots.');
      setLoading(false);
      return;
    }

    const productsById = new Map((productsResult.data ?? []).map(product => [product.id, product]));
    const organizationsById = new Map((organizationsResult.data ?? []).map(org => [org.id, org]));
    const organizationRows = organizationsResult.data ?? [];
    const activeOrganizationIds = getActiveOrganizationIds(organizationRows);
    const externalOrganizationIds = getExternalOrganizationIds(organizationRows);

    const centralItems: InventoryRow[] = (inventoryResult.data ?? []).flatMap(item => {
      const product = productsById.get(item.product_id);
      const organization = organizationsById.get(item.organization_id);
      if (!product || !organization) return [];
      if (!activeOrganizationIds.has(item.organization_id) || externalOrganizationIds.has(item.organization_id)) return [];
      return [{
        id: item.id,
        organization_id: item.organization_id,
        product_id: item.product_id,
        product_name: product.product_name,
        org_code: organization.org_code ?? '',
        organization_name: organization.organization_name,
        quantity: Number(item.quantity ?? 0),
        reorder_level: Number(item.reorder_level ?? 30),
        updated_at: item.updated_at ?? '',
        source: 'central' as const,
      }];
    });

    const externalItems: InventoryRow[] = replicaProducts.flatMap(product => {
      const organization = organizationsById.get(product.organization_id);
      if (!organization || !activeOrganizationIds.has(product.organization_id)
        || !externalOrganizationIds.has(product.organization_id)) return [];
      const source = organization.org_code === 'DSN' ? 'dried-snacks'
        : organization.org_code === 'DRF' ? 'dried-fish'
        : organization.org_code === 'BEV' ? 'beverages'
        : null;
      if (!source) return [];
      return [{
        id: `${organization.org_code}-${product.source_id}`,
        organization_id: product.organization_id,
        product_id: String(product.source_id),
        product_name: product.product_name ?? 'Unnamed product',
        org_code: organization.org_code ?? '',
        organization_name: organization.organization_name,
        quantity: Number(product.stock ?? 0),
        reorder_level: Number(product.reorder_level ?? 30),
        updated_at: product.source_updated_at ?? '',
        source,
      }];
    });

    setDataWarning('');
    setItems([...centralItems, ...externalItems]);
    const savedSettings = settingsResult.data?.setting_value as { lowStockAlerts?: boolean } | null;
    setShowLowStockAlerts(savedSettings?.lowStockAlerts !== false);
    setLoading(false);
  }, []);

  useEffect(() => { void loadInventory(); }, [loadInventory]);

  const orgOptions = useMemo(() => [
    { value: 'all', label: 'All Organizations' },
    ...Array.from(new Map(items.map(item => [item.organization_id, item])).values())
      .map(item => ({ value: item.organization_id, label: item.organization_name })),
  ], [items]);

  const withStatus = items.map(item => ({ ...item, stockStatus: getStockStatus(item.quantity, item.reorder_level) }));
  const filtered = withStatus.filter(item => {
    const query = search.toLowerCase();
    return (item.product_name.toLowerCase().includes(query) || item.org_code.toLowerCase().includes(query))
      && (orgFilter === 'all' || item.organization_id === orgFilter)
      && (statusFilter === 'all' || item.stockStatus === statusFilter);
  });

  const PAGE_SIZE = 20;
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const activePage = Math.min(currentPage, totalPages);
  const paginatedItems = filtered.slice(
    (activePage - 1) * PAGE_SIZE,
    activePage * PAGE_SIZE,
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [search, orgFilter, statusFilter]);

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);
  // Summary cards and stock alerts follow the selected organization only.
  // They remain independent of search and stock-status filters so they represent
  // the full inventory overview for the selected organization.
  const organizationItems = withStatus.filter(item =>
    orgFilter === 'all' || item.organization_id === orgFilter
  );
  const inStock = organizationItems.filter(item => item.stockStatus === 'In Stock').length;
  const lowStock = organizationItems.filter(item => item.stockStatus === 'Low Stock').length;
  const outOfStock = organizationItems.filter(item => item.stockStatus === 'Out of Stock').length;
  const totalUnits = organizationItems.reduce((sum, item) => sum + item.quantity, 0);

  const openEdit = (item: InventoryRow) => {
    if (item.source !== 'central') return;
    setEditing(item);
    setQuantity(String(item.quantity));
    setReorderLevel(String(item.reorder_level));
    setError('');
    setNotice('');
  };

  const saveStock = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextQuantity = Number(quantity);
    const nextReorderLevel = Number(reorderLevel);
    if (!editing || editing.source !== 'central' || !Number.isInteger(nextQuantity) || nextQuantity < 0
      || !Number.isInteger(nextReorderLevel) || nextReorderLevel < 0) {
      setError('Enter valid non-negative whole numbers for stock and reorder level.');
      return;
    }

    setSaving(true);
    setError('');
    setNotice('');
    const { error: updateError } = await supabase.from('inventory').update({
      quantity: nextQuantity,
      reorder_level: nextReorderLevel,
      updated_at: new Date().toISOString(),
    }).eq('id', editing.id);
    if (updateError) {
      setError(updateError.message);
    } else {
      setNotice(`Stock for ${editing.product_name} updated successfully.`);
      setEditing(null);
      await loadInventory();
    }
    setSaving(false);
  };

  const handleExport = () => {
    downloadCsv('drymunch-inventory.csv', [
      ['Product', 'Organization', 'Current Stock', 'Reorder Level', 'Stock Status', 'Last Updated'],
      ...filtered.map(item => [
        item.product_name, item.organization_name, item.quantity, item.reorder_level,
        item.stockStatus, item.updated_at ? new Date(item.updated_at).toLocaleString() : '',
      ]),
    ]);
    void logActivity('Exported inventory report as CSV');
  };

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader title="Inventory Management" sub="Live stock levels across all Drymunch organizations" action={<div className="flex gap-2">
        <button onClick={() => void loadInventory()} disabled={loading} className="flex items-center gap-2 px-3 py-2 rounded-xl text-sm disabled:opacity-50" style={{ background: '#F8FAFC', border: '1px solid #DBEAFE', color: '#64748B' }}><RefreshCw size={14} /> Refresh</button>
        <button onClick={handleExport} disabled={loading || filtered.length === 0} className="flex items-center gap-2 px-3 py-2 rounded-xl text-sm disabled:opacity-50" style={{ background: '#F8FAFC', border: '1px solid #DBEAFE', color: '#64748B' }}><Download size={14} /> Export</button>
      </div>} />

      {error && <div className="rounded-xl p-3 text-sm text-red-700 bg-red-50 border border-red-200">{error}</div>}
      {dataWarning && <div className="rounded-xl p-3 text-sm text-amber-800 bg-amber-50 border border-amber-200">{dataWarning}</div>}
      {notice && <div className="rounded-xl p-3 text-sm text-green-700 bg-green-50 border border-green-200">{notice}</div>}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: 'Total Units', val: totalUnits.toLocaleString(), color: '#06B6D4' },
          { label: 'In Stock', val: inStock, color: '#22C55E' },
          { label: 'Low Stock', val: lowStock, color: '#F97316' },
          { label: 'Out of Stock', val: outOfStock, color: '#EF4444' },
        ].map(stat => <div key={stat.label} className="rounded-xl p-4 bg-white" style={{ border: `1px solid ${stat.color}20` }}>
          <div style={{ fontFamily: 'Outfit', fontSize: 25, fontWeight: 800, color: stat.color }}>{stat.val}</div>
          <div className="text-xs text-slate-500">{stat.label}</div>
        </div>)}
      </div>

      {showLowStockAlerts && lowStock + outOfStock > 0 && <div className="flex items-center gap-3 rounded-xl px-5 py-4 border border-orange-200 bg-orange-50">
        <AlertTriangle size={18} className="text-orange-600" />
        <div><div className="text-sm font-semibold text-orange-800">{lowStock + outOfStock} products need stock attention</div><div className="text-xs text-orange-700">{lowStock} low stock · {outOfStock} out of stock</div></div>
      </div>}

      <div className="flex flex-wrap gap-3 items-center">
        <SearchBar value={search} onChange={setSearch} placeholder="Search products..." />
        <FilterSelect value={orgFilter} onChange={setOrgFilter} options={orgOptions} />
        <FilterSelect value={statusFilter} onChange={setStatusFilter} options={[
          { value: 'all', label: 'All Stock Status' }, { value: 'In Stock', label: 'In Stock' },
          { value: 'Low Stock', label: 'Low Stock' }, { value: 'Out of Stock', label: 'Out of Stock' },
        ]} />
        <span className="ml-auto text-xs text-slate-500">{filtered.length} items</span>
      </div>

      <TableWrapper><table>
        <thead><tr><Th>Product</Th><Th>Organization</Th><Th right>Current Stock</Th><Th right>Reorder Level</Th><Th>Stock Level</Th><Th>Status</Th><Th>Last Updated</Th><Th>Actions</Th></tr></thead>
        <tbody>
          {loading ? <tr><td colSpan={8} className="p-6 text-center text-slate-500">Loading inventory...</td></tr>
          : filtered.length === 0 ? <tr><td colSpan={8} className="p-6 text-center text-slate-500">No inventory records found.</td></tr>
          : paginatedItems.map(item => {
            const pct = item.reorder_level > 0 ? Math.min(item.quantity / (item.reorder_level * 4) * 100, 100) : (item.quantity > 0 ? 100 : 0);
            const barColor = item.stockStatus === 'Out of Stock' ? '#EF4444' : item.stockStatus === 'Low Stock' ? '#F97316' : '#22C55E';
            return <Tr key={item.id}>
              <Td><span className="font-semibold text-slate-800">{item.product_name}</span></Td>
              <Td><OrgBadge org={item.org_code as OrgId} /></Td>
              <Td right mono><span style={{ color: barColor, fontWeight: 700 }}>{item.quantity.toLocaleString()}</span></Td>
              <Td right mono>{item.reorder_level}</Td>
              <Td><div className="flex min-w-[110px] items-center gap-2"><div className="h-1.5 flex-1 rounded-full bg-slate-200"><div className="h-1.5 rounded-full" style={{ width: `${pct}%`, background: barColor }} /></div><span className="text-xs">{Math.round(pct)}%</span></div></Td>
              <Td><StatusBadge status={item.stockStatus} /></Td>
              <Td mono>{item.updated_at ? new Date(item.updated_at).toLocaleString() : '—'}</Td>
              <Td><div className="flex items-center gap-1.5"><button onClick={() => setViewingItem(item)} className="rounded-lg p-1.5 text-teal-600" title="View product details"><Eye size={14} /></button>{item.source === 'central'
                ? <button onClick={() => openEdit(item)} className="rounded-lg p-1.5 text-blue-600" title="Adjust stock and reorder level"><Edit2 size={14} /></button>
                : <span className="text-xs font-medium text-slate-500">Read only</span>}</div></Td>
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




      {viewingItem && createPortal(
        <div
          className="fixed inset-0 z-[1000]"
          style={{ background: 'rgba(15,23,42,0.65)', position: 'fixed', inset: 0, transform: 'none', isolation: 'isolate' }}
          onClick={() => setViewingItem(null)}
        >
        <section
          role="dialog"
          aria-modal="true"
          aria-label="Inventory product details"
          onClick={event => event.stopPropagation()}
          className="fixed left-1/2 top-1/2 z-[1001] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 max-h-[90vh] overflow-y-auto overscroll-contain rounded-2xl bg-white p-6 space-y-5 shadow-xl"
          style={{ position: 'fixed' }}
        >
          <div className="flex items-start justify-between"><div><h3 className="text-xl font-bold text-slate-900">Inventory Product Details</h3><p className="mt-1 text-xs text-slate-500">Product and stock information · {viewingItem.source === 'central' ? 'Central database' : viewingItem.source === 'dried-fish' ? 'Dried Fish database' : viewingItem.source === 'beverages' ? 'Beverages database' : 'Dried Snacks database'}</p></div><button onClick={() => setViewingItem(null)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100" aria-label="Close inventory details"><X size={18}/></button></div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {[
              ['Product ID', viewingItem.product_id], ['Product Name', viewingItem.product_name],
              ['Organization', viewingItem.organization_name], ['Organization Code', viewingItem.org_code],
              ['Current Stock', viewingItem.quantity.toLocaleString()], ['Reorder Level', viewingItem.reorder_level.toLocaleString()],
              ['Stock Status', getStockStatus(viewingItem.quantity, viewingItem.reorder_level)],
              ['Last Updated', viewingItem.updated_at ? new Date(viewingItem.updated_at).toLocaleString() : '—'],
              ['Data Source', viewingItem.source === 'central' ? 'Central database' : viewingItem.source === 'dried-fish' ? 'Dried Fish external database' : viewingItem.source === 'beverages' ? 'Beverages external database' : 'Dried Snacks external database'],
            ].map(([label, value]) => <div key={label} className="rounded-xl border border-slate-200 bg-slate-50 p-3"><div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</div><div className="mt-1 break-words text-sm font-semibold text-slate-800">{value}</div></div>)}
          </div>
          <div className="flex justify-end"><button onClick={() => setViewingItem(null)} className="rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white">Close</button></div>
        </section>
        </div>,
        document.body,
      )}

      {editing && createPortal(
        <div
          className="fixed inset-0 z-[1000] overflow-y-auto overscroll-contain"
          style={{ background: 'rgba(15,23,42,0.65)', position: 'fixed', inset: 0, transform: 'none', isolation: 'isolate' }}
        >
        <form
          onSubmit={saveStock}
          className="fixed left-1/2 top-1/2 z-[1001] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 max-h-[90vh] overflow-y-auto overscroll-contain rounded-2xl bg-white p-6 space-y-4"
          style={{ position: 'fixed' }}
        >
          <h3 className="text-lg font-bold text-slate-900">Adjust Inventory</h3>
          <p className="text-sm text-slate-500">{editing.product_name} · {editing.organization_name}</p>
          <label className="block text-xs font-semibold text-slate-600">CURRENT STOCK
            <input type="number" min="0" step="1" required value={quantity} onChange={e => setQuantity(e.target.value)} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
          </label>
          <label className="block text-xs font-semibold text-slate-600">REORDER LEVEL
            <input type="number" min="0" step="1" required value={reorderLevel} onChange={e => setReorderLevel(e.target.value)} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
          </label>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex justify-end gap-3"><button type="button" onClick={() => setEditing(null)} disabled={saving} className="rounded-xl border border-slate-300 px-4 py-2 text-sm">Cancel</button><button type="submit" disabled={saving} className="rounded-xl bg-blue-600 px-5 py-2 text-sm font-bold text-white disabled:opacity-50">{saving ? 'Saving...' : 'Save Stock'}</button></div>
        </form>
        </div>,
        document.body,
      )}
    </div>
  );
}
