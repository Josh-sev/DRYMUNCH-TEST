import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Edit2, Eye, Package, RefreshCw, Power, X } from 'lucide-react';
import { getExternalOrganizationIds, ORG_META, getActiveOrganizationIds } from '../data';
import type { OrgId } from '../data';
import { PageHeader, TableWrapper, Th, Td, Tr, StatusBadge, SearchBar, FilterSelect, OrgBadge, fmt } from '../components/ui';
import Pagination from '../components/Pagination';
import { supabase } from '../lib/supabase';

type Organization = { id: string; organization_name: string; org_code: string; status: string; in_charge_source?: string | null; created_at?: string | null };
type ProductRow = {
  id: string;
  organization_id: string;
  product_name: string;
  category: string | null;
  price: number | null;
  status: string | null;
  quantity: number;
  reorder_level: number;
  updated_at: string | null;
  source: 'central' | 'dried-snacks' | 'dried-fish' | 'beverages';
};

type DriedSnacksFunctionResponse = {
  success?: boolean;
  error?: string;
  data?: {
    products?: Array<{
      id: number | string;
      name: string;
      category: string | null;
      price: number | null;
      stock: number | null;
      status: string | null;
      reorder_level: number | null;
      updated_at: string | null;
    }>;
  };
};

type BeveragesFunctionResponse = {
  success?: boolean;
  error?: string;
  data?: {
    products?: Array<{
      id: string;
      name: string;
      category: string | null;
      price: number | null;
      stock: number | null;
      reorder_level: number | null;
      status: string | null;
      updated_at: string | null;
    }>;
  };
};

type DriedFishFunctionResponse = {
  success?: boolean;
  error?: string;
  data?: {
    products?: Array<{
      id: string;
      name: string;
      category: string | null;
      price: number | null;
      stock: number | null;
      status: string | null;
      reorder_level: number | null;
      updated_at: string | null;
    }>;
  };
};

type ProductForm = {
  organization_id: string;
  product_name: string;
  category: string;
  price: string;
  quantity: string;
  reorder_level: string;
  status: string;
};

const emptyForm: ProductForm = {
  organization_id: '', product_name: '', category: '', price: '0',
  quantity: '0', reorder_level: '30', status: 'Active',
};

function getStockStatus(quantity: number, reorderLevel: number) {
  if (quantity <= 0) return 'Out of Stock';
  if (quantity <= reorderLevel) return 'Low Stock';
  return 'In Stock';
}

