import { Building2, Package, Users, ShoppingCart, TrendingUp, Warehouse, AlertTriangle, CalendarDays, Filter, Clock3 } from 'lucide-react';
import {
  LineChart, Line, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend
} from 'recharts';
import { StatCard, SectionCard, fmt } from '../components/ui';
import { getAssignedExternalSourceForOrganization, getExternalOrganizationIds, ORG_META, getActiveOrganizationIds } from '../data';
import type { OrgId } from '../data';
import { OrgBadge, StatusBadge } from '../components/ui';
import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';

function summarizeDriedSnacksItems(items: unknown) {
  let value = items;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { value = []; }
  }
  const rows: unknown[] = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : [];
  const names = rows.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    const nested = row.product && typeof row.product === 'object' ? row.product as Record<string, unknown> : {};
    const name = row.product_name ?? row.productName ?? row.name ?? row.title ?? nested.product_name ?? nested.name;
    return typeof name === 'string' && name.trim() ? [name.trim()] : [];
  });
  return names.length ? [...new Set(names)].slice(0, 3).join(', ') : rows.length ? `${rows.length} order item${rows.length === 1 ? '' : 's'}` : 'Order items';
}


function isOrganizationAdmin(role?: string | null, jobTitle?: string | null) {
  const normalizedRole = (role ?? '').trim().toLowerCase().replace(/[ -]+/g, '_');
  const normalizedTitle = (jobTitle ?? '').trim().toLowerCase();
  return ['admin', 'organization_admin', 'org_admin', 'owner'].includes(normalizedRole) ||
    /\\b(admin|administrator|owner)\\b/.test(normalizedTitle);
}

function getOrgMeta(orgCode: string, organizationName?: string) {
  return ORG_META[orgCode as OrgId] ?? {
    name: organizationName ?? orgCode,
    shortName: organizationName ?? orgCode,
    colorHex: '#64748B',
    inCharge: [],
    color: 'org-default',
  };
}

type ChartDateFilter = {
  year: string;
  period: string;
  startDate: string;
  endDate: string;
};

const DEFAULT_CHART_DATE_FILTER: ChartDateFilter = {
  year: 'all',
  period: 'all',
  startDate: '',
  endDate: '',
};

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function isMonthInSelectedPeriod(month: number, period: string) {
  const quarter = Math.floor((month - 1) / 3) + 1;
  if (period === 'q1' || period === 'q2' || period === 'q3' || period === 'q4') {
    return quarter === Number(period.slice(1));
  }
  if (period === 'h1') return month <= 6;
  if (period === 'h2') return month >= 7;
  return true;
}

function isDateInChartFilter(dateValue: string | null | undefined, filter: ChartDateFilter) {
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
  return (filter.year === 'all' || year === Number(filter.year)) && isMonthInSelectedPeriod(month, filter.period);
}

function formatFilterDate(value: string) {
  return new Date(`${value}T00:00:00`).toLocaleDateString();
}

function isCancelledOrderStatus(status: string | null | undefined) {
  const value = (status ?? '').trim().toLowerCase().replace(/[_-]+/g, ' ');
  return ['cancelled', 'canceled', 'void', 'rejected'].includes(value);
}

