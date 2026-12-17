import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CalendarDays, Filter } from 'lucide-react';
import { getAssignedExternalSourceForOrganization, ORG_META } from '../data';
import type { OrgId } from '../data';
import { SectionCard, StatusBadge, fmt, TableWrapper, Th, Td, Tr } from '../components/ui';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import type { Screen } from '../components/Sidebar';
import { supabase } from '../lib/supabase';


interface Props { orgId: string; setScreen: (s: Screen) => void; }

const TABS = ['Overview', 'Products', 'Customers', 'Transactions', 'Inventory'] as const;

type OrganizationDateFilter = {
  year: string;
  period: string;
  startDate: string;
  endDate: string;
};

const DEFAULT_ORGANIZATION_DATE_FILTER: OrganizationDateFilter = {
  year: 'all',
  period: 'all',
  startDate: '',
  endDate: '',
};

function isMonthInOrganizationPeriod(month: number, period: string) {
  const quarter = Math.floor((month - 1) / 3) + 1;
  if (period === 'q1' || period === 'q2' || period === 'q3' || period === 'q4') {
    return quarter === Number(period.slice(1));
  }
  if (period === 'h1') return month <= 6;
  if (period === 'h2') return month >= 7;
  return true;
}

function isDateInOrganizationFilter(dateValue: string | null | undefined, filter: OrganizationDateFilter) {
  if (!dateValue) return false;
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) return false;
  const earliestDate = new Date(2023, 0, 1);
  const today = new Date();
  today.setHours(23, 59, 59, 999);
  if (date < earliestDate || date > today) return false;
  if (filter.startDate && filter.endDate) {
    const rangeStart = new Date(`${filter.startDate}T00:00:00`);
    const rangeEnd = new Date(`${filter.endDate}T23:59:59.999`);
    return date >= rangeStart && date <= rangeEnd;
  }
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  return (filter.year === 'all' || year === Number(filter.year)) && isMonthInOrganizationPeriod(month, filter.period);
}

function formatFilterDate(value: string) {
  return new Date(`${value}T00:00:00`).toLocaleDateString();
}


function isOrganizationAdminAccount(role: string | null | undefined, jobTitle?: string | null) {
  const normalizedRole = (role ?? '').trim().toLowerCase().replace(/[ -]+/g, '_');
  const normalizedTitle = (jobTitle ?? '').trim().toLowerCase();
  return ['admin', 'organization_admin', 'org_admin', 'owner'].includes(normalizedRole) ||
    /\b(admin|administrator|owner)\b/.test(normalizedTitle);
}

function normalizeExternalOrderStatus(status: string | null | undefined) {
  const value = (status ?? '').trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (['completed', 'complete', 'delivered', 'fulfilled', 'paid'].includes(value)) return 'Completed';
  if (['cancelled', 'canceled', 'failed', 'rejected'].includes(value)) return 'Cancelled';
  if (['processing', 'shipped', 'out for delivery'].includes(value)) return 'Processing';
  return 'Pending';
}