export default function ProductManagement() {
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [search, setSearch] = useState('');
  const [orgFilter, setOrgFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [dataWarning, setDataWarning] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ProductRow | null>(null);
  const [viewingProduct, setViewingProduct] = useState<ProductRow | null>(null);
  const [form, setForm] = useState<ProductForm>(emptyForm);

  // Prevent the page behind the edit dialog from scrolling. The dialog itself
  // remains independently scrollable when its contents exceed the viewport.
  useEffect(() => {
    if (!showModal && !viewingProduct) return;
    const previousBodyOverflow = document.body.style.overflow;
    const previousDocumentOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overflow = previousDocumentOverflow;
    };
  }, [showModal, viewingProduct]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    setDataWarning('');

    const [orgResult, productResult, inventoryResult, replicaResult] = await Promise.all([
      supabase.from('organizations').select('id, organization_name, org_code, status, in_charge_source, created_at').order('organization_name'),
      supabase.from('products').select('id, organization_id, product_name, category, price, status').order('product_name'),
      supabase.from('inventory').select('product_id, quantity, reorder_level, updated_at'),
      supabase.from('central_products')
        .select('organization_id, source_id, product_name, category, price, stock, status, reorder_level, source_updated_at')
        .eq('is_current', true),
    ]);

    const loadFailure = orgResult.error || productResult.error || inventoryResult.error || replicaResult.error;
    if (loadFailure) {
      setError(loadFailure.message);
      setLoading(false);
      return;
    }

    const organizationRows = orgResult.data ?? [];
    const activeOrganizationIds = getActiveOrganizationIds(organizationRows);
    const externalOrganizationIds = getExternalOrganizationIds(organizationRows);
    const organizationsById = new Map(organizationRows.map(org => [org.id, org]));
    const inventoryByProduct = new Map((inventoryResult.data ?? []).map(item => [item.product_id, item]));

    const centralProducts: ProductRow[] = (productResult.data ?? [])
      .filter(product => activeOrganizationIds.has(product.organization_id)
        && !externalOrganizationIds.has(product.organization_id))
      .map(product => {
        const stock = inventoryByProduct.get(product.id);
        return {
          ...product,
          price: Number(product.price ?? 0),
          quantity: Number(stock?.quantity ?? 0),
          reorder_level: Number(stock?.reorder_level ?? 30),
          updated_at: stock?.updated_at ?? null,
          source: 'central' as const,
        };
      });

    const externalProducts: ProductRow[] = (replicaResult.data ?? []).flatMap(product => {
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
        product_name: product.product_name,
        category: product.category,
        price: Number(product.price ?? 0),
        status: String(product.status ?? 'active')
          .split(/[_\\s-]+/)
          .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
          .join(' '),
        quantity: Number(product.stock ?? 0),
        reorder_level: Number(product.reorder_level ?? 30),
        updated_at: product.source_updated_at ?? null,
        source,
      }];
    });

    setDataWarning('');
    setOrganizations(organizationRows.filter(org => activeOrganizationIds.has(org.id)));
    setProducts([...centralProducts, ...externalProducts]);
    setLoading(false);
  }, []);

  useEffect(() => { void loadData(); }, [loadData]);

  const organizationOptions = useMemo(() => [
    { value: 'all', label: 'All Organizations' },
    ...organizations.map(org => ({ value: org.id, label: org.organization_name })),
  ], [organizations]);

  const statusOptions = [
    { value: 'all', label: 'All Status' },
    { value: 'Active', label: 'Active' },
    { value: 'Inactive', label: 'Inactive' },
    { value: 'Low Stock', label: 'Low Stock' },
    { value: 'Out of Stock', label: 'Out of Stock' },
  ];

  const enriched = products.map(product => ({
    ...product,
    stockStatus: getStockStatus(product.quantity, product.reorder_level),
  }));

  const filtered = enriched.filter(product => {
    const query = search.toLowerCase();
    const org = organizations.find(item => item.id === product.organization_id);
    const matchesSearch = product.product_name.toLowerCase().includes(query)
      || (product.category ?? '').toLowerCase().includes(query)
      || product.id.toLowerCase().includes(query);
    const matchesOrg = orgFilter === 'all' || product.organization_id === orgFilter;
    const matchesStatus = statusFilter === 'all'
      || product.status === statusFilter
      || product.stockStatus === statusFilter;
    return matchesSearch && matchesOrg && matchesStatus && Boolean(org);
  });

  const PAGE_SIZE = 20;
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const activePage = Math.min(currentPage, totalPages);
  const paginatedProducts = filtered.slice(
    (activePage - 1) * PAGE_SIZE,
    activePage * PAGE_SIZE,
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [search, orgFilter, statusFilter]);

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  // Summary cards follow the selected organization filter, but remain independent
  // of the search text and status filter so the totals stay useful as an overview.
  const organizationFilteredProducts = enriched.filter(product => {
    const belongsToKnownOrganization = organizations.some(org => org.id === product.organization_id);
    const matchesOrganization = orgFilter === 'all' || product.organization_id === orgFilter;
    return belongsToKnownOrganization && matchesOrganization;
  });

  const counts = {
    total: organizationFilteredProducts.length,
    active: organizationFilteredProducts.filter(
      product => String(product.status ?? '').trim().toLowerCase() === 'active'
    ).length,
    lowStock: organizationFilteredProducts.filter(product => product.stockStatus === 'Low Stock').length,
    outOfStock: organizationFilteredProducts.filter(product => product.stockStatus === 'Out of Stock').length,
  };

  const openEdit = (product: ProductRow) => {
    setEditingProduct(product);
    setForm({
      organization_id: product.organization_id,
      product_name: product.product_name,
      category: product.category ?? '',
      price: String(product.price ?? 0),
      quantity: String(product.quantity),
      reorder_level: String(product.reorder_level),
      status: product.status ?? 'Active',
    });
    setError('');
    setNotice('');
    setShowModal(true);
  };

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = form.product_name.trim();
    const price = Number(form.price);
    const quantity = Number(form.quantity);
    const reorderLevel = Number(form.reorder_level);

    if (!form.organization_id || !name || !Number.isFinite(price) || price < 0
      || !Number.isInteger(quantity) || quantity < 0
      || !Number.isInteger(reorderLevel) || reorderLevel < 0) {
      setError('Enter an active organization, product name, valid price, stock, and reorder level.');
      return;
    }
    if (!organizations.some(org => org.id === form.organization_id && org.status === 'Active')) {
      setError('Choose an active organization.');
      return;
    }

    setSaving(true);
    setError('');
    setNotice('');
    try {
      if (editingProduct) {
        const { error: productError } = await supabase.from('products').update({
          product_name: name,
          category: form.category.trim() || null,
          price,
          status: form.status,
        }).eq('id', editingProduct.id);
        if (productError) throw productError;

        const { data: inventoryRecord, error: inventoryReadError } = await supabase
          .from('inventory').select('id').eq('product_id', editingProduct.id).maybeSingle();
        if (inventoryReadError) throw inventoryReadError;

        const stockPayload = {
          organization_id: editingProduct.organization_id,
          product_id: editingProduct.id,
          quantity,
          reorder_level: reorderLevel,
          updated_at: new Date().toISOString(),
        };
        const stockResult = inventoryRecord
          ? await supabase.from('inventory').update(stockPayload).eq('id', inventoryRecord.id)
          : await supabase.from('inventory').insert(stockPayload);
        if (stockResult.error) throw stockResult.error;
        setNotice('Product details saved successfully.');
      } else {
        const { error: createError } = await supabase.rpc('create_product_with_inventory', {
          p_organization_id: form.organization_id,
          p_product_name: name,
          p_category: form.category.trim() || null,
          p_price: price,
          p_quantity: quantity,
          p_reorder_level: reorderLevel,
        });
        if (createError) throw createError;
        setNotice('Product and initial inventory were created successfully.');
      }

      setShowModal(false);
      await loadData();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to save the product.');
    } finally {
      setSaving(false);
    }
  };

  const toggleStatus = async (product: ProductRow) => {
    const nextStatus = product.status === 'Active' ? 'Inactive' : 'Active';
    if (!window.confirm(`${nextStatus === 'Inactive' ? 'Deactivate' : 'Activate'} ${product.product_name}?`)) return;
    const { error: updateError } = await supabase.from('products').update({ status: nextStatus }).eq('id', product.id);
    if (updateError) {
      setError(updateError.message);
      return;
    }
    setNotice(`${product.product_name} is now ${nextStatus.toLowerCase()}.`);
    await loadData();
  };

  const colorFor = (code: string) => ORG_META[code as OrgId]?.colorHex ?? '#2563EB';

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader
        title="Product Management"
        sub="View and manage products across all Drymunch organizations"
        action={<div className="flex gap-2">
          <button onClick={() => void loadData()} className="flex items-center gap-2 px-3 py-2 rounded-xl text-sm" style={{ background: '#F8FAFC', border: '1px solid #DBEAFE', color: '#64748B' }}><RefreshCw size={14} /> Refresh</button>
        </div>}
      />

      {error && <div className="rounded-xl px-4 py-3 text-sm" style={{ background: '#FEF2F2', color: '#B91C1C', border: '1px solid #FECACA' }}>{error}</div>}
      {dataWarning && <div className="rounded-xl px-4 py-3 text-sm" style={{ background: '#FFFBEB', color: '#92400E', border: '1px solid #FDE68A' }}>{dataWarning}</div>}
      {notice && <div className="rounded-xl px-4 py-3 text-sm" style={{ background: '#F0FDF4', color: '#166534', border: '1px solid #BBF7D0' }}>{notice}</div>}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: 'Total Products', val: counts.total, color: '#3B82F6' },
          { label: 'Active', val: counts.active, color: '#22C55E' },
          { label: 'Low Stock', val: counts.lowStock, color: '#F97316' },
          { label: 'Out of Stock', val: counts.outOfStock, color: '#EF4444' },
        ].map(stat => <div key={stat.label} className="rounded-xl p-4" style={{ background: '#FFFFFF', border: `1px solid ${stat.color}20` }}>
          <div style={{ fontFamily: 'Outfit', fontSize: 27, fontWeight: 800, color: stat.color }}>{stat.val}</div>
          <div style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B' }}>{stat.label}</div>
        </div>)}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <SearchBar value={search} onChange={setSearch} placeholder="Search products..." />
        <FilterSelect value={orgFilter} onChange={setOrgFilter} options={organizationOptions} />
        <FilterSelect value={statusFilter} onChange={setStatusFilter} options={statusOptions} />
        <span className="ml-auto text-xs" style={{ color: '#64748B' }}>{filtered.length} of {products.length} products</span>
      </div>

      <TableWrapper><table>
        <thead><tr><Th>Product ID</Th><Th>Product Name</Th><Th>Organization</Th><Th>Category</Th><Th right>Price</Th><Th right>Stock</Th><Th>Status</Th><Th>Actions</Th></tr></thead>
        <tbody>
          {loading ? <tr><td colSpan={8} className="p-6 text-center text-slate-500">Loading products...</td></tr>
          : filtered.length === 0 ? <tr><td colSpan={8} className="p-6 text-center text-slate-500">No products match your filters.</td></tr>
          : paginatedProducts.map(product => {
            const organization = organizations.find(org => org.id === product.organization_id);
            const code = organization?.org_code ?? '';
            return <Tr key={product.id}>
              <Td mono><span style={{ color: colorFor(code) }}>{product.id.slice(0, 8)}</span></Td>
              <Td><div className="flex items-center gap-2"><Package size={15} style={{ color: colorFor(code) }} /><span className="font-semibold text-slate-800">{product.product_name}</span></div></Td>
              <Td><OrgBadge org={code as OrgId} /></Td>
              <Td>{product.category || '—'}</Td>
              <Td right mono><span style={{ color: '#2563EB' }}>{fmt(Number(product.price ?? 0))}</span></Td>
              <Td right mono>{product.quantity.toLocaleString()}</Td>
              <Td><div className="flex flex-col gap-1"><StatusBadge status={product.status ?? 'Active'} /><span className="text-xs text-slate-500">{product.stockStatus}</span></div></Td>
              <Td><div className="flex gap-1.5">
                <button onClick={() => setViewingProduct(product)} className="p-1.5 rounded-lg" style={{ color: '#0D9488' }} title="View product details"><Eye size={14} /></button>
                {product.source === 'central' ? <>
                <button onClick={() => openEdit(product)} className="p-1.5 rounded-lg" style={{ color: '#2563EB' }} title="Edit product"><Edit2 size={14} /></button>
                <button onClick={() => void toggleStatus(product)} className="p-1.5 rounded-lg" style={{ color: product.status === 'Active' ? '#DC2626' : '#16A34A' }} title={product.status === 'Active' ? 'Deactivate product' : 'Activate product'}><Power size={14} /></button>
                </> : <span className="self-center text-xs font-medium text-slate-500">Read only</span>}
              </div></Td>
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

      {viewingProduct && createPortal(
        <div
          className="fixed inset-0 z-[1000]"
          style={{ background: 'rgba(15,23,42,0.65)', position: 'fixed', inset: 0, transform: 'none', isolation: 'isolate' }}
          onClick={() => setViewingProduct(null)}
        >
        <section
          role="dialog"
          aria-modal="true"
          aria-label="Product details"
          onClick={event => event.stopPropagation()}
          className="fixed left-1/2 top-1/2 z-[1001] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 max-h-[90vh] overflow-y-auto overscroll-contain rounded-2xl bg-white p-6 space-y-5 shadow-xl"
          style={{ position: 'fixed' }}
        >
          <div className="flex items-start justify-between"><div><h3 className="text-xl font-bold text-slate-900">Product Details</h3><p className="mt-1 text-xs text-slate-500">Complete product information · {viewingProduct.source === 'central' ? 'Central database' : viewingProduct.source === 'dried-fish' ? 'Dried Fish database' : viewingProduct.source === 'beverages' ? 'Beverages database' : 'Dried Snacks database'}</p></div><button onClick={() => setViewingProduct(null)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100" aria-label="Close product details"><X size={18}/></button></div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {[
              ['Product ID', viewingProduct.id], ['Product Name', viewingProduct.product_name],
              ['Category', viewingProduct.category || '—'],
              ['Organization', organizations.find(org => org.id === viewingProduct.organization_id)?.organization_name || '—'],
              ['Price', fmt(Number(viewingProduct.price ?? 0))],
              ['Current Stock', viewingProduct.quantity.toLocaleString()],
              ['Reorder Level', viewingProduct.reorder_level.toLocaleString()],
              ['Product Status', viewingProduct.status || '—'],
              ['Stock Status', getStockStatus(viewingProduct.quantity, viewingProduct.reorder_level)],
              ['Last Updated', viewingProduct.updated_at ? new Date(viewingProduct.updated_at).toLocaleString() : '—'],
            ].map(([label, value]) => <div key={label} className="rounded-xl border border-slate-200 bg-slate-50 p-3"><div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</div><div className="mt-1 break-words text-sm font-semibold text-slate-800">{value}</div></div>)}
          </div>
          <div className="flex justify-end"><button onClick={() => setViewingProduct(null)} className="rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white">Close</button></div>
        </section>
        </div>,
        document.body,
      )}

      {showModal && createPortal(
        <div
          className="fixed inset-0 z-[1000] overflow-y-auto overscroll-contain"
          style={{ background: 'rgba(15,23,42,0.65)', position: 'fixed', inset: 0, transform: 'none', isolation: 'isolate' }}
        >
        <form
          onSubmit={handleSave}
          className="fixed left-1/2 top-1/2 z-[1001] w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 -translate-y-1/2 rounded-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto overscroll-contain"
          style={{ background: '#FFFFFF', position: 'fixed' }}
        >
          <h3 className="text-xl font-bold text-slate-900">{editingProduct ? 'Edit Product' : 'Add Product'}</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="text-xs font-semibold text-slate-600">ORGANIZATION
              <select required disabled={Boolean(editingProduct)} value={form.organization_id} onChange={e => setForm(p => ({ ...p, organization_id: e.target.value }))} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" style={{ color: '#0F172A' }}>
                <option value="">Select organization</option>
                {organizations.filter(org => (org.status === 'Active' && org.org_code !== 'DSN' && org.org_code !== 'DRF' && org.org_code !== 'BEV') || org.id === editingProduct?.organization_id).map(org => <option key={org.id} value={org.id}>{org.organization_name}</option>)}
              </select>
            </label>
            <label className="text-xs font-semibold text-slate-600">PRODUCT NAME
              <input required value={form.product_name} onChange={e => setForm(p => ({ ...p, product_name: e.target.value }))} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
            </label>
            <label className="text-xs font-semibold text-slate-600">CATEGORY
              <input value={form.category} onChange={e => setForm(p => ({ ...p, category: e.target.value }))} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
            </label>
            <label className="text-xs font-semibold text-slate-600">PRICE (PHP)
              <input required type="number" min="0" step="0.01" value={form.price} onChange={e => setForm(p => ({ ...p, price: e.target.value }))} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
            </label>
            <label className="text-xs font-semibold text-slate-600">CURRENT STOCK
              <input required type="number" min="0" step="1" value={form.quantity} onChange={e => setForm(p => ({ ...p, quantity: e.target.value }))} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
            </label>
            <label className="text-xs font-semibold text-slate-600">REORDER LEVEL
              <input required type="number" min="0" step="1" value={form.reorder_level} onChange={e => setForm(p => ({ ...p, reorder_level: e.target.value }))} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
            </label>
            {editingProduct && <label className="text-xs font-semibold text-slate-600">PRODUCT STATUS
              <select value={form.status} onChange={e => setForm(p => ({ ...p, status: e.target.value }))} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm">
                <option>Active</option><option>Inactive</option>
              </select>
            </label>}
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" disabled={saving} onClick={() => setShowModal(false)} className="rounded-xl border border-slate-300 px-5 py-2.5 text-sm text-slate-600">Cancel</button>
            <button type="submit" disabled={saving} className="rounded-xl px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50" style={{ background: '#2563EB' }}>{saving ? 'Saving...' : editingProduct ? 'Save Changes' : 'Create Product'}</button>
          </div>
        </form>
        </div>,
        document.body,
      )}
    </div>
  );
}