export default function Dashboard() {
  const [adminName, setAdminName] = useState('Super Admin');

  const [dashboardData, setDashboardData] = useState({
    organizations: 0,
    totalProducts: 0,
    totalCustomers: 0,
    totalOrders: 0,
    totalSales: 0,
    totalOrderValue: 0,
    pendingShippedValue: 0,
    totalInventory: 0,
    lowStock: 0,
  });

  const [organizationSummaries, setOrganizationSummaries] = useState<
  Array<{
    id: string;
    orgId: OrgId;
    name: string;
    sales: number;
    orders: number;
    products: number;
    customers: number;
    inCharge: string[];
  }>
>([]);

const [recentTransactions, setRecentTransactions] = useState<any[]>([]);
const [allOrders, setAllOrders] = useState<any[]>([]);
const [isDateFilterOpen, setIsDateFilterOpen] = useState(false);
const [draftDateFilter, setDraftDateFilter] = useState<ChartDateFilter>(DEFAULT_CHART_DATE_FILTER);
const [appliedDateFilter, setAppliedDateFilter] = useState<ChartDateFilter>(DEFAULT_CHART_DATE_FILTER);

  

useEffect(() => {
  let dashboardFetchInProgress = false;
  let dashboardRefreshQueued = false;

  const fetchDashboardData = async () => {
    if (dashboardFetchInProgress) {
      dashboardRefreshQueued = true;
      return;
    }
    dashboardFetchInProgress = true;

    try {
      const [
        organizationsResult,
        productsResult,
        customersResult,
        ordersResult,
        inventoryResult,
        replicaProductsResult,
        replicaCustomersResult,
        replicaOrdersResult,
        replicaStaffResult,
        usersResult,
        authUserResult,
      ] = await Promise.all([
        supabase.from('organizations').select('id, organization_name, org_code, status, created_at, in_charge_external_user_id, in_charge_source'),
        supabase.from('products').select('id, organization_id, product_name'),
        supabase.from('customers').select('id, organization_id, customer_name'),
        supabase.from('orders').select('id, organization_id, customer_id, product_id, transaction_number, quantity, total_amount, payment_method, order_date, status'),
        supabase.from('inventory').select('product_id, quantity, reorder_level'),
        supabase.from('central_products').select('id, organization_id, source_id, product_name, category, price, stock, status, reorder_level').eq('is_current', true),
        supabase.from('central_customers').select('id, organization_id, source_id, customer_name, status').eq('is_current', true),
        supabase.from('central_orders').select('id, organization_id, source_id, transaction_number, customer_source_id, customer_name, status, total_amount, payment_method, source_created_at, source_updated_at').eq('is_current', true),
        supabase.from('central_staff').select('id, organization_id, source_id, full_name, role, status').eq('is_current', true),
        supabase.from('user_accounts').select('id, organization_id, full_name, role'),
        supabase.auth.getUser(),
      ]);

      if (
        organizationsResult.error ||
        productsResult.error ||
        customersResult.error ||
        ordersResult.error ||
        inventoryResult.error ||
        usersResult.error
      ) {
        console.error('Dashboard data error:', {
          organizations: organizationsResult.error,
          products: productsResult.error,
          customers: customersResult.error,
          orders: ordersResult.error,
          inventory: inventoryResult.error,
          users: usersResult.error,
        });
        return;
      }

      const organizations = organizationsResult.data ?? [];
      const activeOrganizationIds = getActiveOrganizationIds(organizations);
      const activeOrganizations = organizations.filter(org => activeOrganizationIds.has(org.id));
      const externalOrganizationIds = getExternalOrganizationIds(organizations);

      const centralProducts = (productsResult.data ?? []).filter(product =>
        activeOrganizationIds.has(product.organization_id) &&
        !externalOrganizationIds.has(product.organization_id)
      );
      const centralCustomers = (customersResult.data ?? []).filter(customer =>
        activeOrganizationIds.has(customer.organization_id) &&
        !externalOrganizationIds.has(customer.organization_id)
      );
      const centralOrders = (ordersResult.data ?? []).filter(order =>
        activeOrganizationIds.has(order.organization_id) &&
        !externalOrganizationIds.has(order.organization_id)
      );
      const centralInventory = (inventoryResult.data ?? []).filter(item =>
        centralProducts.some(product => product.id === item.product_id)
      );

      const replicaProducts = (replicaProductsResult.data ?? []).filter(product =>
        activeOrganizationIds.has(product.organization_id) &&
        externalOrganizationIds.has(product.organization_id)
      );
      const replicaCustomers = (replicaCustomersResult.data ?? []).filter(customer =>
        activeOrganizationIds.has(customer.organization_id) &&
        externalOrganizationIds.has(customer.organization_id)
      );
      const replicaOrders = (replicaOrdersResult.data ?? []).filter(order =>
        activeOrganizationIds.has(order.organization_id) &&
        externalOrganizationIds.has(order.organization_id)
      );
      const replicaStaff = (replicaStaffResult.data ?? []).filter(staff =>
        activeOrganizationIds.has(staff.organization_id) &&
        externalOrganizationIds.has(staff.organization_id)
      );

      if (
        replicaProductsResult.error ||
        replicaCustomersResult.error ||
        replicaOrdersResult.error ||
        replicaStaffResult.error
      ) {
        console.error('Centralized organization replica data unavailable:', {
          products: replicaProductsResult.error,
          customers: replicaCustomersResult.error,
          orders: replicaOrdersResult.error,
          staff: replicaStaffResult.error,
        });
      }

      const centralUsers = usersResult.data ?? [];
      const signedInUser = authUserResult.data.user;
      const currentAdmin = centralUsers.find(user => user.id === signedInUser?.id);
      const profileName = currentAdmin?.full_name?.trim();
      const metadataName = signedInUser?.user_metadata?.full_name;
      setAdminName(
        profileName ||
        (typeof metadataName === 'string' && metadataName.trim() ? metadataName.trim() : '') ||
        signedInUser?.email?.split('@')[0] ||
        'Super Admin'
      );

      const normalizedStatus = (status: string | null | undefined) =>
        (status ?? '').trim().toLowerCase().replace(/[_-]+/g, ' ');

      const completed = (status: string | null | undefined) =>
        ['completed', 'complete', 'delivered', 'fulfilled', 'paid'].includes(normalizedStatus(status));

      const cancelled = (status: string | null | undefined) =>
        ['cancelled', 'canceled', 'void', 'rejected'].includes(normalizedStatus(status));

      const organizationById = new Map(organizations.map(org => [org.id, org]));
      const externalOrders = replicaOrders.map(order => {
        const organization = organizationById.get(order.organization_id);
        const orgCode = organization?.org_code ?? '—';
        return {
          id: `${orgCode}-${order.source_id}`,
          orgId: orgCode,
          date: order.source_created_at ?? order.source_updated_at ?? new Date(0).toISOString(),
          customer: order.customer_name?.trim() || 'Guest customer',
          product: 'Order items',
          status: order.status ?? 'Pending',
          total: Number(order.total_amount ?? 0),
          completed: completed(order.status),
          transactionId: order.transaction_number?.trim() || `${orgCode}-${order.source_id}`,
          externalOrganizationId: order.organization_id,
          externalSourceOrderId: order.source_id,
        };
      });

      const combinedOrders = [
        ...centralOrders.map(order => ({
          id: order.id,
          orgId: organizationById.get(order.organization_id)?.org_code ?? '—',
          date: order.order_date,
          customer: centralCustomers.find(customer => customer.id === order.customer_id)?.customer_name ?? 'Unknown Customer',
          product: centralProducts.find(product => product.id === order.product_id)?.product_name ?? 'Unknown Product',
          status: order.status ?? 'Pending',
          total: Number(order.total_amount ?? 0),
          completed: completed(order.status),
          transactionId: order.transaction_number ?? order.id,
          externalOrganizationId: null as string | null,
          externalSourceOrderId: null as string | null,
        })),
        ...externalOrders,
      ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

      // The Dashboard only displays product names for its six recent transactions.
      // Fetch those order items only instead of downloading every historical item.
      const recentExternalOrders = combinedOrders.slice(0, 6).filter(order =>
        order.externalOrganizationId && order.externalSourceOrderId
      );
      if (recentExternalOrders.length > 0) {
        const recentOrganizationIds = [...new Set(recentExternalOrders.map(order => order.externalOrganizationId!))];
        const recentSourceOrderIds = [...new Set(recentExternalOrders.map(order => order.externalSourceOrderId!))];
        const recentItemsResult = await supabase
          .from('central_order_items')
          .select('organization_id, order_source_id, product_name, source_record')
          .eq('is_current', true)
          .in('organization_id', recentOrganizationIds)
          .in('order_source_id', recentSourceOrderIds);

        if (recentItemsResult.error) {
          console.warn('Recent centralized order items could not be loaded:', recentItemsResult.error.message);
        } else {
          const itemsByOrder = new Map<string, any[]>();
          (recentItemsResult.data ?? []).forEach(item => {
            const key = `${item.organization_id}:${item.order_source_id}`;
            const rows = itemsByOrder.get(key) ?? [];
            rows.push(item);
            itemsByOrder.set(key, rows);
          });

          recentExternalOrders.forEach(order => {
            const key = `${order.externalOrganizationId}:${order.externalSourceOrderId}`;
            const itemRows = (itemsByOrder.get(key) ?? []).map(item => {
              const sourceRecord = item.source_record && typeof item.source_record === 'object'
                ? item.source_record as Record<string, unknown>
                : {};
              const variantLabel = typeof sourceRecord.variant_label === 'string'
                ? sourceRecord.variant_label.trim()
                : '';
              const productName = item.product_name?.trim() || '';
              return {
                product_name: productName && variantLabel
                  ? `${productName} (${variantLabel})`
                  : productName,
              };
            });
            order.product = summarizeDriedSnacksItems(itemRows);
          });
        }
      }

      setAllOrders(combinedOrders);
      setRecentTransactions(combinedOrders.slice(0, 6).map(order => ({
        id: order.transactionId,
        org: order.orgId,
        customer: order.customer,
        product: order.product,
        status: order.status,
        total: order.total,
      })));

      const summaries = activeOrganizations
        .filter(org => org.org_code)
        .map(org => {
          const dataSource = getAssignedExternalSourceForOrganization(org, organizations);
          const isExternalOrganization = Boolean(dataSource);
          const orgProducts = isExternalOrganization
            ? replicaProducts.filter(product => product.organization_id === org.id)
            : centralProducts.filter(product => product.organization_id === org.id);
          const orgOrders = combinedOrders.filter(order => order.orgId === org.org_code);
          const orgCustomers = isExternalOrganization
            ? replicaCustomers.filter(customer => customer.organization_id === org.id).length
            : centralCustomers.filter(customer => customer.organization_id === org.id).length;

          let inCharge: string[] = [];
          if (org.in_charge_external_user_id && isExternalOrganization) {
            const selectedId = String(org.in_charge_external_user_id);
            const assignedAdmin = replicaStaff.find(staff =>
              staff.organization_id === org.id &&
              String(staff.source_id) === selectedId &&
              staff.status?.trim().toLowerCase() === 'active' &&
              isOrganizationAdmin(staff.role)
            );
            if (assignedAdmin?.full_name?.trim()) inCharge = [assignedAdmin.full_name.trim()];
          } else if (!isExternalOrganization) {
            inCharge = centralUsers
              .filter(user => user.organization_id === org.id && user.role?.toLowerCase() !== 'super_admin')
              .map(user => user.full_name)
              .filter(Boolean);
          }

          return {
            id: org.id,
            orgId: org.org_code as OrgId,
            name: org.organization_name,
            sales: orgOrders.filter(order => order.completed).reduce((sum, order) => sum + order.total, 0),
            orders: orgOrders.length,
            products: orgProducts.length,
            customers: orgCustomers,
            inCharge,
          };
        });
      setOrganizationSummaries(summaries);

      const externalStock = replicaProducts.map(product => ({
        quantity: Number(product.stock ?? 0),
        reorder_level: Number(product.reorder_level ?? 30),
      }));
      const allStock = [
        ...centralInventory.map(item => ({
          quantity: Number(item.quantity ?? 0),
          reorder_level: Number(item.reorder_level ?? 30),
        })),
        ...externalStock,
      ];
      const customerCount = centralCustomers.length + replicaCustomers.length;

      setDashboardData({
        organizations: activeOrganizations.length,
        totalProducts: centralProducts.length + replicaProducts.length,
        totalCustomers: customerCount,
        totalOrders: combinedOrders.length,
        totalSales: combinedOrders.filter(order => order.completed).reduce((sum, order) => sum + order.total, 0),
        totalOrderValue: combinedOrders
          .filter(order => !cancelled(order.status))
          .reduce((sum, order) => sum + order.total, 0),
        pendingShippedValue: combinedOrders
          .filter(order => !order.completed && !cancelled(order.status))
          .reduce((sum, order) => sum + order.total, 0),
        totalInventory: allStock.reduce((sum, item) => sum + item.quantity, 0),
        lowStock: allStock.filter(item => item.quantity <= item.reorder_level).length,
      });
    } finally {
      dashboardFetchInProgress = false;
      if (dashboardRefreshQueued) {
        dashboardRefreshQueued = false;
        void fetchDashboardData();
      }
    }
  };

  const refreshDashboard = () => {
    void fetchDashboardData();
  };

  refreshDashboard();
  const refreshInterval = window.setInterval(refreshDashboard, 5 * 60 * 1000);
  const handleVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      refreshDashboard();
    }
  };

  // Refresh when the central sync completes. The five-minute timer is a fallback.
  const syncUpdateChannel = supabase
    .channel('dashboard-central-sync-updates')
    .on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'central_sync_logs',
      },
      (payload) => {
        const syncLog = payload.new as { dataset?: string; status?: string };
        if (
          syncLog.status === 'success' &&
          (syncLog.dataset === 'dried_snacks_all' || syncLog.dataset === 'beverages_all' || syncLog.dataset === 'dried_fish_all')
        ) {
          refreshDashboard();
        }
      },
    )
    .subscribe();

  document.addEventListener('visibilitychange', handleVisibilityChange);

  return () => {
    window.clearInterval(refreshInterval);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    void supabase.removeChannel(syncUpdateChannel);
  };
}, []);



  // A selected custom range takes priority over the existing year and quarter quick filters.
  const filteredChartOrders = useMemo(
    () => allOrders.filter(order => isDateInChartFilter(order.date, appliedDateFilter)),
    [allOrders, appliedDateFilter]
  );

  const monthlySales = useMemo(() => {
    const now = new Date();
    const rows: Array<Record<string, string | number>> = [];
    const rowsByMonth = new Map<string, Record<string, string | number>>();

    if (appliedDateFilter.startDate && appliedDateFilter.endDate) {
      const rangeStart = new Date(`${appliedDateFilter.startDate}T00:00:00`);
      const rangeEnd = new Date(`${appliedDateFilter.endDate}T00:00:00`);
      const cursor = new Date(rangeStart.getFullYear(), rangeStart.getMonth(), 1);
      const lastMonth = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), 1);
      while (cursor <= lastMonth) {
        const year = cursor.getFullYear();
        const month = cursor.getMonth() + 1;
        const key = `${year}-${String(month).padStart(2, '0')}`;
        const row: Record<string, string | number> = { month: `${MONTH_NAMES[month - 1].slice(0, 3)} '${String(year).slice(-2)}` };
        organizationSummaries.forEach(org => { row[org.orgId] = 0; });
        rows.push(row);
        rowsByMonth.set(key, row);
        cursor.setMonth(cursor.getMonth() + 1);
      }
    } else {
      for (let year = 2023; year <= now.getFullYear(); year += 1) {
        if (appliedDateFilter.year !== 'all' && year !== Number(appliedDateFilter.year)) continue;
        for (let month = 1; month <= 12; month += 1) {
          const monthStart = new Date(year, month - 1, 1);
          if (monthStart > now) continue;
          if (!isMonthInSelectedPeriod(month, appliedDateFilter.period)) continue;
          const key = `${year}-${String(month).padStart(2, '0')}`;
          const row: Record<string, string | number> = { month: `${MONTH_NAMES[month - 1].slice(0, 3)} '${String(year).slice(-2)}` };
          organizationSummaries.forEach(org => { row[org.orgId] = 0; });
          rows.push(row);
          rowsByMonth.set(key, row);
        }
      }
    }

    filteredChartOrders.filter(order => order.completed).forEach(order => {
      const date = new Date(order.date);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      const row = rowsByMonth.get(key);
      if (row && order.orgId && order.orgId !== '—') {
        row[order.orgId] = Number(row[order.orgId] ?? 0) + Number(order.total ?? 0);
      }
    });

    return rows;
  }, [filteredChartOrders, appliedDateFilter, organizationSummaries]);

  const chartOrganizationSales = useMemo(() => {
    const totals: Record<string, number> = {};
    filteredChartOrders.filter(order => order.completed).forEach(order => {
      totals[order.orgId] = (totals[order.orgId] ?? 0) + Number(order.total ?? 0);
    });

    return organizationSummaries.map(org => ({
      ...org,
      sales: totals[org.orgId] ?? 0,
    }));
  }, [filteredChartOrders, organizationSummaries]);

  const customDateRangeActive = Boolean(appliedDateFilter.startDate && appliedDateFilter.endDate);
  const activeDateFilterLabels = [
    appliedDateFilter.year !== 'all' ? appliedDateFilter.year : '',
    appliedDateFilter.period !== 'all'
      ? ({ q1: 'Q1', q2: 'Q2', q3: 'Q3', q4: 'Q4', h1: 'First Half', h2: 'Second Half' } as Record<string, string>)[appliedDateFilter.period]
      : '',
  ].filter(Boolean);
  const chartDateLabel = customDateRangeActive
    ? `${formatFilterDate(appliedDateFilter.startDate)} – ${formatFilterDate(appliedDateFilter.endDate)}`
    : activeDateFilterLabels.length ? activeDateFilterLabels.join(' · ') : `Jan 2023 – ${new Date().toLocaleDateString()}`;
  const activeDateFilterCount = customDateRangeActive ? 1 : activeDateFilterLabels.length;
  const draftDateRangeIncomplete = Boolean(draftDateFilter.startDate) !== Boolean(draftDateFilter.endDate);
  const draftDateRangeInvalid = Boolean(draftDateFilter.startDate && draftDateFilter.endDate && draftDateFilter.endDate < draftDateFilter.startDate);
  const filterToday = new Date();
  const todayDateInputValue = `${filterToday.getFullYear()}-${String(filterToday.getMonth() + 1).padStart(2, '0')}-${String(filterToday.getDate()).padStart(2, '0')}`;


  // Apply the selected date filter to every order-based KPI as well as both sales charts.
  // Catalog and inventory counts remain current snapshots because they are not sales-period measures.
  const totalSales = filteredChartOrders
    .filter(order => order.completed)
    .reduce((sum, order) => sum + Number(order.total ?? 0), 0);
  const totalOrderValue = filteredChartOrders
    .filter(order => !isCancelledOrderStatus(order.status))
    .reduce((sum, order) => sum + Number(order.total ?? 0), 0);
  const pendingShippedValue = filteredChartOrders
    .filter(order => !order.completed && !isCancelledOrderStatus(order.status))
    .reduce((sum, order) => sum + Number(order.total ?? 0), 0);
  const totalProducts = dashboardData.totalProducts;
  const totalCustomers = dashboardData.totalCustomers;
  const totalOrders = filteredChartOrders.length;
  const totalInventory = dashboardData.totalInventory;
  const lowStock = dashboardData.lowStock;

  return (
    <div className="space-y-7 animate-fadeIn">
      {/* Welcome banner */}
      <div
        className="rounded-xl p-6 flex items-center justify-between relative overflow-hidden"
        style={{ background: 'linear-gradient(135deg, #EFF6FF, #FFFFFF)', border: '1px solid rgba(37,99,235,0.15)' }}
      >
        <div className="absolute right-0 top-0 bottom-0 w-64 opacity-5" style={{
          backgroundImage: 'linear-gradient(rgba(37,99,235,0.8) 1px, transparent 1px), linear-gradient(90deg, rgba(37,99,235,0.8) 1px, transparent 1px)',
          backgroundSize: '32px 32px',
        }} />
        <div className="relative z-10">
          <p style={{ fontFamily: 'Inter', fontSize: 12, color: '#2563EB', letterSpacing: '0.1em', fontWeight: 600, textTransform: 'uppercase', marginBottom: 4 }}>
            Super Admin Control Center
          </p>
          <h2 style={{ fontFamily: 'Outfit', fontSize: 24, fontWeight: 700, color: '#0F172A', margin: 0 }}>
            Welcome back, {adminName}! 👋
          </h2>
          <p style={{ fontFamily: 'Inter', fontSize: 13.5, color: '#64748B', marginTop: 6 }}>
            Monitoring 3 organizations · Connected to Supabase
          </p>
        </div>
        <div className="hidden md:flex flex-col items-end gap-1 relative z-10">
          <div style={{ fontFamily: 'Outfit', fontSize: 32, fontWeight: 800, color: '#2563EB' }}>{fmt(totalSales)}</div>
          <div style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B' }}>Total Drymunch Completed Sales</div>
        </div>
      </div>

      {/* KPI Cards */}
      <div>
        <h3 style={{ fontFamily: 'Outfit', fontSize: 14, fontWeight: 600, color: '#64748B', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 6 }}>
          Centralized Overview
        </h3>
        <p style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginBottom: 14 }}>
          Order totals follow the selected date filter. Product, customer, and inventory figures show current totals.
        </p>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
          <StatCard label="Organizations" value={dashboardData.organizations} icon={<Building2 size={16} />} color="#2563EB" />
          <StatCard label="Total Products" value={totalProducts} icon={<Package size={16} />} color="#3B82F6" />
          <StatCard label="Total Customers" value={totalCustomers.toLocaleString()} icon={<Users size={16} />} color="#22C55E" />
          <StatCard label="Total Orders" value={totalOrders.toLocaleString()} icon={<ShoppingCart size={16} />} color="#8B5CF6" />
          <StatCard label="Total Inventory" value={totalInventory.toLocaleString()} sub="units" icon={<Warehouse size={16} />} color="#06B6D4" />
          <StatCard label="Low Stock" value={lowStock} sub="products" icon={<AlertTriangle size={16} />} color="#EF4444" />
        </div>
      </div>

      {/* Sales value breakdown */}
      <div>
        <h3 style={{ fontFamily: 'Outfit', fontSize: 14, fontWeight: 600, color: '#64748B', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 6 }}>
          Sales Overview
        </h3>
        <p style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginBottom: 14 }}>
          Figures follow the selected date filter ({chartDateLabel}). Total order value excludes cancelled orders; pending / shipped value includes orders not yet completed.
        </p>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <StatCard label="Total Order Value" value={fmt(totalOrderValue)} icon={<ShoppingCart size={16} />} color="#0D9488" />
          <StatCard label="Completed Sales" value={fmt(totalSales)} icon={<TrendingUp size={16} />} color="#2563EB" />
          <StatCard label="Pending / Shipped Value" value={fmt(pendingShippedValue)} icon={<Clock3 size={16} />} color="#D97706" />
        </div>
      </div>

      {/* Sales chart date filter */}
      <div className="relative flex justify-end">
        <button
          type="button"
          onClick={() => setIsDateFilterOpen(open => !open)}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-sm transition hover:border-blue-300 hover:text-blue-700"
        >
          <CalendarDays size={16} />
          <Filter size={15} />
          Filter
          {activeDateFilterCount > 0 && (
            <span className="ml-1 rounded-full bg-blue-100 px-2 py-0.5 text-xs font-bold text-blue-700">{activeDateFilterCount}</span>
          )}
        </button>

        {isDateFilterOpen && (
          <div className="absolute right-0 top-full z-30 mt-2 w-full max-w-xl rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div>
                <h3 style={{ fontFamily: 'Outfit', fontSize: 16, fontWeight: 700, color: '#1E293B', margin: 0 }}>Filter Dashboard Data</h3>
                <p style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginTop: 3 }}>Choose a custom date range or use the quick filters for Dashboard order totals, Sales Overview, and both sales charts.</p>
             </div>
              <button
                type="button"
                onClick={() => setIsDateFilterOpen(false)}
                className="rounded-md px-2 py-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close date filters"
              >
                ×
              </button>
            </div>

            <div className="mb-4 rounded-lg border border-slate-100 bg-slate-50 p-3">
              <div className="mb-2">
                <h4 className="text-xs font-bold text-slate-700">Custom Date Range</h4>
                <p className="mt-1 text-xs text-slate-500">Choose a starting date and ending date. The ending date is included. A custom range takes priority over the Year and Quarter / Half-year quick filters.</p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold text-slate-600">From Date</span>
                  <input type="date" min="2023-01-01" max={todayDateInputValue} value={draftDateFilter.startDate} onChange={event => setDraftDateFilter(current => ({ ...current, startDate: event.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700" aria-label="Dashboard filter starting date" />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold text-slate-600">To Date</span>
                  <input type="date" min={draftDateFilter.startDate || '2023-01-01'} max={todayDateInputValue} value={draftDateFilter.endDate} onChange={event => setDraftDateFilter(current => ({ ...current, endDate: event.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700" aria-label="Dashboard filter ending date" />
                </label>
              </div>
              {draftDateRangeIncomplete && <p className="mt-2 text-xs text-amber-700">Please select both a From Date and a To Date.</p>}
              {draftDateRangeInvalid && <p className="mt-2 text-xs text-red-600">The To Date cannot be earlier than the From Date.</p>}
            </div>
            <div className="mb-2 text-xs font-bold text-slate-700">Quick Filters</div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-semibold text-slate-600">Year</span>
                <select
                  value={draftDateFilter.year}
                  onChange={event => setDraftDateFilter(current => ({ ...current, year: event.target.value }))}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700"
                >
                  <option value="all">All years (2023–present)</option>
                  {Array.from({ length: new Date().getFullYear() - 2022 }, (_, index) => 2023 + index).map(year => (
                    <option key={year} value={year}>{year}</option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-semibold text-slate-600">Quarter / Half-year</span>
                <select
                  value={draftDateFilter.period}
                  onChange={event => setDraftDateFilter(current => ({ ...current, period: event.target.value }))}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700"
                >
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
              <button
                type="button"
                onClick={() => {
                  setDraftDateFilter(DEFAULT_CHART_DATE_FILTER);
                  setAppliedDateFilter(DEFAULT_CHART_DATE_FILTER);
                  setIsDateFilterOpen(false);
                }}
                className="rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100"
              >
                Reset
              </button>
              <button
                type="button"
                disabled={draftDateRangeIncomplete || draftDateRangeInvalid}
                onClick={() => {
                  setAppliedDateFilter(draftDateFilter);
                  setIsDateFilterOpen(false);
                }}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Apply Filter
              </button>
            </div>
          </div>
        )}
        {activeDateFilterCount === 0 && (
          <span className="sr-only">Showing January 2023 through today</span>
        )}
      </div>

      {/* Charts row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Sales trend */}
        <SectionCard className="lg:col-span-2">
          <div className="flex items-center justify-between mb-5">
            <div>
              <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B', margin: 0 }}>Monthly Sales Trend</h3>
              <p style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginTop: 2 }}>{chartDateLabel} · Completed sales</p>
            </div>
            <div className="flex gap-3">
              {organizationSummaries.map(org => {
                const meta = getOrgMeta(org.orgId, org.name);
                return (
                  <div key={org.id} className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full" style={{ background: meta.colorHex }} />
                    <span style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B' }}>{meta.shortName}</span>
                  </div>
                );
              })}
            </div>
          </div>
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={monthlySales} margin={{ top: 8, right: 8, bottom: 8, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" />
              <XAxis dataKey="month" interval="preserveStartEnd" minTickGap={18} tick={{ fill: '#64748B', fontSize: 10, fontFamily: 'Inter' }} axisLine={false} tickLine={false} />
              <YAxis tickFormatter={v => `₱${(v/1000).toFixed(0)}k`} tick={{ fill: '#64748B', fontSize: 10, fontFamily: 'Inter' }} axisLine={false} tickLine={false} />
              <Tooltip
                contentStyle={{ background: '#FFFFFF', border: '1px solid #CBD5E1', borderRadius: 8, fontFamily: 'Inter', fontSize: 12 }}
                labelStyle={{ color: '#1E293B', fontWeight: 600 }}
                formatter={(v: any, name: any) => [fmt(v), getOrgMeta(String(name)).name]}
              />
              {organizationSummaries.map(org => {
                const meta = getOrgMeta(org.orgId, org.name);
                return (
                  <Line
                    key={org.id}
                    type="monotone"
                    dataKey={org.orgId}
                    stroke={meta.colorHex}
                    strokeWidth={2.5}
                    dot={false}
                    activeDot={{ r: 4, strokeWidth: 0 }}
                  />
                );
              })}
            </LineChart>
          </ResponsiveContainer>
        </SectionCard>

        {/* Pie chart */}
        <SectionCard>
          <div className="mb-5">
            <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B', margin: 0 }}>Sales Distribution</h3>
            <p style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginTop: 2 }}>Completed sales · {chartDateLabel}</p>
          </div>
          <ResponsiveContainer width="100%" height={160}>
            <PieChart>
              <Pie
                data={chartOrganizationSales.map((org) => ({
                  name: org.name,
                  value: org.sales,
                  color: getOrgMeta(org.orgId, org.name).colorHex,
                }))}
                dataKey="value"
                nameKey="name"
                cx="50%"
                cy="50%"
                outerRadius={70}
                innerRadius={40}
                paddingAngle={3}
              >
                {chartOrganizationSales.map((org) => (
                  <Cell
                    key={org.id}
                    fill={getOrgMeta(org.orgId, org.name).colorHex}
                    strokeWidth={0}
                  />
                ))}
              </Pie>
              <Tooltip
                contentStyle={{ background: '#FFFFFF', border: '1px solid #CBD5E1', borderRadius: 8, fontFamily: 'Inter', fontSize: 12 }}
                formatter={(v: any) => [fmt(v), 'Sales']}
              />
            </PieChart>
          </ResponsiveContainer>
          <div className="space-y-2 mt-2">
            {chartOrganizationSales.map(org => (
              <div key={getOrgMeta(org.orgId, org.name).name} className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full" style={{ background: getOrgMeta(org.orgId, org.name).colorHex }} />
                  <span style={{ fontFamily: 'Inter', fontSize: 11.5, color: '#64748B' }}>{org.name.replace('Dried ', '').replace(' Snacks', '')}</span>
                </div>
                <span style={{ fontFamily: 'JetBrains Mono', fontSize: 12, color: '#1E293B' }}>{fmt(org.sales)}</span>
              </div>
            ))}
          </div>
        </SectionCard>
      </div>

      {/* Organization Summary Cards */}
      <div>
        <h3 style={{ fontFamily: 'Outfit', fontSize: 14, fontWeight: 600, color: '#64748B', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 14 }}>
          Organization Summary
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {organizationSummaries.map(org => {
            const meta = getOrgMeta(org.orgId, org.name);
            return (
              <div
                key={org.id}
                className="rounded-xl p-5 transition-all hover:translate-y-[-2px]"
                style={{ background: '#FFFFFF', border: `1px solid ${meta.colorHex}20`, boxShadow: `0 0 0 0 ${meta.colorHex}` }}
              >
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <div
                      className="text-xs font-bold px-2.5 py-1 rounded-full mb-2"
                      style={{ background: `${meta.colorHex}18`, color: meta.colorHex, fontFamily: 'JetBrains Mono', display: 'inline-block' }}
                    >
                      {org.orgId}
                    </div>
                    <div style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B' }}>{org.name}</div>
                    <div style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginTop: 2 }}>
                      {org.inCharge.length ? `In-Charge: ${org.inCharge.join(', ')}` : 'No personnel assigned'}
                    </div>
                  </div>
                  <div
                    className="w-10 h-10 rounded-xl flex items-center justify-center font-black text-lg"
                    style={{ background: `${meta.colorHex}15`, color: meta.colorHex, fontFamily: 'Outfit' }}
                  >
                    {org.orgId[0]}
                  </div>
                </div>

                <div className="h-px mb-4" style={{ background: '#E2E8F0' }} />

                <div className="grid grid-cols-2 gap-3">
                  {[
                    { label: 'Sales', val: fmt(org.sales) },
                    { label: 'Orders', val: org.orders.toLocaleString() },
                    { label: 'Products', val: org.products },
                    { label: 'Customers', val: org.customers },
                  ].map(item => (
                    <div key={item.label}>
                      <div style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B', fontWeight: 500 }}>{item.label}</div>
                      <div style={{ fontFamily: 'Outfit', fontSize: 16, fontWeight: 700, color: '#334155', marginTop: 2 }}>{item.val}</div>
                    </div>
                  ))}
                </div>

                <div className="mt-4">
                  <div className="flex justify-between items-center mb-1.5">
                    <span style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B' }}>Sales progress</span>
                    <span style={{ fontFamily: 'JetBrains Mono', fontSize: 11, color: meta.colorHex }}>
                      {totalSales > 0
                      ? Math.round((org.sales / totalSales) * 100)
                      : 0}%
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full" style={{ background: '#E2E8F0' }}>
                    <div
                      className="h-1.5 rounded-full"
                      style={{
                        width: `${totalSales > 0 ? Math.round((org.sales / totalSales) * 100) : 0}%`,
                        background: `linear-gradient(90deg, ${meta.colorHex}, ${meta.colorHex}88)`,
                      }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Bottom row: bar chart + recent transactions */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
        {/* Bar chart */}
        <SectionCard className="lg:col-span-2">
          <div className="mb-5">
            <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B', margin: 0 }}>Org Comparison</h3>
            <p style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginTop: 2 }}>Completed sales by organization</p>
          </div>
          <ResponsiveContainer width="100%" height={180}>
            <BarChart
              data={organizationSummaries.map(org => ({
                name: org.name,
                value: org.sales,
                fill: getOrgMeta(org.orgId, org.name).colorHex,
              }))}
              margin={{ top: 0, right: 0, bottom: 0, left: 0 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
              <XAxis dataKey="name" tick={{ fill: '#64748B', fontSize: 11, fontFamily: 'Inter' }} axisLine={false} tickLine={false} />
              <YAxis tickFormatter={v => `₱${(v/1000).toFixed(0)}k`} tick={{ fill: '#64748B', fontSize: 10, fontFamily: 'Inter' }} axisLine={false} tickLine={false} />
              <Tooltip
                contentStyle={{ background: '#FFFFFF', border: '1px solid #CBD5E1', borderRadius: 8, fontFamily: 'Inter', fontSize: 12 }}
                formatter={(v: any) => [fmt(v), 'Sales']}
              />
              <Bar dataKey="value" radius={[4, 4, 0, 0]}>
           {organizationSummaries.map(org => (
              <Cell
                key={org.id}
                fill={getOrgMeta(org.orgId, org.name).colorHex}
              />
            ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </SectionCard>

        {/* Recent transactions */}
        <SectionCard className="lg:col-span-3">
          <div className="flex items-center justify-between mb-5">
            <div>
              <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B', margin: 0 }}>Recent Transactions</h3>
              <p style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginTop: 2 }}>Latest across all organizations</p>
            </div>
          </div>
          <div className="space-y-2">
            {recentTransactions.map(t => (
              <div key={t.id} className="flex items-center justify-between py-2.5 px-3 rounded-lg" style={{ background: '#F8FAFC' }}>
                <div className="flex items-center gap-3 min-w-0">
                  <div>
                    <OrgBadge org={t.org} />
                  </div>
                  <div className="min-w-0">
                    <div style={{ fontFamily: 'JetBrains Mono', fontSize: 11, color: '#2563EB' }}>{t.id}</div>
                    <div style={{ fontFamily: 'Inter', fontSize: 12.5, color: '#475569', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {t.customer} · {t.product}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-3 flex-shrink-0 ml-3">
                  <StatusBadge status={t.status} />
                  <span style={{ fontFamily: 'JetBrains Mono', fontSize: 13, color: '#1E293B', fontWeight: 500 }}>{fmt(t.total)}</span>
                </div>
              </div>
            ))}
          </div>
        </SectionCard>
      </div>

      {/* Consolidated totals */}
      <SectionCard>
        <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B', marginBottom: 16 }}>
          Total Drymunch Consolidated Summary
        </h3>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          {[
            { label: 'Total Drymunch Sales', val: fmt(totalSales), color: '#2563EB' },
            { label: 'Total Drymunch Orders', val: totalOrders.toLocaleString(), color: '#8B5CF6' },
            { label: 'Total Customers', val: totalCustomers.toLocaleString(), color: '#22C55E' },
            { label: 'Total Products', val: totalProducts.toLocaleString(), color: '#3B82F6' },
            { label: 'Total Inventory', val: totalInventory.toLocaleString() + ' units', color: '#06B6D4' },
          ].map(item => (
            <div key={item.label} className="text-center p-4 rounded-xl" style={{ background: '#F8FAFC', border: `1px solid ${item.color}20` }}>
              <div style={{ fontFamily: 'Outfit', fontSize: 22, fontWeight: 800, color: item.color }}>{item.val}</div>
              <div style={{ fontFamily: 'Inter', fontSize: 11.5, color: '#64748B', marginTop: 4 }}>{item.label}</div>
            </div>
          ))}
        </div>
      </SectionCard>
    </div>
  );
}