export default function OrganizationDetails({ orgId, setScreen }: Props) {
  const [tab, setTab] = useState<typeof TABS[number]>('Overview');
  const [isDateFilterOpen, setIsDateFilterOpen] = useState(false);
  const [draftDateFilter, setDraftDateFilter] = useState<OrganizationDateFilter>(DEFAULT_ORGANIZATION_DATE_FILTER);
  const [appliedDateFilter, setAppliedDateFilter] = useState<OrganizationDateFilter>(DEFAULT_ORGANIZATION_DATE_FILTER);
  const id = orgId as OrgId;
  const meta = ORG_META[id] ?? { name: id, inCharge: [], colorHex: '#2563EB', shortName: id, color: 'org-default' };

  const [dbProducts, setDbProducts] = useState<any[]>([]);
  const [dbInventory, setDbInventory] = useState<any[]>([]);

  const [organizationDetails, setOrganizationDetails] = useState<{
  id: string;
  organization_name: string;
  org_code: string;
  created_at: string;
  status: string;
} | null>(null);

  const [dataError, setDataError] = useState<string | null>(null);
  const [dbCustomers, setDbCustomers] = useState<any[]>([]);
  const [dbTransactions, setDbTransactions] = useState<any[]>([]);
  const [assignedPersonnel, setAssignedPersonnel] = useState<{ id: string; full_name: string; role: string }[]>([]);

  const orgProducts = dbProducts;
  const orgCustomers = dbCustomers;
  const orgTransactions = dbTransactions;
  const orgInventory = dbInventory;

  const filteredOrgTransactions = useMemo(
    () => orgTransactions.filter(transaction => isDateInOrganizationFilter(transaction.dateValue, appliedDateFilter)),
    [orgTransactions, appliedDateFilter]
  );

  const orgSales = useMemo(
    () => filteredOrgTransactions
      .filter(transaction => transaction.status === 'Completed')
      .reduce((total, transaction) => total + Number(transaction.total ?? 0), 0),
    [filteredOrgTransactions]
  );

  const customerPeriodStats = useMemo(() => {
    const stats = new Map<string, { totalOrders: number; totalSpending: number }>();
    filteredOrgTransactions.forEach(transaction => {
      const customerId = transaction.customerId == null ? '' : String(transaction.customerId);
      const customerName = String(transaction.customer ?? '').trim().toLowerCase();
      const key = customerId ? 'id-' + customerId : customerName ? 'name-' + customerName : '';
      if (!key) return;
      const current = stats.get(key) ?? { totalOrders: 0, totalSpending: 0 };
      stats.set(key, {
        totalOrders: current.totalOrders + 1,
        totalSpending: current.totalSpending + (transaction.status === 'Completed' ? Number(transaction.total ?? 0) : 0),
      });
    });
    return stats;
  }, [filteredOrgTransactions]);

  const filteredOrgCustomers = useMemo(
    () => orgCustomers.map(customer => {
      const customerId = customer.sourceCustomerId == null ? '' : String(customer.sourceCustomerId);
      const customerName = String(customer.name ?? '').trim().toLowerCase();
      const key = customerId ? 'id-' + customerId : customerName ? 'name-' + customerName : '';
      const stats = customerPeriodStats.get(key);
      return {
        ...customer,
        totalOrders: stats?.totalOrders ?? 0,
        totalSpending: stats?.totalSpending ?? 0,
      };
    }),
    [orgCustomers, customerPeriodStats]
  );

  const filteredMonthlyData = useMemo(() => {
    const today = new Date();
    const firstYear = appliedDateFilter.year === 'all' ? 2023 : Number(appliedDateFilter.year);
    const rows: Array<{ key: string; month: string; sales: number }> = [];
    const rowsByKey = new Map<string, { key: string; month: string; sales: number }>();

    if (appliedDateFilter.startDate && appliedDateFilter.endDate) {
      const rangeStart = new Date(`${appliedDateFilter.startDate}T00:00:00`);
      const rangeEnd = new Date(`${appliedDateFilter.endDate}T00:00:00`);
      const cursor = new Date(rangeStart.getFullYear(), rangeStart.getMonth(), 1);
      const lastMonth = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), 1);
      while (cursor <= lastMonth) {
        const year = cursor.getFullYear();
        const month = cursor.getMonth() + 1;
        const key = `${year}-${String(month).padStart(2, '0')}`;
        const row = {
          key,
          month: new Date(year, month - 1, 1).toLocaleDateString('en-US', { month: 'short', year: '2-digit' }),
          sales: 0,
        };
        rows.push(row);
        rowsByKey.set(key, row);
        cursor.setMonth(cursor.getMonth() + 1);
      }
    } else {
      for (let year = firstYear; year <= today.getFullYear(); year += 1) {
        for (let month = 1; month <= 12; month += 1) {
          const monthStart = new Date(year, month - 1, 1);
          if (monthStart > today) continue;
          if (!isMonthInOrganizationPeriod(month, appliedDateFilter.period)) continue;
          const key = `${year}-${String(month).padStart(2, '0')}`;
          const row = {
            key,
            month: new Date(year, month - 1, 1).toLocaleDateString('en-US', { month: 'short', year: '2-digit' }),
            sales: 0,
          };
          rows.push(row);
          rowsByKey.set(key, row);
        }
      }
    }

    filteredOrgTransactions
      .filter(transaction => transaction.status === 'Completed' && transaction.dateValue)
      .forEach(transaction => {
        const date = new Date(transaction.dateValue);
        const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
        const row = rowsByKey.get(key);
        if (row) row.sales += Number(transaction.total ?? 0);
      });

    return rows.map(({ month, sales }) => ({ month, sales }));
  }, [filteredOrgTransactions, appliedDateFilter]);

  const customDateRangeActive = Boolean(appliedDateFilter.startDate && appliedDateFilter.endDate);
  const activeDateFilterLabels = [
    appliedDateFilter.year !== 'all' ? appliedDateFilter.year : '',
    appliedDateFilter.period !== 'all'
      ? ({ q1: 'Q1', q2: 'Q2', q3: 'Q3', q4: 'Q4', h1: 'First Half', h2: 'Second Half' } as Record<string, string>)[appliedDateFilter.period]
      : '',
  ].filter(Boolean);
  const dateRangeLabel = customDateRangeActive
    ? `${formatFilterDate(appliedDateFilter.startDate)} – ${formatFilterDate(appliedDateFilter.endDate)}`
    : activeDateFilterLabels.length ? activeDateFilterLabels.join(' · ') : `Jan 2023 – ${new Date().toLocaleDateString()}`;
  const activeDateFilterCount = customDateRangeActive ? 1 : activeDateFilterLabels.length;
  const draftDateRangeIncomplete = Boolean(draftDateFilter.startDate) !== Boolean(draftDateFilter.endDate);
  const draftDateRangeInvalid = Boolean(draftDateFilter.startDate && draftDateFilter.endDate && draftDateFilter.endDate < draftDateFilter.startDate);
  const filterToday = new Date();
  const todayDateInputValue = `${filterToday.getFullYear()}-${String(filterToday.getMonth() + 1).padStart(2, '0')}-${String(filterToday.getDate()).padStart(2, '0')}`;

  const [monthlyData, setMonthlyData] = useState<
  { month: string; sales: number }[]
>([]);

const [salesError, setSalesError] = useState<string | null>(null);


useEffect(() => {
  let isActive = true;

  const fetchProductsAndInventory = async () => {
    try {
      const [organizationResult, sourceOrganizationsResult] = await Promise.all([
        supabase
          .from('organizations')
          .select('id, organization_name, org_code, created_at, status, in_charge_external_user_id, in_charge_source')
          .eq('org_code', id)
          .single(),
        supabase
          .from('organizations')
          .select('id, org_code, in_charge_source, created_at'),
      ]);

      if (organizationResult.error) throw organizationResult.error;
      if (sourceOrganizationsResult.error) throw sourceOrganizationsResult.error;

      const organization = organizationResult.data;
      if (String(organization.status ?? 'Active').trim().toLowerCase() !== 'active') {
        if (isActive) {
          setOrganizationDetails(organization);
          setDbProducts([]);
          setDbInventory([]);
          setDbCustomers([]);
          setDbTransactions([]);
          setAssignedPersonnel([]);
          setMonthlyData([]);
          setDataError('This organization is inactive. Its operational data is hidden until it is reactivated.');
          setSalesError(null);
        }
        return;
      }

      const organizationDataSource = getAssignedExternalSourceForOrganization(
        organization,
        sourceOrganizationsResult.data ?? []
      );

      if (organizationDataSource) {
        // External organizations are read from the already-synchronized central
        // replica. This avoids downloading their full datasets from source functions.
        const [
          replicaProductsResult,
          replicaCustomersResult,
          replicaOrdersResult,
          replicaItemsResult,
          replicaStaffResult,
        ] = await Promise.all([
          supabase
            .from('central_products')
            .select('id, source_id, product_name, category, price, stock, status, reorder_level, source_updated_at, source_record')
            .eq('organization_id', organization.id)
            .eq('is_current', true),
          supabase
            .from('central_customers')
            .select('id, source_id, customer_name, email, status')
            .eq('organization_id', organization.id)
            .eq('is_current', true),
          supabase
            .from('central_orders')
            .select('id, source_id, transaction_number, customer_source_id, customer_name, contact_number, payment_method, status, total_amount, source_created_at, source_updated_at')
            .eq('organization_id', organization.id)
            .eq('is_current', true)
            .order('source_created_at', { ascending: false }),
          supabase
            .from('central_order_items')
            .select('id, order_source_id, product_name, quantity, source_record')
            .eq('organization_id', organization.id)
            .eq('is_current', true),
          supabase
            .from('central_staff')
            .select('source_id, full_name, role, status, source_record')
            .eq('organization_id', organization.id)
            .eq('is_current', true),
        ]);

        if (replicaProductsResult.error) throw replicaProductsResult.error;
        if (replicaCustomersResult.error) throw replicaCustomersResult.error;
        if (replicaOrdersResult.error) throw replicaOrdersResult.error;
        if (replicaItemsResult.error) throw replicaItemsResult.error;
        if (replicaStaffResult.error) throw replicaStaffResult.error;

        const replicaProducts = replicaProductsResult.data ?? [];
        const replicaCustomers = replicaCustomersResult.data ?? [];
        const replicaOrders = replicaOrdersResult.data ?? [];
        const replicaItems = replicaItemsResult.data ?? [];
        const replicaStaff = replicaStaffResult.data ?? [];

        const itemsByOrder = new Map<string, typeof replicaItems>();
        replicaItems.forEach(item => {
          const key = String(item.order_source_id);
          const rows = itemsByOrder.get(key) ?? [];
          rows.push(item);
          itemsByOrder.set(key, rows);
        });

        const contactByCustomerId = new Map<string, string>();
        const customerStats = new Map<string, { totalOrders: number; totalSpending: number }>();
        replicaOrders.forEach(order => {
          const customerId = order.customer_source_id == null ? '' : String(order.customer_source_id);
          if (!customerId) return;

          const contactNumber = order.contact_number?.trim();
          if (contactNumber && !contactByCustomerId.has(customerId)) {
            contactByCustomerId.set(customerId, contactNumber);
          }

          const current = customerStats.get(customerId) ?? { totalOrders: 0, totalSpending: 0 };
          customerStats.set(customerId, {
            totalOrders: current.totalOrders + 1,
            totalSpending: current.totalSpending +
              (normalizeExternalOrderStatus(order.status) === 'Completed' ? Number(order.total_amount ?? 0) : 0),
          });
        });

        const formattedCustomers = replicaCustomers.map(customer => {
          const customerId = String(customer.source_id);
          const status = (customer.status?.trim() || 'Active')
            .replace(/[_-]+/g, ' ')
            .replace(/\b\w/g, value => value.toUpperCase());
          const stats = customerStats.get(customerId);
          return {
            id: `${organization.org_code}-CUSTOMER-${customerId}`,
            sourceCustomerId: customerId,
            name: customer.customer_name?.trim() || 'Unnamed customer',
            contact: contactByCustomerId.get(customerId) ?? '—',
            email: customer.email?.trim() || '—',
            totalOrders: stats?.totalOrders ?? 0,
            totalSpending: stats?.totalSpending ?? 0,
            status,
          };
        });

        const formattedTransactions = replicaOrders.map(order => {
          const orderItems = itemsByOrder.get(String(order.source_id)) ?? [];
          const itemNames = [...new Set(orderItems
            .map(item => {
              const productName = item.product_name?.trim();
              const sourceRecord = item.source_record && typeof item.source_record === 'object'
                ? item.source_record as Record<string, unknown>
                : {};
              const variantLabel = typeof sourceRecord.variant_label === 'string'
                ? sourceRecord.variant_label.trim()
                : '';
              return productName && variantLabel ? `${productName} (${variantLabel})` : productName;
            })
            .filter((name): name is string => Boolean(name)))];
          const quantity = orderItems.reduce(
            (total, item) => total + Math.max(0, Number(item.quantity ?? 0)),
            0
          );
          const dateValue = order.source_created_at ?? order.source_updated_at ?? null;
          const status = normalizeExternalOrderStatus(order.status);
          return {
            id: order.transaction_number?.trim() || `${organization.org_code}-${order.source_id}`,
            customerId: order.customer_source_id ?? null,
            customer: order.customer_name?.trim() || 'Guest customer',
            product: itemNames.join(', ') || (orderItems.length ? `${orderItems.length} order item(s)` : 'Order items'),
            qty: quantity || orderItems.length,
            total: Number(order.total_amount ?? 0),
            payment: order.payment_method?.trim() || '—',
            dateValue,
            date: dateValue ? new Date(dateValue).toLocaleDateString() : '—',
            status,
          };
        });

        const monthlySales = new Map<string, number>();
        formattedTransactions.forEach(transaction => {
          if (transaction.status !== 'Completed' || !transaction.dateValue) return;
          const date = new Date(transaction.dateValue);
          if (Number.isNaN(date.getTime())) return;
          const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
          monthlySales.set(key, (monthlySales.get(key) ?? 0) + transaction.total);
        });
        const formattedMonthlyData = [...monthlySales.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([month, sales]) => ({
            month: new Date(`${month}-01T00:00:00`).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
            sales,
          }));

        const formattedProducts = replicaProducts.map(product => {
          const sourceRecord = product.source_record && typeof product.source_record === 'object'
            ? product.source_record as Record<string, unknown>
            : {};
          const isArchived = sourceRecord.archived === true || sourceRecord.is_archived === true;
          const status = isArchived
            ? 'Archived'
            : (product.status ?? 'active')
                .replace(/[_-]+/g, ' ')
                .replace(/\b\w/g, value => value.toUpperCase());

          return {
            id: `${organization.org_code}-${product.source_id}`,
            name: product.product_name,
            category: product.category?.trim() || 'Uncategorized',
            price: Number(product.price ?? 0),
            stock: Number(product.stock ?? 0),
            status,
          };
        });

        const formattedInventory = replicaProducts.map(product => ({
          product: product.product_name,
          currentStock: Number(product.stock ?? 0),
          reorderLevel: Number(product.reorder_level ?? 30),
          lastUpdated: product.source_updated_at
            ? new Date(product.source_updated_at).toLocaleDateString()
            : '—',
        }));

        let assignedPersonnelForDetails: { id: string; full_name: string; role: string }[] = [];
        const assignedExternalUserId = organization.in_charge_external_user_id;
        if (assignedExternalUserId != null) {
          const selectedId = String(assignedExternalUserId);
          const selectedAdmin = replicaStaff.find(person => {
            const sourceRecord = person.source_record && typeof person.source_record === 'object'
              ? person.source_record as Record<string, unknown>
              : {};
            const jobTitle = typeof sourceRecord.job_title === 'string' ? sourceRecord.job_title : null;
            return (
              String(person.source_id) === selectedId &&
              person.status?.trim().toLowerCase() === 'active' &&
              isOrganizationAdminAccount(person.role, jobTitle)
            );
          });
          if (selectedAdmin) {
            assignedPersonnelForDetails = [{
              id: String(selectedAdmin.source_id),
              full_name: selectedAdmin.full_name?.trim() || 'Organization Admin',
              role: 'Organization Admin',
            }];
          }
        }

        if (isActive) {
          setOrganizationDetails(organization);
          setDbProducts(formattedProducts);
          setDbInventory(formattedInventory);
          setDbCustomers(formattedCustomers);
          setDbTransactions(formattedTransactions);
          setMonthlyData(formattedMonthlyData);
          setAssignedPersonnel(assignedPersonnelForDetails);
          setDataError(null);
          setSalesError(null);
        }
        return;
      }

      // Organizations managed directly in the central database keep using
      // their existing central products, inventory, customers, and orders.
      const [
        productsResult,
        inventoryResult,
        customersResult,
        ordersResult,
      ] = await Promise.all([
        supabase
          .from('products')
          .select('id, product_name, price, category, status')
          .eq('organization_id', organization.id),
        supabase
          .from('inventory')
          .select('id, product_id, quantity, reorder_level, updated_at')
          .eq('organization_id', organization.id),
        supabase
          .from('customers')
          .select('id, customer_name, contact, email, status')
          .eq('organization_id', organization.id),
        supabase
          .from('orders')
          .select(`
            id,
            transaction_number,
            customer_id,
            product_id,
            quantity,
            total_amount,
            payment_method,
            order_date,
            status
          `)
          .eq('organization_id', organization.id)
          .order('order_date', { ascending: false }),
      ]);

      if (productsResult.error) throw productsResult.error;
      if (inventoryResult.error) throw inventoryResult.error;
      if (customersResult.error) throw customersResult.error;
      if (ordersResult.error) throw ordersResult.error;

      const productRows = productsResult.data ?? [];
      const inventoryRows = inventoryResult.data ?? [];
      const customerRows = customersResult.data ?? [];
      const orderRows = ordersResult.data ?? [];

      const customerOrderStats = new Map<
        string,
        { totalOrders: number; totalSpending: number }
      >();

      orderRows.forEach(order => {
        if (!order.customer_id) return;
        const current = customerOrderStats.get(order.customer_id) ?? {
          totalOrders: 0,
          totalSpending: 0,
        };
        customerOrderStats.set(order.customer_id, {
          totalOrders: current.totalOrders + 1,
          totalSpending:
            current.totalSpending +
            (order.status === 'Completed' ? Number(order.total_amount ?? 0) : 0),
        });
      });

      const formattedCustomers = customerRows.map(customer => {
        const stats = customerOrderStats.get(customer.id);
        return {
          id: customer.id,
          sourceCustomerId: String(customer.id),
          name: customer.customer_name,
          contact: customer.contact ?? '—',
          email: customer.email ?? '—',
          totalOrders: stats?.totalOrders ?? 0,
          totalSpending: stats?.totalSpending ?? 0,
          status: customer.status ?? 'Active',
        };
      });

      const stockByProduct = new Map(
        inventoryRows.map(item => [item.product_id, item.quantity])
      );
      const productNames = new Map(
        productRows.map(product => [product.id, product.product_name])
      );
      const customerNames = new Map(
        customerRows.map(customer => [customer.id, customer.customer_name])
      );

      const formattedTransactions = orderRows.map(order => ({
        id: order.transaction_number ?? order.id,
        customerId: order.customer_id ?? null,
        customer: customerNames.get(order.customer_id ?? '') ?? 'Unknown Customer',
        product: productNames.get(order.product_id) ?? 'Unknown Product',
        qty: Number(order.quantity ?? 0),
        total: Number(order.total_amount ?? 0),
        payment: order.payment_method ?? '—',
        dateValue: order.order_date,
        date: order.order_date
          ? new Date(order.order_date).toLocaleDateString()
          : '—',
        status: order.status ?? 'Unknown',
      }));

      const monthlySalesMap = new Map<string, number>();
      orderRows
        .filter(order => order.status === 'Completed' && order.order_date)
        .forEach(order => {
          const date = new Date(order.order_date);
          const monthKey = `${date.getFullYear()}-${String(
            date.getMonth() + 1
          ).padStart(2, '0')}`;
          monthlySalesMap.set(
            monthKey,
            (monthlySalesMap.get(monthKey) ?? 0) + Number(order.total_amount ?? 0)
          );
        });

      const formattedMonthlyData = [...monthlySalesMap.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, sales]) => ({
          month: new Date(`${month}-01T00:00:00`).toLocaleDateString(
            'en-US',
            { month: 'short', year: 'numeric' }
          ),
          sales,
        }));

      const formattedProducts = productRows.map(product => {
        const stock = Number(stockByProduct.get(product.id) ?? 0);
        return {
          id: product.id,
          name: product.product_name,
          category: product.category ?? 'Uncategorized',
          price: Number(product.price ?? 0),
          stock,
          status: product.status ?? 'Active',
        };
      });

      const formattedInventory = inventoryRows.map(item => ({
        product: productNames.get(item.product_id) ?? 'Unknown Product',
        currentStock: Number(item.quantity ?? 0),
        reorderLevel: Number(item.reorder_level ?? 30),
        lastUpdated: item.updated_at
          ? new Date(item.updated_at).toLocaleDateString()
          : '—',
      }));

      if (isActive) {
        setOrganizationDetails(organization);
        setDbProducts(formattedProducts);
        setDbInventory(formattedInventory);
        setDbCustomers(formattedCustomers);
        setDbTransactions(formattedTransactions);
        setMonthlyData(formattedMonthlyData);
        setAssignedPersonnel([]);
        setDataError(null);
        setSalesError(null);
      }
    } catch (error) {
      console.error('Products and inventory loading error:', error);

      if (isActive) {
        setDataError(
          error instanceof Error
            ? error.message
            : 'Unable to load products and inventory.'
        );
      }
    }
  };

  fetchProductsAndInventory();

  return () => {
    isActive = false;
  };
}, [id]);

  return (
    <div className="space-y-6 animate-fadeIn">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <button
            onClick={() => setScreen('org-management')}
            className="p-2 rounded-xl transition-all hover:bg-white/10"
            style={{ color: '#64748B' }}
          >
            <ArrowLeft size={18} />
          </button>
          <div className="flex items-center gap-4">
            <div
              className="w-12 h-12 rounded-xl flex items-center justify-center font-black text-xl"
              style={{ background: `${meta.colorHex}18`, color: meta.colorHex, fontFamily: 'JetBrains Mono', fontSize: 14 }}
            >
              {id}
            </div>
            <div>
              <div style={{ fontFamily: 'Outfit', fontSize: 20, fontWeight: 700, color: '#0F172A' }}>
                {organizationDetails?.organization_name ?? meta.name}
              </div>
              <div style={{ fontFamily: 'Inter', fontSize: 12.5, color: '#64748B' }}>
                In-charge: {assignedPersonnel.length ? assignedPersonnel.map((person) => person.full_name).join(' · ') : 'No personnel assigned'} · Status: <span style={{ color: organizationDetails?.status === 'Inactive' ? '#EF4444' : '#22C55E' }}>{organizationDetails?.status ?? 'Loading...'}</span>
              </div>
            </div>
          </div>
        </div>

        <div className="relative">
          <button
            type="button"
            onClick={() => setIsDateFilterOpen(open => !open)}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-sm transition hover:border-blue-300 hover:text-blue-700"
          >
            <CalendarDays size={16} />
            <Filter size={15} />
            Filter
            {activeDateFilterCount > 0 && (
              <span className="ml-1 rounded-full bg-blue-100 px-2 py-0.5 text-xs font-bold text-blue-700">{activeDateFilterCount}</span>
            )}
          </button>
          {isDateFilterOpen && (
            <div className="absolute right-0 top-full z-40 mt-2 w-[min(90vw,560px)] rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
              <div className="mb-4 flex items-start justify-between gap-3">
                <div>
                  <h3 style={{ fontFamily: 'Outfit', fontSize: 16, fontWeight: 700, color: '#1E293B', margin: 0 }}>Filter Organization Data</h3>
                  <p style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginTop: 3 }}>Select a custom date range or use the quick filters for sales, transactions, and customer activity.</p>
                </div>
                <button type="button" onClick={() => setIsDateFilterOpen(false)} className="rounded-md px-2 py-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Close date filters">×</button>
              </div>
              <div className="mb-4 rounded-lg border border-slate-100 bg-slate-50 p-3">
              <div className="mb-2">
                <h4 className="text-xs font-bold text-slate-700">Custom Date Range</h4>
                <p className="mt-1 text-xs text-slate-500">Choose a starting date and ending date. The ending date is included. A custom range takes priority over the Year and Quarter / Half-year quick filters.</p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold text-slate-600">From Date</span>
                  <input type="date" min="2023-01-01" max={todayDateInputValue} value={draftDateFilter.startDate} onChange={event => setDraftDateFilter(current => ({ ...current, startDate: event.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700" aria-label="Organization Details filter starting date" />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold text-slate-600">To Date</span>
                  <input type="date" min={draftDateFilter.startDate || '2023-01-01'} max={todayDateInputValue} value={draftDateFilter.endDate} onChange={event => setDraftDateFilter(current => ({ ...current, endDate: event.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700" aria-label="Organization Details filter ending date" />
                </label>
              </div>
              {draftDateRangeIncomplete && <p className="mt-2 text-xs text-amber-700">Please select both a From Date and a To Date.</p>}
              {draftDateRangeInvalid && <p className="mt-2 text-xs text-red-600">The To Date cannot be earlier than the From Date.</p>}
            </div>
            <div className="mb-2 text-xs font-bold text-slate-700">Quick Filters</div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold text-slate-600">Year</span>
                  <select value={draftDateFilter.year} onChange={event => setDraftDateFilter(current => ({ ...current, year: event.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700">
                    <option value="all">All years (2023–present)</option>
                    {Array.from({ length: new Date().getFullYear() - 2022 }, (_, index) => 2023 + index).map(year => <option key={year} value={year}>{year}</option>)}
                  </select>
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold text-slate-600">Quarter / Half-year</span>
                  <select value={draftDateFilter.period} onChange={event => setDraftDateFilter(current => ({ ...current, period: event.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700">
                    <option value="all">All quarters / halves</option>
                    <option value="q1">Quarter 1 (Jan–Mar)</option>
                    <option value="q2">Quarter 2 (Apr–Jun)</option>
                    <option value="q3">Quarter 3 (Jul–Sep)</option>
                    <option value="q4">Quarter 4 (Oct–Dec)</option>
                    <option value="h1">First Half (Jan–Jun)</option>
                    <option value="h2">Second Half (Jul–Dec)</option>
                  </select>
                </label>
              </div>
              <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
                <button type="button" onClick={() => { setDraftDateFilter(DEFAULT_ORGANIZATION_DATE_FILTER); setAppliedDateFilter(DEFAULT_ORGANIZATION_DATE_FILTER); setIsDateFilterOpen(false); }} className="rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100">Reset to Jan 2023–Today</button>
                <button type="button" disabled={draftDateRangeIncomplete || draftDateRangeInvalid} onClick={() => { setAppliedDateFilter(draftDateFilter); setIsDateFilterOpen(false); }} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">Apply Filter</button>
              </div>
            </div>
          )}
          <p className="mt-1 text-right text-xs text-slate-500">{dateRangeLabel}</p>
        </div>
      </div>

      {/* Stats row */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        {[
          { label: 'Products', val: orgProducts.length },
          { label: 'Registered Customers', val: orgCustomers.length },
          { label: 'Transactions (Selected Period)', val: filteredOrgTransactions.length },
          { label: 'Inventory Items', val: orgInventory.length },
          { label: 'Sales (Selected Period)', val: fmt(orgSales) },
        ].map(s => (
          <div key={s.label} className="rounded-xl p-4 text-center" style={{ background: '#FFFFFF', border: `1px solid ${meta.colorHex}20` }}>
            <div style={{ fontFamily: 'Outfit', fontSize: 22, fontWeight: 800, color: meta.colorHex }}>{s.val}</div>
            <div style={{ fontFamily: 'Inter', fontSize: 11.5, color: '#64748B', marginTop: 3 }}>{s.label}</div>
          </div>
        ))}
      </div>

      {/* Tabs */}
      <div className="flex gap-1 p-1 rounded-xl" style={{ background: '#F8FAFC', border: '1px solid #E2E8F0', width: 'fit-content' }}>
        {TABS.map(t => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className="px-4 py-2 rounded-lg text-sm font-semibold transition-all"
            style={{
              fontFamily: 'Inter',
              background: tab === t ? meta.colorHex + '18' : 'transparent',
              color: tab === t ? meta.colorHex : '#64748B',
              border: tab === t ? `1px solid ${meta.colorHex}35` : '1px solid transparent',
            }}
          >
            {t}
          </button>
        ))}
      </div>

      {/* Tab content */}
      {dataError && (
        <p style={{ color: '#EF4444', fontSize: 12 }}>
          Unable to load organization data: {dataError}
        </p>
      )}
      
      {tab === 'Overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <SectionCard>
            <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B', marginBottom: 16 }}>Monthly Sales Trend</h3>
              {salesError && (
                <p style={{ color: '#EF4444', fontSize: 12, marginBottom: 10 }}>
                  Unable to load sales: {salesError}
                </p>
              )}
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={filteredMonthlyData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
                <XAxis dataKey="month" tick={{ fill: '#64748B', fontSize: 11, fontFamily: 'Inter' }} axisLine={false} tickLine={false} />
                <YAxis tickFormatter={v => `₱${(v/1000).toFixed(0)}k`} tick={{ fill: '#64748B', fontSize: 10, fontFamily: 'Inter' }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{ background: '#FFFFFF', border: '1px solid #CBD5E1', borderRadius: 8, fontFamily: 'Inter', fontSize: 12 }}
                  formatter={(v: any) => [fmt(v), 'Sales']}
                />
                <Bar dataKey="sales" fill={meta.colorHex} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </SectionCard>

          <SectionCard>
            <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B', marginBottom: 16 }}>Organization Details</h3>
            <div className="space-y-4">
              {[
                { label: 'Organization ID', val: organizationDetails?.org_code ?? 'Loading...' },
                {
                  label: 'Organization Name',
                  val: organizationDetails?.organization_name ?? 'Loading...',
                },
                { label: 'In-Charge Personnel', val: assignedPersonnel.length ? assignedPersonnel.map((person) => person.full_name).join(', ') : 'No personnel assigned' },
                {
                  label: 'Date Established',
                  val: organizationDetails?.created_at
                    ? new Date(organizationDetails.created_at).toLocaleDateString('en-US', {
                        year: 'numeric',
                        month: 'long',
                        day: 'numeric',
                      })
                    : 'Loading...',
                },
                { label: 'Operating Status', val: organizationDetails?.status ?? 'Loading...' },
                { label: 'Completed Sales (Selected Period)', val: fmt(orgSales) },
              ].map(item => (
                <div key={item.label} className="flex items-center justify-between py-2.5" style={{ borderBottom: '1px solid #F1F5F9' }}>
                  <span style={{ fontFamily: 'Inter', fontSize: 13, color: '#64748B' }}>{item.label}</span>
                  <span style={{ fontFamily: 'Inter', fontSize: 13, fontWeight: 600, color: '#1E293B' }}>{item.val}</span>
                </div>
              ))}
            </div>
          </SectionCard>
        </div>
      )}

      {tab === 'Products' && (
        <TableWrapper>
          <table>
            <thead><tr><Th>Product ID</Th><Th>Name</Th><Th>Category</Th><Th right>Price</Th><Th right>Stock</Th><Th>Status</Th></tr></thead>
            <tbody>
              {dbProducts.map(p => (
                <Tr key={p.id}>
                  <Td mono><span style={{ color: meta.colorHex }}>{p.id}</span></Td>
                  <Td><span style={{ fontWeight: 600, color: '#1E293B' }}>{p.name}</span></Td>
                  <Td>{p.category}</Td>
                  <Td right mono>{fmt(p.price)}</Td>
                  <Td right mono>{p.stock}</Td>
                  <Td><StatusBadge status={p.status} /></Td>
                </Tr>
              ))}
            </tbody>
          </table>
        </TableWrapper>
      )}

      {tab === 'Customers' && (
        <TableWrapper>
          <table>
            <thead><tr><Th>Customer ID</Th><Th>Name</Th><Th>Contact</Th><Th>Email</Th><Th right>Orders</Th><Th right>Spending</Th><Th>Status</Th></tr></thead>
            <tbody>
              {filteredOrgCustomers.map(c => (
                <Tr key={c.id}>
                  <Td mono><span style={{ color: meta.colorHex }}>{c.id}</span></Td>
                  <Td><span style={{ fontWeight: 600, color: '#1E293B' }}>{c.name}</span></Td>
                  <Td mono>{c.contact}</Td>
                  <Td>{c.email}</Td>
                  <Td right mono>{c.totalOrders}</Td>
                  <Td right mono><span style={{ color: '#2563EB' }}>{fmt(c.totalSpending)}</span></Td>
                  <Td><StatusBadge status={c.status} /></Td>
                </Tr>
              ))}
            </tbody>
          </table>
        </TableWrapper>
      )}

      {tab === 'Transactions' && (
        <TableWrapper>
          <table>
            <thead><tr><Th>TXN ID</Th><Th>Customer</Th><Th>Product</Th><Th right>Qty</Th><Th right>Total</Th><Th>Payment</Th><Th>Date</Th><Th>Status</Th></tr></thead>
            <tbody>
              {filteredOrgTransactions.map(t => (
                <Tr key={t.id}>
                  <Td mono><span style={{ color: meta.colorHex }}>{t.id}</span></Td>
                  <Td>{t.customer}</Td>
                  <Td>{t.product}</Td>
                  <Td right mono>{t.qty}</Td>
                  <Td right mono><span style={{ color: '#2563EB' }}>{fmt(t.total)}</span></Td>
                  <Td>{t.payment}</Td>
                  <Td mono>{t.date}</Td>
                  <Td><StatusBadge status={t.status} /></Td>
                </Tr>
              ))}
            </tbody>
          </table>
        </TableWrapper>
      )}

      {tab === 'Inventory' && (
        <TableWrapper>
          <table>
            <thead><tr><Th>Product</Th><Th right>Current Stock</Th><Th right>Reorder Level</Th><Th>Stock Status</Th><Th>Last Updated</Th></tr></thead>
            <tbody>
              {dbInventory.map(i => {
                const status = i.currentStock === 0 ? 'Out of Stock' : i.currentStock <= i.reorderLevel ? 'Low Stock' : 'In Stock';
                return (
                  <Tr key={i.product}>
                    <Td><span style={{ fontWeight: 600, color: '#1E293B' }}>{i.product}</span></Td>
                    <Td right mono>{i.currentStock}</Td>
                    <Td right mono>{i.reorderLevel}</Td>
                    <Td><StatusBadge status={status} /></Td>
                    <Td mono>{i.lastUpdated}</Td>
                  </Tr>
                );
              })}
            </tbody>
          </table>
        </TableWrapper>
      )}
    </div>
  );
}
