import { useEffect, useState } from 'react';
import { CalendarDays, Download, Filter, TrendingUp, Users, Warehouse, Package, ShoppingCart } from 'lucide-react';
import {
  BarChart, Bar, AreaChart, Area, LineChart, Line, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend
} from 'recharts';
import { SectionCard, fmt, OrgBadge } from '../components/ui';
import { getExternalOrganizationIds, ORG_META, getActiveOrganizationIds } from '../data';

import type { OrgId } from '../data';
import { supabase } from '../lib/supabase';
import { logActivity } from '../lib/activityLogger';

type ReportDateFilter = {
  year: string;
  period: string;
  startDate: string;
  endDate: string;
};

const DEFAULT_REPORT_DATE_FILTER: ReportDateFilter = {
  year: 'all',
  period: 'all',
  startDate: '',
  endDate: '',
};

function isMonthInReportPeriod(month: number, period: string) {
  const quarter = Math.floor((month - 1) / 3) + 1;
  if (period === 'q1' || period === 'q2' || period === 'q3' || period === 'q4') {
    return quarter === Number(period.slice(1));
  }
  if (period === 'h1') return month <= 6;
  if (period === 'h2') return month >= 7;
  return true;
}

function isDateInReportFilter(dateValue: string | null | undefined, filter: ReportDateFilter) {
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
  return (filter.year === 'all' || year === Number(filter.year)) && isMonthInReportPeriod(month, filter.period);
}

function formatFilterDate(value: string) {
  return new Date(`${value}T00:00:00`).toLocaleDateString();
}

function exportCsv(filename: string, rows: (string | number)[][]) {
  const csv = rows
    .map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(','))
    .join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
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

const REPORT_TYPES = [
  { id: 'sales', label: 'Consolidated Sales', icon: TrendingUp },
  { id: 'customer', label: 'Customer Report', icon: Users },
  { id: 'inventory', label: 'Inventory Report', icon: Warehouse },
  { id: 'product', label: 'Product Performance', icon: Package },
  { id: 'transaction', label: 'Transaction Report', icon: ShoppingCart },
];

const REPORT_PAGE_SIZE = 500;

async function fetchAllReportRows<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{
    data: T[] | null;
    error: { message: string } | null;
  }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += REPORT_PAGE_SIZE) {
    const { data, error } = await fetchPage(from, from + REPORT_PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const page = data ?? [];
    rows.push(...page);
    if (page.length < REPORT_PAGE_SIZE) break;
  }
  return rows;
}

function normalizeExternalOrderStatus(value: string | null | undefined) {
  const status = (value ?? 'Pending').trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (['completed', 'complete', 'delivered', 'fulfilled', 'paid'].includes(status)) return 'Completed';
  if (['processing', 'in progress', 'shipped', 'out for delivery'].includes(status)) return 'Processing';
  if (['cancelled', 'canceled', 'failed', 'rejected'].includes(status)) return 'Cancelled';
  return 'Pending';
}

function readExternalReportItems(value: unknown) {
  let parsed = value;
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch { parsed = []; }
  }
  const rows: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' ? [parsed] : [];

  return rows.flatMap(rowValue => {
    if (!rowValue || typeof rowValue !== 'object') return [];
    const row = rowValue as Record<string, unknown>;
    const nested = row.product && typeof row.product === 'object'
      ? row.product as Record<string, unknown>
      : {};
    const rawName = row.product_name ?? row.productName ?? row.name ?? row.title
      ?? nested.product_name ?? nested.name;
    const rawProductId = row.product_id ?? row.productId ?? nested.id;
    const quantity = Number(row.quantity ?? row.qty ?? row.count ?? 1);
    const rawLineTotal = row.line_total ?? row.lineTotal ?? row.total_price ?? row.subtotal ?? row.amount;
    const rawUnitPrice = row.unit_price ?? row.unitPrice ?? row.price ?? nested.price;
    const lineTotal = Number(rawLineTotal);
    const unitPrice = Number(rawUnitPrice);

    return [{
      name: typeof rawName === 'string' ? rawName.trim() : '',
      productId: rawProductId == null ? '' : String(rawProductId),
      quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 1,
      lineTotal: rawLineTotal != null && Number.isFinite(lineTotal) && lineTotal >= 0 ? lineTotal : null,
      unitPrice: rawUnitPrice != null && Number.isFinite(unitPrice) && unitPrice >= 0 ? unitPrice : null,
    }];
  }).filter(item => item.name || item.productId);
}


export default function Reports() {
  const [activeReport, setActiveReport] = useState('sales');
  const [orgTab, setOrgTab] = useState('all');
  const [isDateFilterOpen, setIsDateFilterOpen] = useState(false);
  const [draftDateFilter, setDraftDateFilter] = useState<ReportDateFilter>(DEFAULT_REPORT_DATE_FILTER);
  const [appliedDateFilter, setAppliedDateFilter] = useState<ReportDateFilter>(DEFAULT_REPORT_DATE_FILTER);
  const [olapLevel, setOlapLevel] = useState<'year' | 'month' | 'day'>('year');
  const [olapYear, setOlapYear] = useState<number | null>(null);
  const [olapMonth, setOlapMonth] = useState<number | null>(null);
  const [olapStatus, setOlapStatus] = useState('all');
  const [olapMetric, setOlapMetric] = useState<'revenue' | 'orders'>('revenue');

  const [dataWarning, setDataWarning] = useState('');
  const [reportData, setReportData] = useState<{
    organizations: { id: string; org_code: string | null; organization_name: string | null; in_charge_source?: string | null; created_at?: string | null }[];
    products: { id: string; external_id?: string; organization_id: string | null; product_name: string | null; price?: number | null }[];
    inventory: { organization_id: string | null; product_id: string | null; quantity: number | null; reorder_level: number | null }[];
    customers: {
      id: string;
      source_id?: string;
      organization_id: string | null;
      status: string | null;
      created_at: string | null;
      record_source?: string | null;
    }[];
    orders: {
      organization_id: string | null;
      customer_source_id?: string | null;
      total_amount: number | string | null;
      order_date: string | null;
      status: string | null;
      product_id: string | null;
      quantity: number | null;
      payment_method: string | null;
      external_items?: unknown;
    }[];
  }>({
    organizations: [],
    products: [],
    inventory: [],
    customers: [],
    orders: [],
  });

  useEffect(() => {
    let isMounted = true;
    let reportFetchInProgress = false;
    let reportRefreshQueued = false;

    const fetchReportData = async () => {
      if (reportFetchInProgress) {
        reportRefreshQueued = true;
        return;
      }
      reportFetchInProgress = true;

      try {
        const [
          organizationsResult,
          productsResult,
          inventoryResult,
          customersResult,
          ordersResult,
          replicaProductsResult,
          replicaCustomersResult,
          replicaOrdersResult,
          replicaOrderItemsResult,
        ] = await Promise.all([
          supabase.from('organizations').select('id, org_code, organization_name, status, in_charge_source, created_at'),
          supabase.from('products').select('id, organization_id, product_name, price'),
          supabase.from('inventory').select('organization_id, product_id, quantity, reorder_level'),
          supabase.from('customers').select('id, organization_id, status, created_at'),
          supabase
            .from('orders')
            .select('organization_id, total_amount, order_date, status, product_id, quantity, payment_method'),
          fetchAllReportRows((from, to) => supabase
            .from('central_products')
            .select('organization_id, source_id, product_name, price, stock, reorder_level')
            .eq('is_current', true)
            .order('organization_id', { ascending: true })
            .order('source_id', { ascending: true })
            .range(from, to)),
          fetchAllReportRows((from, to) => supabase
            .from('central_customers')
            .select('organization_id, source_id, status, source_created_at, source_record')
            .eq('is_current', true)
            .order('organization_id', { ascending: true })
            .order('source_id', { ascending: true })
            .range(from, to)),
          fetchAllReportRows((from, to) => supabase
            .from('central_orders')
            .select('organization_id, source_id, customer_source_id, total_amount, status, payment_method, source_created_at')
            .eq('is_current', true)
            .order('organization_id', { ascending: true })
            .order('source_id', { ascending: true })
            .range(from, to)),
          fetchAllReportRows((from, to) => supabase
            .from('central_order_items')
            .select('organization_id, order_source_id, product_source_id, product_name, quantity, unit_price, line_total')
            .eq('is_current', true)
            .order('organization_id', { ascending: true })
            .order('order_source_id', { ascending: true })
            .order('source_item_key', { ascending: true })
            .range(from, to)),
        ]);

        if (!isMounted) return;

        const baseErrors = [
          organizationsResult.error,
          productsResult.error,
          inventoryResult.error,
          customersResult.error,
          ordersResult.error,
        ].filter(Boolean);
        if (baseErrors.length > 0) {
          console.error('Reports central data error:', baseErrors);
          setDataWarning('Some Central Supabase report data could not be loaded. Please refresh and check the database connection.');
          return;
        }

        const organizations = organizationsResult.data ?? [];
        const activeOrganizationIds = getActiveOrganizationIds(organizations);
        const activeOrganizations = organizations.filter(organization => activeOrganizationIds.has(organization.id));
        const externalOrganizationIds = getExternalOrganizationIds(organizations);
        const organizationById = new Map(organizations.map(organization => [organization.id, organization]));

        const centralProducts = (productsResult.data ?? [])
          .filter(product => activeOrganizationIds.has(product.organization_id ?? '') && !externalOrganizationIds.has(product.organization_id ?? ''));
        const centralInventory = (inventoryResult.data ?? [])
          .filter(item => activeOrganizationIds.has(item.organization_id ?? '') && !externalOrganizationIds.has(item.organization_id ?? ''));
        const centralCustomers = (customersResult.data ?? [])
          .filter(customer => activeOrganizationIds.has(customer.organization_id ?? '') && !externalOrganizationIds.has(customer.organization_id ?? ''));
        const centralOrders = (ordersResult.data ?? [])
          .filter(order => activeOrganizationIds.has(order.organization_id ?? '') && !externalOrganizationIds.has(order.organization_id ?? ''));

        const currentReplicaProducts = replicaProductsResult
          .filter(product => activeOrganizationIds.has(product.organization_id) && externalOrganizationIds.has(product.organization_id));
        const replicaCustomers = replicaCustomersResult
          .filter(customer => activeOrganizationIds.has(customer.organization_id) && externalOrganizationIds.has(customer.organization_id));
        const replicaOrders = replicaOrdersResult
          .filter(order => activeOrganizationIds.has(order.organization_id) && externalOrganizationIds.has(order.organization_id));
        const replicaItems = replicaOrderItemsResult
          .filter(item => activeOrganizationIds.has(item.organization_id) && externalOrganizationIds.has(item.organization_id));

        const externalProducts = currentReplicaProducts.map(product => {
          const organization = organizationById.get(product.organization_id);
          return {
            id: `${organization?.org_code ?? 'ORG'}-${product.source_id}`,
            external_id: product.source_id,
            organization_id: product.organization_id,
            product_name: product.product_name,
            price: Number(product.price ?? 0),
          };
        });

        const externalInventory = currentReplicaProducts.map(product => {
          const organization = organizationById.get(product.organization_id);
          return {
            organization_id: product.organization_id,
            product_id: `${organization?.org_code ?? 'ORG'}-${product.source_id}`,
            quantity: Number(product.stock ?? 0),
            reorder_level: Number(product.reorder_level ?? 30),
          };
        });

        const externalCustomers = replicaCustomers.map(customer => ({
          id: `${organizationById.get(customer.organization_id)?.org_code ?? 'ORG'}-CUSTOMER-${customer.source_id}`,
          source_id: customer.source_id,
          organization_id: customer.organization_id,
          status: customer.status ?? 'active',
          created_at: customer.source_created_at,
          record_source: typeof customer.source_record?.record_source === 'string'
            ? customer.source_record.record_source
            : null,
        }));

        const itemsByOrderId = new Map<string, Array<{
          name: string;
          productId: string;
          quantity: number;
          unitPrice: number | null;
          lineTotal: number | null;
        }>>();
        replicaItems.forEach(item => {
          const key = `${item.organization_id}:${item.order_source_id}`;
          const currentItems = itemsByOrderId.get(key) ?? [];
          currentItems.push({
            name: item.product_name ?? '',
            productId: item.product_source_id ?? '',
            quantity: Number(item.quantity ?? 0),
            unitPrice: item.unit_price == null ? null : Number(item.unit_price),
            lineTotal: item.line_total == null ? null : Number(item.line_total),
          });
          itemsByOrderId.set(key, currentItems);
        });

        const externalOrders = replicaOrders.map(order => {
          const items = itemsByOrderId.get(`${order.organization_id}:${order.source_id}`) ?? [];
          return {
            organization_id: order.organization_id,
            customer_source_id: order.customer_source_id ?? null,
            total_amount: Number(order.total_amount ?? 0),
            order_date: order.source_created_at,
            status: normalizeExternalOrderStatus(order.status),
            product_id: null,
            quantity: items.reduce((sum, item) => sum + item.quantity, 0),
            payment_method: order.payment_method ?? 'Not specified',
            external_items: items,
          };
        });

        const warnings: string[] = [];
        for (const [code, label] of [['DSN', 'Dried Snacks'], ['BEV', 'Beverages'], ['DRF', 'Dried Fish']] as const) {
          const organization = activeOrganizations.find(item => item.org_code === code);
          if (!organization) {
            warnings.push(`${label} is not active or is not configured in Organization Management.`);
          }
        }
        setDataWarning(warnings.join(' '));

        setReportData({
          organizations: activeOrganizations,
          products: [...centralProducts, ...externalProducts]
            .filter(product => activeOrganizationIds.has(product.organization_id ?? '')),
          inventory: [...centralInventory, ...externalInventory]
            .filter(item => activeOrganizationIds.has(item.organization_id ?? '')),
          customers: [...centralCustomers, ...externalCustomers]
            .filter(customer => activeOrganizationIds.has(customer.organization_id ?? '')),
          orders: [...centralOrders, ...externalOrders]
            .filter(order => activeOrganizationIds.has(order.organization_id ?? '')),
        });
      } catch (error) {
        if (isMounted) {
          console.error('Reports data loading failed:', error);
          setDataWarning('Reports could not load all Central Supabase data. Please refresh and try again.');
        }
      } finally {
        reportFetchInProgress = false;
        if (reportRefreshQueued && isMounted) {
          reportRefreshQueued = false;
          void fetchReportData();
        }
      }
    };

    void fetchReportData();

    // Recalculate analytics as soon as any organization's Central sync succeeds.
    const syncUpdateChannel = supabase
      .channel('reports-central-sync-updates')
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'central_sync_logs',
        },
        (payload) => {
          const syncLog = payload.new as { dataset?: string; status?: string };
          const supportedDatasets = ['dried_snacks_all', 'beverages_all', 'dried_fish_all'];
          if (syncLog.status === 'success' && syncLog.dataset && supportedDatasets.includes(syncLog.dataset)) {
            void fetchReportData();
          }
        },
      )
      .subscribe();

    // Fallback refresh in case the Realtime connection is interrupted.
    const refreshInterval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchReportData();
      }
    }, 2 * 60 * 1000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void fetchReportData();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      isMounted = false;
      window.clearInterval(refreshInterval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      void supabase.removeChannel(syncUpdateChannel);
    };
  }, []);

  const selectedReportOrganizations = reportData.organizations.filter(
    (org) => Boolean(org.org_code) && (orgTab === 'all' || org.org_code === orgTab)
  );
  const selectedOrganizationIds = new Set(selectedReportOrganizations.map((org) => org.id));
  const organizationTabs = [
    { value: 'all', label: 'All Organizations' },
    ...reportData.organizations
      .filter((org) => Boolean(org.org_code))
      .map((org) => ({ value: org.org_code as string, label: org.organization_name ?? org.org_code as string })),
  ];

  const isWithinSelectedDateRange = (orderDate: string | null) => isDateInReportFilter(orderDate, appliedDateFilter);

  const customDateRangeActive = Boolean(appliedDateFilter.startDate && appliedDateFilter.endDate);
  const dateFilterLabels = [
    appliedDateFilter.year !== 'all' ? appliedDateFilter.year : '',
    appliedDateFilter.period !== 'all'
      ? ({ q1: 'Q1', q2: 'Q2', q3: 'Q3', q4: 'Q4', h1: 'First Half', h2: 'Second Half' } as Record<string, string>)[appliedDateFilter.period]
      : '',
  ].filter(Boolean);
  const dateRangeLabel = customDateRangeActive
    ? `${formatFilterDate(appliedDateFilter.startDate)} – ${formatFilterDate(appliedDateFilter.endDate)}`
    : dateFilterLabels.length ? dateFilterLabels.join(' · ') : `Jan 2023 – ${new Date().toLocaleDateString()}`;
  const activeDateFilterCount = customDateRangeActive ? 1 : dateFilterLabels.length;
  const draftDateRangeIncomplete = Boolean(draftDateFilter.startDate) !== Boolean(draftDateFilter.endDate);
  const draftDateRangeInvalid = Boolean(draftDateFilter.startDate && draftDateFilter.endDate && draftDateFilter.endDate < draftDateFilter.startDate);
  const filterToday = new Date();
  const todayDateInputValue = `${filterToday.getFullYear()}-${String(filterToday.getMonth() + 1).padStart(2, '0')}-${String(filterToday.getDate()).padStart(2, '0')}`;

  const filteredOrders = reportData.orders.filter(
    (order) =>
      selectedOrganizationIds.has(order.organization_id ?? '') &&
      isWithinSelectedDateRange(order.order_date) &&
      (olapStatus === 'all' || (order.status ?? 'Pending') === olapStatus)
  );

  const olapMonthOptions = (() => {
    const months = new Map<string, string>();
    filteredOrders.forEach(order => {
      if (!order.order_date) return;
      const date = new Date(order.order_date);
      if (Number.isNaN(date.getTime())) return;
      const value = String(date.getFullYear()) + '-' + String(date.getMonth() + 1).padStart(2, '0');
      months.set(value, date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }));
    });
    return Array.from(months.entries())
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([value, label]) => ({ value, label }));
  })();

  const olapSeriesRows = (() => {
    const groups = new Map<string, Record<string, string | number>>();

    filteredOrders.forEach(order => {
      if (!order.order_date) return;
      const date = new Date(order.order_date);
      if (Number.isNaN(date.getTime())) return;

      const year = date.getFullYear();
      const month = date.getMonth() + 1;
      if (olapYear !== null && year !== olapYear) return;
      if (olapMonth !== null && month !== olapMonth) return;

      let key = String(year);
      let label = String(year);
      if (olapLevel === 'month') {
        key = `${year}-${String(month).padStart(2, '0')}`;
        label = date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      } else if (olapLevel === 'day') {
        key = `${year}-${String(month).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
        label = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      }

      const organization = reportData.organizations.find(item => item.id === order.organization_id);
      const orgCode = organization?.org_code;
      if (!orgCode) return;

      const row = groups.get(key) ?? { key, label };
      if (!(orgCode in row)) row[orgCode] = 0;
      const value = olapMetric === 'revenue'
        ? order.status === 'Completed' ? Number(order.total_amount ?? 0) : 0
        : 1;
      row[orgCode] = Number(row[orgCode] ?? 0) + value;
      groups.set(key, row);
    });

    return Array.from(groups.values()).sort((a, b) => String(a.key).localeCompare(String(b.key)));
  })();

  const selectOlapBucket = (key: string) => {
    if (olapLevel === 'year') {
      setOlapYear(Number(key));
      setOlapMonth(null);
      setOlapLevel('month');
    } else if (olapLevel === 'month') {
      const [year, month] = key.split('-').map(Number);
      setOlapYear(year);
      setOlapMonth(month);
      setOlapLevel('day');
    }
  };

  const totalSales = filteredOrders
    .filter((order) => order.status === 'Completed')
    .reduce(
      (sum, order) => sum + Number(order.total_amount ?? 0),
      0
    );

  const totalOrders = filteredOrders.length;

  // Count transactions by the payment method recorded in each filtered order.
  const paymentMethodMap = new Map<string, { name: string; value: number }>();

  filteredOrders.forEach((order) => {
    const methodName = order.payment_method?.trim() || 'Not specified';
    const methodKey = methodName.toLowerCase();
    const currentMethod = paymentMethodMap.get(methodKey);

    if (currentMethod) {
      currentMethod.value += 1;
    } else {
      paymentMethodMap.set(methodKey, { name: methodName, value: 1 });
    }
  });

  const paymentMethodColors = ['#3B82F6', '#8B5CF6', '#22C55E', '#2563EB', '#F97316', '#14B8A6'];

  const paymentMethodDataFromDB = Array.from(paymentMethodMap.values())
    .sort((a, b) => b.value - a.value)
    .map((method, index) => ({
      ...method,
      fill: paymentMethodColors[index % paymentMethodColors.length],
    }));

  const activeCustomers = reportData.customers.filter(
    (customer) =>
      selectedOrganizationIds.has(customer.organization_id ?? '') &&
      customer.status?.toLowerCase() === 'active'
  ).length;

  const orgProducts = reportData.products.filter(
    (product) =>
      selectedOrganizationIds.has(product.organization_id ?? '')
  );

  // Product performance uses completed order records within the selected date range.
  const productPerformanceMap = new Map<
    string,
    { name: string; orgCode: string; sales: number; units: number }
  >();

  filteredOrders
    .filter((order) => order.status === 'Completed')
    .forEach((order) => {
      const organization = reportData.organizations.find(
        (item) => item.id === order.organization_id
      );
      if (!organization?.org_code) return;

      if (order.product_id) {
        const product = reportData.products.find(item => item.id === order.product_id);
        if (!product) return;
        const current = productPerformanceMap.get(product.id) ?? {
          name: product.product_name ?? 'Unnamed product',
          orgCode: organization.org_code,
          sales: 0,
          units: 0,
        };
        current.sales += Number(order.total_amount ?? 0);
        current.units += Number(order.quantity ?? 0);
        productPerformanceMap.set(product.id, current);
        return;
      }

      const items = readExternalReportItems(order.external_items);
      items.forEach(item => {
        const product = reportData.products.find(candidate =>
          candidate.organization_id === order.organization_id
          && ((item.productId && candidate.external_id === item.productId)
            || (item.name && candidate.product_name?.toLowerCase() === item.name.toLowerCase()))
        );
        const productKey = product?.id ?? `${order.organization_id ?? 'external'}-${item.name ?? 'item'}`;
        const unitPrice = item.unitPrice ?? Number(product?.price ?? 0);
        const lineSales = item.lineTotal ?? (unitPrice > 0
          ? unitPrice * item.quantity
          : items.length === 1 ? Number(order.total_amount ?? 0) : 0);
        const current = productPerformanceMap.get(productKey) ?? {
          name: product?.product_name ?? item.name ?? 'External product',
          orgCode: organization.org_code as string,
          sales: 0,
          units: 0,
        };
        current.sales += lineSales;
        current.units += item.quantity;
        productPerformanceMap.set(productKey, current);
      });
    });

  const topProductsFromDB = Array.from(productPerformanceMap.values())
    .sort((a, b) => b.sales - a.sales)
    .slice(0, 5);

  const maxProductRevenue = Math.max(
    ...topProductsFromDB.map((product) => product.sales),
    1
  );

  const productsByOrgFromDB = reportData.organizations
    .filter(
      (org) => org.org_code && (orgTab === 'all' || org.org_code === orgTab)
    )
    .map((org) => {
      const orgCode = org.org_code as OrgId;
      return {
        name: getOrgMeta(orgCode, org.organization_name ?? undefined).shortName,
        products: orgProducts.filter(
          (product) => product.organization_id === org.id
        ).length,
        color: getOrgMeta(orgCode, org.organization_name ?? undefined).colorHex,
      };
    });

  const filteredInventory = reportData.inventory.filter((item) =>
    selectedOrganizationIds.has(item.organization_id ?? '')
  );

  const totalInventoryUnits = filteredInventory.reduce(
    (sum, item) => sum + Number(item.quantity ?? 0),
    0
  );

  const inStockInventoryCount = filteredInventory.filter(
    (item) => Number(item.quantity ?? 0) > Number(item.reorder_level ?? 30)
  ).length;

  const lowStockInventoryCount = filteredInventory.filter(
    (item) => Number(item.quantity ?? 0) > 0
      && Number(item.quantity ?? 0) <= Number(item.reorder_level ?? 30)
  ).length;

  const outOfStockInventoryCount = filteredInventory.filter(
    (item) => Number(item.quantity ?? 0) === 0
  ).length;

  const inventoryByOrgFromDB = reportData.organizations
    .filter((org) => org.org_code)
    .filter((org) => orgTab === 'all' || org.org_code === orgTab)
    .map((org) => {
      const orgCode = org.org_code as OrgId;
      const orgInventory = filteredInventory.filter(
        (item) => item.organization_id === org.id
      );

      return {
        name: getOrgMeta(orgCode, org.organization_name ?? undefined).shortName,
        value: orgInventory.reduce(
          (sum, item) => sum + Number(item.quantity ?? 0),
          0
        ),
        fill: getOrgMeta(orgCode, org.organization_name ?? undefined).colorHex,
      };
    });

  const stockAlertsFromDB = filteredInventory
    .filter((item) => Number(item.quantity ?? 0) <= Number(item.reorder_level ?? 30))
    .map((item, index) => {
      const product = reportData.products.find(
        (entry) => entry.id === item.product_id
      );
      const organization = reportData.organizations.find(
        (entry) => entry.id === item.organization_id
      );

      return {
        id: item.product_id ?? String(index),
        name: product?.product_name ?? 'Unknown product',
        orgCode: organization?.org_code ?? null,
        quantity: Number(item.quantity ?? 0),
      };
    })
    .sort((a, b) => a.quantity - b.quantity);

  // Build chart months from the selected period, beginning no earlier than January 2023.
  const today = new Date();
  const firstTrendYear = appliedDateFilter.year === 'all' ? 2023 : Number(appliedDateFilter.year);
  const trendMonths: Array<{ key: string; month: string; year: number; monthNumber: number }> = [];

  if (appliedDateFilter.startDate && appliedDateFilter.endDate) {
    const rangeStart = new Date(`${appliedDateFilter.startDate}T00:00:00`);
    const rangeEnd = new Date(`${appliedDateFilter.endDate}T00:00:00`);
    const cursor = new Date(rangeStart.getFullYear(), rangeStart.getMonth(), 1);
    const lastMonth = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), 1);
    while (cursor <= lastMonth) {
      const year = cursor.getFullYear();
      const month = cursor.getMonth() + 1;
      trendMonths.push({
        key: `${year}-${String(month).padStart(2, '0')}`,
        month: new Date(year, month - 1, 1).toLocaleDateString('en-US', { month: 'short', year: '2-digit' }),
        year,
        monthNumber: month,
      });
      cursor.setMonth(cursor.getMonth() + 1);
    }
  } else {
    for (let year = firstTrendYear; year <= today.getFullYear(); year += 1) {
      for (let month = 1; month <= 12; month += 1) {
        const monthStart = new Date(year, month - 1, 1);
        if (monthStart > today) continue;
        if (!isMonthInReportPeriod(month, appliedDateFilter.period)) continue;
        trendMonths.push({
          key: `${year}-${String(month).padStart(2, '0')}`,
          month: new Date(year, month - 1, 1).toLocaleDateString('en-US', { month: 'short', year: '2-digit' }),
          year,
          monthNumber: month,
        });
      }
    }
  }

  // For Dried Fish, measure customer growth from each customer's first recorded order.
  // This avoids placing long-standing customers in the month their profiles were migrated/created.
  const driedFishFirstOrderByCustomer = new Map<string, string>();
  reportData.orders.forEach((order) => {
    if (!order.organization_id || !order.customer_source_id || !order.order_date) return;
    const organization = reportData.organizations.find((org) => org.id === order.organization_id);
    if (organization?.org_code !== 'DRF') return;

    const orderDate = new Date(order.order_date);
    if (Number.isNaN(orderDate.getTime())) return;
    const key = `${order.organization_id}:${order.customer_source_id}`;
    const existingDate = driedFishFirstOrderByCustomer.get(key);
    if (!existingDate || orderDate < new Date(existingDate)) {
      driedFishFirstOrderByCustomer.set(key, order.order_date);
    }
  });

  const customerGrowthFromDB: Record<string, string | number>[] = trendMonths.map((trendMonth) => {
    const row: Record<string, string | number> = { month: trendMonth.month };
    reportData.organizations.forEach((organization) => {
      if (organization.org_code) row[organization.org_code] = 0;
    });

    const monthEnd = new Date(trendMonth.year, trendMonth.monthNumber, 0, 23, 59, 59, 999);
    reportData.customers.forEach((customer) => {
      if (!customer.organization_id) return;
      const organization = reportData.organizations.find((org) => org.id === customer.organization_id);
      const growthDate = organization?.org_code === 'DRF' && customer.source_id
        ? driedFishFirstOrderByCustomer.get(`${customer.organization_id}:${customer.source_id}`) ?? customer.created_at
        : customer.created_at;
      if (!growthDate) return;

      const growthDateValue = new Date(growthDate);
      if (
        Number.isNaN(growthDateValue.getTime()) ||
        growthDateValue > monthEnd ||
        !isWithinSelectedDateRange(growthDate)
      ) return;

      if (organization?.org_code) {
        row[organization.org_code] = Number(row[organization.org_code] ?? 0) + 1;
      }
    });
    return row;
  });

  const monthlySalesFromDB: Record<string, string | number>[] = trendMonths.map((trendMonth) => {
    const row: Record<string, string | number> = { month: trendMonth.month };
    reportData.organizations.forEach((organization) => {
      if (organization.org_code) row[organization.org_code] = 0;
    });
    return row;
  });
  const salesRowsByMonth = new Map(trendMonths.map((trendMonth, index) => [trendMonth.key, monthlySalesFromDB[index]]));

  filteredOrders.filter((order) => order.status === 'Completed').forEach((order) => {
    if (!order.order_date) return;
    const orderDate = new Date(order.order_date);
    const monthKey = `${orderDate.getFullYear()}-${String(orderDate.getMonth() + 1).padStart(2, '0')}`;
    const monthRow = salesRowsByMonth.get(monthKey);
    const organization = reportData.organizations.find((org) => org.id === order.organization_id);
    if (monthRow && organization?.org_code) {
      monthRow[organization.org_code] = Number(monthRow[organization.org_code] ?? 0)
        + Number(order.total_amount ?? 0);
    }
  });

    const orgSalesShareFromDB = reportData.organizations
      .filter((org) => org.org_code)
      .map((org) => {
      const orgCode = org.org_code as OrgId;

        const sales = reportData.orders
          .filter(
            (order) =>
              order.organization_id === org.id &&
              order.status === 'Completed' &&
              isWithinSelectedDateRange(order.order_date)
          )
          .reduce(
            (sum, order) => sum + Number(order.total_amount ?? 0),
            0
          );

        return {
          name: getOrgMeta(orgCode).name,
          value: sales,
          color: getOrgMeta(orgCode).colorHex,
        };
      });

    const totalRevenueShare = orgSalesShareFromDB.reduce(
      (sum, org) => sum + org.value,
      0
    );

  const exportCurrentReport = () => {
    const rows = [
      ['Product ID', 'Organization Code', 'Quantity', 'Amount', 'Payment Method', 'Date', 'Status'],
      ...filteredOrders.map((order) => [
        order.product_id ?? '',
        reportData.organizations.find((org) => org.id === order.organization_id)?.org_code ?? '',
        Number(order.quantity ?? 0),
        Number(order.total_amount ?? 0),
        order.payment_method ?? '',
        order.order_date ?? '',
        order.status ?? '',
      ]),
    ];
    exportCsv(`drymunch-${activeReport}-report.csv`, rows);
    void logActivity(`Exported ${activeReport} report as CSV`);
  };

  const exportSalesTrend = () => {
    exportCsv('drymunch-sales-trend.csv', [
      ['Month', ...reportData.organizations.map((org) => org.org_code ?? org.id)],
      ...monthlySalesFromDB.map((month) => [
        month.month,
        ...reportData.organizations.map((org) => {
          const key = org.org_code as keyof typeof month;
          return Number(month[key] ?? 0);
        }),
      ]),
    ]);
    void logActivity('Exported sales trend as CSV');
  };

  const exportPaymentMethods = () => {
    exportCsv('drymunch-transaction-methods.csv', [
      ['Payment Method', 'Transaction Count'],
      ...paymentMethodDataFromDB.map((item) => [item.name, item.value]),
    ]);
    void logActivity('Exported transaction payment methods as CSV');
  };

  const exportPdf = () => {
    void logActivity(`Printed ${activeReport} report to PDF`);
    window.print();
  };

  return (
    <div className="space-y-6 animate-fadeIn">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <h2 style={{ fontFamily: 'Outfit', fontSize: 20, fontWeight: 700, color: '#0F172A', margin: 0 }}>Reports & Analytics</h2>
          <p style={{ fontFamily: 'Inter', fontSize: 13, color: '#64748B', marginTop: 4 }}>
            Centralized intelligence across all Drymunch organizations
          </p>
        </div>
        <div className="flex gap-2">
<div className="relative">
            <button
              type="button"
              onClick={() => setIsDateFilterOpen(open => !open)}
              className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 shadow-sm transition hover:border-blue-300 hover:text-blue-700"
            >
              <CalendarDays size={15} />
              <Filter size={14} />
              Filter
              {activeDateFilterCount > 0 && (
                <span className="ml-1 rounded-full bg-blue-100 px-2 py-0.5 text-xs font-bold text-blue-700">{activeDateFilterCount}</span>
              )}
            </button>
            {isDateFilterOpen && (
              <div className="absolute right-0 top-full z-40 mt-2 w-[min(90vw,560px)] rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
                <div className="mb-4 flex items-start justify-between gap-3">
                  <div>
                    <h3 style={{ fontFamily: 'Outfit', fontSize: 16, fontWeight: 700, color: '#1E293B', margin: 0 }}>Filter Reports</h3>
                    <p style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginTop: 3 }}>Choose a custom date range or use the quick filters across date-based reports and charts.</p>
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
                  <input type="date" min="2023-01-01" max={todayDateInputValue} value={draftDateFilter.startDate} onChange={event => setDraftDateFilter(current => ({ ...current, startDate: event.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700" aria-label="Reports filter starting date" />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold text-slate-600">To Date</span>
                  <input type="date" min={draftDateFilter.startDate || '2023-01-01'} max={todayDateInputValue} value={draftDateFilter.endDate} onChange={event => setDraftDateFilter(current => ({ ...current, endDate: event.target.value }))} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700" aria-label="Reports filter ending date" />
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
                  <button type="button" onClick={() => { setDraftDateFilter(DEFAULT_REPORT_DATE_FILTER); setAppliedDateFilter(DEFAULT_REPORT_DATE_FILTER); setIsDateFilterOpen(false); }} className="rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100">Reset to Jan 2023–Today</button>
                  <button type="button" disabled={draftDateRangeIncomplete || draftDateRangeInvalid} onClick={() => { setAppliedDateFilter(draftDateFilter); setIsDateFilterOpen(false); }} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">Apply Filter</button>
                </div>
              </div>
            )}
          </div>
          <button
            onClick={exportCurrentReport}
            className="flex items-center gap-2 rounded-xl border border-blue-200 px-3 py-2 text-sm font-semibold text-blue-700 transition-all hover:bg-blue-50"
          >
            <Download size={14} /> Export CSV
          </button>
          <button
            onClick={exportPdf}
            className="flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-all hover:opacity-90"
            style={{ background: 'linear-gradient(135deg, #2563EB, #1D4ED8)', color: '#F5F8FF', fontFamily: 'Outfit' }}
          >
            <Download size={14} /> Print / Save PDF
          </button>
        </div>
      </div>

      {dataWarning && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          {dataWarning}
        </div>
      )}

      {/* Report type selector */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
        {REPORT_TYPES.map(r => {
          const Icon = r.icon;
          return (
            <button
              key={r.id}
              onClick={() => setActiveReport(r.id)}
              className="rounded-xl p-3 text-center transition-all"
              style={{
                background: activeReport === r.id ? 'rgba(37,99,235,0.12)' : '#FFFFFF',
                border: activeReport === r.id ? '1px solid rgba(37,99,235,0.35)' : '1px solid #E2E8F0',
                color: activeReport === r.id ? '#2563EB' : '#64748B',
              }}
            >
              <Icon size={18} className="mx-auto mb-1.5" />
              <div style={{ fontFamily: 'Inter', fontSize: 11, fontWeight: 600 }}>{r.label}</div>
            </button>
          );
        })}
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: 'Total Revenue', val: fmt(totalSales), color: '#2563EB', sub: dateRangeLabel },
          { label: 'Total Orders', val: totalOrders.toLocaleString(), color: '#8B5CF6', sub: 'transactions' },
          { label: 'Active Customer Profiles', val: activeCustomers.toLocaleString(), color: '#22C55E', sub: 'source profile records' },
          { label: 'Products Listed', val: orgProducts.length, color: '#3B82F6', sub: 'SKUs' },
        ].map(s => (
          <div key={s.label} className="rounded-xl p-4" style={{ background: '#FFFFFF', border: `1px solid ${s.color}20` }}>
            <div style={{ fontFamily: 'Outfit', fontSize: 22, fontWeight: 800, color: s.color }}>{s.val}</div>
            <div style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginTop: 3 }}>{s.label}</div>
            <div style={{ fontFamily: 'Inter', fontSize: 11, color: '#94A3B8', marginTop: 1 }}>{s.sub}</div>
          </div>
        ))}
      </div>

      {/* Main charts */}
      {activeReport === 'sales' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <SectionCard className="lg:col-span-2">
            <div className="flex items-center justify-between mb-5">
              <div>
                <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B', margin: 0 }}>
                  {orgTab === 'all' ? 'Consolidated' : getOrgMeta(orgTab, organizationTabs.find((org) => org.value === orgTab)?.label).name} Sales Trend
                </h3>
                <p style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginTop: 2 }}>{dateRangeLabel} · {olapLevel === 'year' ? 'Yearly' : olapLevel === 'month' ? 'Monthly' : 'Daily'} view</p>
              </div>
              <button onClick={exportSalesTrend} className="px-3 py-1.5 rounded-lg text-xs font-semibold" style={{ background: 'rgba(37,99,235,0.1)', color: '#2563EB', border: '1px solid rgba(37,99,235,0.25)', fontFamily: 'Inter' }}>
                <Download size={12} className="inline mr-1" />CSV
              </button>
            </div>
            <div className="mb-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    type="button"
                    disabled={olapYear === null}
                    onClick={() => { setOlapYear(null); setOlapMonth(null); setOlapLevel('year'); }}
                    className="font-semibold text-blue-700 hover:underline disabled:cursor-default disabled:text-slate-700 disabled:no-underline"
                  >
                    All years
                  </button>
                  {olapYear !== null && (
                    <>
                      <span className="text-slate-300">/</span>
                      <button
                        type="button"
                        onClick={() => { setOlapMonth(null); setOlapLevel('month'); }}
                        className={`font-semibold hover:underline ${olapMonth === null ? 'text-slate-700' : 'text-blue-700'}`}
                      >
                        {olapYear}
                      </button>
                    </>
                  )}
                  {olapMonth !== null && (
                    <>
                      <span className="text-slate-300">/</span>
                      <button
                        type="button"
                        onClick={() => { setOlapMonth(null); setOlapLevel('month'); }}
                        className={`font-semibold hover:underline ${olapLevel === 'day' ? 'text-blue-700' : 'text-slate-700'}`}
                        aria-label="Roll up to monthly summary"
                      >
                        {new Date(olapYear as number, olapMonth - 1).toLocaleDateString('en-US', { month: 'long' })}
                      </button>
                    </>
                  )}
                </div>
                <span className="text-xs text-slate-400">
                  {olapLevel === 'day' ? 'Daily view' : 'Click a point on the chart to see more detail'}
                </span>
              </div>

              <div className={"grid grid-cols-1 gap-2 sm:grid-cols-2 " + (olapLevel === "day" ? "lg:grid-cols-5" : "lg:grid-cols-4")}>
                <label className="text-xs text-slate-600">
                  Organization
                  <select value={orgTab} onChange={event => setOrgTab(event.target.value)} className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
                    {organizationTabs.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </label>
                <label className="text-xs text-slate-600">
                  Order status
                  <select value={olapStatus} onChange={event => setOlapStatus(event.target.value)} className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
                    <option value="all">All statuses</option>
                    {['Completed', 'Processing', 'Pending', 'Cancelled'].map(status => <option key={status} value={status}>{status}</option>)}
                  </select>
                </label>
                <label className="text-xs text-slate-600">
                  Chart view
                  <select
                    value={olapLevel}
                    onChange={event => {
                      const level = event.target.value as 'year' | 'month' | 'day';
                      setOlapLevel(level);
                      if (level !== 'day') {
                        setOlapYear(null);
                        setOlapMonth(null);
                      } else if (olapYear === null || olapMonth === null) {
                        setOlapYear(null);
                        setOlapMonth(null);
                      }
                    }}
                    className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700"
                    aria-label="Choose chart time level"
                  >
                    <option value="year">Yearly</option>
                    <option value="month">Monthly</option>
                    <option value="day">Daily</option>
                  </select>
                </label>
                {olapLevel === 'day' && (
                  <label className="text-xs text-slate-600">
                    Month
                    <select
                      value={olapYear !== null && olapMonth !== null ? String(olapYear) + '-' + String(olapMonth).padStart(2, '0') : ''}
                      onChange={event => {
                        const parts = event.target.value.split('-').map(Number);
                        const year = parts[0];
                        const month = parts[1];
                        if (!year || !month) return;
                        setOlapYear(year);
                        setOlapMonth(month);
                      }}
                      disabled={olapMonthOptions.length === 0}
                      className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 disabled:cursor-not-allowed disabled:bg-slate-100"
                      aria-label="Select month for daily sales chart"
                    >
                      <option value="">
                        {olapMonthOptions.length ? 'Select a month' : 'No months available'}
                      </option>
                      {olapMonthOptions.map(option => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="text-xs text-slate-600">
                  Chart value
                  <select value={olapMetric} onChange={event => setOlapMetric(event.target.value as 'revenue' | 'orders')} className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
                    <option value="revenue">Completed revenue</option>
                    <option value="orders">Order count</option>
                  </select>
                </label>
              </div>
            </div>

            {olapLevel === 'day' && (olapYear === null || olapMonth === null) ? (
              <div className="py-10 text-center text-sm text-slate-500">
                Select a month above to display its daily sales trend.
              </div>
            ) : olapSeriesRows.length ? (
              <ResponsiveContainer width="100%" height={250}>
                <AreaChart
                  data={olapSeriesRows}
                  margin={{ top: 8, right: 12, bottom: 4, left: 4 }}
                  onClick={(event: any) => {
                    const key = event?.activePayload?.[0]?.payload?.key;
                    if (key && olapLevel !== 'day') selectOlapBucket(String(key));
                  }}
                  style={{ cursor: olapLevel === 'day' ? 'default' : 'pointer' }}
                >
                  <defs>
                    {selectedReportOrganizations.map(organization => {
                      const orgCode = organization.org_code ?? '';
                      const color = getOrgMeta(orgCode, organization.organization_name ?? undefined).colorHex;
                      return (
                        <linearGradient key={organization.id} id={`olap-grad-${orgCode}`} x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor={color} stopOpacity={0.25} />
                          <stop offset="95%" stopColor={color} stopOpacity={0} />
                        </linearGradient>
                      );
                    })}
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" />
                  <XAxis dataKey="label" tick={{ fill: '#64748B', fontSize: 11, fontFamily: 'Inter' }} axisLine={false} tickLine={false} />
                  <YAxis
                    allowDecimals={olapMetric === 'revenue'}
                    tickFormatter={value => olapMetric === 'revenue' ? `₱${(Number(value) / 1000).toFixed(0)}k` : Number(value).toLocaleString()}
                    tick={{ fill: '#64748B', fontSize: 10, fontFamily: 'Inter' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{ background: '#FFFFFF', border: '1px solid #CBD5E1', borderRadius: 8, fontFamily: 'Inter', fontSize: 12 }}
                    formatter={(value: any, name: any) => [
                      olapMetric === 'revenue' ? fmt(value) : Number(value).toLocaleString(),
                      olapMetric === 'revenue'
                        ? getOrgMeta(String(name)).name
                        : `${getOrgMeta(String(name)).name} orders`,
                    ]}
                    labelStyle={{ color: '#1E293B', fontWeight: 600 }}
                  />
                  {selectedReportOrganizations.map(organization => {
                    const orgCode = organization.org_code ?? '';
                    const color = getOrgMeta(orgCode, organization.organization_name ?? undefined).colorHex;
                    return (
                      <Area
                        key={organization.id}
                        type="monotone"
                        dataKey={orgCode}
                        name={orgCode}
                        stroke={color}
                        strokeWidth={2.5}
                        fill={`url(#olap-grad-${orgCode})`}
                        dot={{ fill: color, r: 3, strokeWidth: 0 }}
                        activeDot={{ r: 5 }}
                        connectNulls
                      />
                    );
                  })}
                  <Legend formatter={(value) => getOrgMeta(String(value)).name} wrapperStyle={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B' }} />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <p className="py-10 text-center text-sm text-slate-500">No orders match the selected filters.</p>
            )}
          </SectionCard>

          <SectionCard>
            <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B', marginBottom: 16 }}>Revenue Share</h3>
            <ResponsiveContainer width="100%" height={180}>
              <PieChart>
                <Pie data={orgSalesShareFromDB} dataKey="value" cx="50%" cy="50%" outerRadius={75} innerRadius={45} paddingAngle={3}>
                  {orgSalesShareFromDB.map((entry, i) => <Cell key={i} fill={entry.color} strokeWidth={0} />)}
                </Pie>
                <Tooltip contentStyle={{ background: '#FFFFFF', border: '1px solid #CBD5E1', borderRadius: 8, fontFamily: 'Inter', fontSize: 12 }} formatter={(v: any) => [fmt(v), 'Sales']} />
              </PieChart>
            </ResponsiveContainer>
            <div className="space-y-2.5 mt-3">
              {orgSalesShareFromDB.map(o => (
                <div key={o.name} className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full" style={{ background: o.color }} />
                    <span style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B' }}>{o.name.replace('Dried ', '').replace(' Snacks', '')}</span>
                  </div>
                  <div className="text-right">
                    <div style={{ fontFamily: 'JetBrains Mono', fontSize: 12, color: '#1E293B' }}>{fmt(o.value)}</div>
                    <div style={{ fontFamily: 'Inter', fontSize: 10, color: '#64748B' }}>
                      {totalRevenueShare > 0
                        ? Math.round((o.value / totalRevenueShare) * 100)
                          : 0}%</div>
                  </div>
                </div>
              ))}
            </div>
          </SectionCard>
        </div>
      )}

      {activeReport === 'customer' && (
        <SectionCard>
          <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B', marginBottom: 4 }}>Customer Growth Trend</h3>
          <p style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginBottom: 16 }}>{dateRangeLabel} · Cumulative customer profiles in the selected period (Dried Snacks and Dried Fish use first recorded order date)</p>
          <p style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B', marginBottom: 12 }}>
            Dried Fish customer profiles are classified as live in Central; original source classifications are retained in sync metadata.
          </p>
          <ResponsiveContainer width="100%" height={280}>
            <LineChart data={customerGrowthFromDB}>
              <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" />
              <XAxis dataKey="month" tick={{ fill: '#64748B', fontSize: 11, fontFamily: 'Inter' }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fill: '#64748B', fontSize: 10, fontFamily: 'Inter' }} axisLine={false} tickLine={false} />
              <Tooltip contentStyle={{ background: '#FFFFFF', border: '1px solid #CBD5E1', borderRadius: 8, fontFamily: 'Inter', fontSize: 12 }} />
              <Legend formatter={(v) => getOrgMeta(String(v)).name} wrapperStyle={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B' }} />
              {selectedReportOrganizations.map((organization) => {
                const orgCode = organization.org_code ?? '';
                const color = getOrgMeta(orgCode, organization.organization_name ?? undefined).colorHex;
                return <Line
                  key={organization.id}
                  type="monotone"
                  dataKey={orgCode}
                  stroke={color}
                  strokeWidth={2.5}
                  dot={{ fill: color, r: 4, strokeWidth: 0 }}
                />;
              })}
            </LineChart>
          </ResponsiveContainer>
        </SectionCard>
      )}

      {activeReport === 'product' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <SectionCard>
            <div className="flex items-center justify-between gap-3 mb-4">
              <div>
                <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B', margin: 0 }}>Top Products by Revenue</h3>
                <p style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B', marginTop: 3 }}>Completed orders · {dateRangeLabel}</p>
              </div>
            </div>
            <div className="space-y-3">
              {topProductsFromDB.length > 0 ? (
                topProductsFromDB.map((product, index) => (
                  <div key={product.name + product.orgCode} className="flex items-center gap-3">
                    <div
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-sm font-bold"
                      style={{ background: '#E2E8F0', color: '#64748B', fontFamily: 'JetBrains Mono', flexShrink: 0 }}
                    >
                      {index + 1}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span style={{ fontFamily: 'Inter', fontSize: 13, fontWeight: 600, color: '#1E293B' }}>{product.name}</span>
                        <span style={{ fontFamily: 'JetBrains Mono', fontSize: 12, color: '#2563EB' }}>{fmt(product.sales)}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <OrgBadge org={product.orgCode as OrgId} />
                        <span style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B' }}>{product.units.toLocaleString()} units sold</span>
                        <div className="flex-1 h-1.5 rounded-full" style={{ background: '#E2E8F0' }}>
                          <div
                            className="h-1.5 rounded-full"
                            style={{ width: `${(product.sales / maxProductRevenue) * 100}%`, background: getOrgMeta(product.orgCode).colorHex }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                ))
              ) : (
                <p style={{ fontFamily: 'Inter', fontSize: 13, color: '#64748B' }}>
                  No completed product sales found for this organization and date filter.
                </p>
              )}
            </div>
          </SectionCard>

          <SectionCard>
            <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B', marginBottom: 4 }}>Products by Organization</h3>
            <p style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B', marginBottom: 12 }}>Registered products from Supabase</p>
            {productsByOrgFromDB.length > 0 ? (
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={productsByOrgFromDB}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
                  <XAxis dataKey="name" tick={{ fill: '#64748B', fontSize: 11, fontFamily: 'Inter' }} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fill: '#64748B', fontSize: 10, fontFamily: 'Inter' }} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={{ background: '#FFFFFF', border: '1px solid #CBD5E1', borderRadius: 8, fontFamily: 'Inter', fontSize: 12 }} />
                  <Bar dataKey="products" name="Products" radius={[4, 4, 0, 0]}>
                    {productsByOrgFromDB.map((item) => <Cell key={item.name} fill={item.color} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <p style={{ fontFamily: 'Inter', fontSize: 13, color: '#64748B' }}>
                No products found for this organization filter.
              </p>
            )}
          </SectionCard>
        </div>
      )}

      {activeReport === 'inventory' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[
              { label: 'Total Units', value: totalInventoryUnits.toLocaleString(), color: '#06B6D4' },
              { label: 'In Stock', value: inStockInventoryCount.toLocaleString(), color: '#22C55E' },
              { label: 'Low Stock', value: lowStockInventoryCount.toLocaleString(), color: '#F97316' },
              { label: 'Out of Stock', value: outOfStockInventoryCount.toLocaleString(), color: '#EF4444' },
            ].map((item) => (
              <div key={item.label} className="rounded-xl p-4" style={{ background: '#FFFFFF', border: `1px solid ${item.color}20` }}>
                <div style={{ fontFamily: 'Outfit', fontSize: 24, fontWeight: 800, color: item.color }}>{item.value}</div>
                <div style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginTop: 3 }}>{item.label}</div>
              </div>
            ))}
          </div>

          <SectionCard>
            <div className="mb-5">
              <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B', margin: 0 }}>
                Inventory Distribution by Organization
              </h3>
              <p style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginTop: 3 }}>
                Actual stock quantities from Supabase
              </p>
            </div>
            <ResponsiveContainer width="100%" height={280}>
              <BarChart data={inventoryByOrgFromDB}>
                <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
                <XAxis dataKey="name" tick={{ fill: '#64748B', fontSize: 11, fontFamily: 'Inter' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fill: '#64748B', fontSize: 10, fontFamily: 'Inter' }} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={{ background: '#FFFFFF', border: '1px solid #CBD5E1', borderRadius: 8, fontFamily: 'Inter', fontSize: 12 }} formatter={(value: any) => [Number(value).toLocaleString(), 'Units']} />
                <Bar dataKey="value" name="Stock Units" radius={[4, 4, 0, 0]}>
                  {inventoryByOrgFromDB.map((item) => <Cell key={item.name} fill={item.fill} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </SectionCard>

          <SectionCard>
            <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B', marginBottom: 4 }}>
              Low &amp; Out-of-Stock Products
            </h3>
            <p style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginBottom: 16 }}>
              Products with 30 units or fewer, based on current inventory records
            </p>
            <div className="space-y-3">
              {stockAlertsFromDB.length > 0 ? (
                stockAlertsFromDB.map((item, index) => (
                  <div key={item.id + '-' + index} className="flex items-center justify-between gap-3 rounded-lg px-3 py-3" style={{ background: '#F8FAFC', border: '1px solid #E2E8F0' }}>
                    <div className="min-w-0">
                      <div style={{ fontFamily: 'Inter', fontSize: 13, fontWeight: 600, color: '#1E293B' }}>{item.name}</div>
                      <div className="flex items-center gap-2 mt-1">
                        {item.orgCode ? (
                          <OrgBadge org={item.orgCode as OrgId} />
                        ) : (
                          <span style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B' }}>Organization unavailable</span>
                        )}
                        <span style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B' }}>
                          {item.quantity === 0 ? 'Out of Stock' : 'Low Stock'}
                        </span>
                      </div>
                    </div>
                    <div className="text-right flex-shrink-0">
                      <div style={{ fontFamily: 'JetBrains Mono', fontSize: 15, fontWeight: 700, color: item.quantity === 0 ? '#EF4444' : '#F97316' }}>{item.quantity}</div>
                      <div style={{ fontFamily: 'Inter', fontSize: 10, color: '#64748B' }}>units left</div>
                    </div>
                  </div>
                ))
              ) : (
                <p style={{ fontFamily: 'Inter', fontSize: 13, color: '#64748B' }}>
                  No low-stock or out-of-stock products found for this organization filter.
                </p>
              )}
            </div>
          </SectionCard>
        </div>
      )}

      {activeReport === 'transaction' && (
        <SectionCard>
          <div className="flex items-center justify-between mb-5">
            <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B', margin: 0 }}>
              Transaction Volume by Method
            </h3>
            <button onClick={exportPaymentMethods} className="px-3 py-1.5 rounded-lg text-xs font-semibold" style={{ background: 'rgba(37,99,235,0.1)', color: '#2563EB', border: '1px solid rgba(37,99,235,0.25)', fontFamily: 'Inter' }}>
              <Download size={12} className="inline mr-1" />Export CSV
            </button>
          </div>
          {paymentMethodDataFromDB.length > 0 ? (
            <ResponsiveContainer width="100%" height={280}>
              <BarChart data={paymentMethodDataFromDB}>
                <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
                <XAxis dataKey="name" tick={{ fill: '#64748B', fontSize: 11, fontFamily: 'Inter' }} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fill: '#64748B', fontSize: 10, fontFamily: 'Inter' }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{ background: '#FFFFFF', border: '1px solid #CBD5E1', borderRadius: 8, fontFamily: 'Inter', fontSize: 12 }}
                  formatter={(value: any) => [Number(value).toLocaleString(), 'Transactions']}
                />
                <Bar dataKey="value" name="Transactions" radius={[4, 4, 0, 0]}>
                  {paymentMethodDataFromDB.map((item) => <Cell key={item.name} fill={item.fill} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <p style={{ fontFamily: 'Inter', fontSize: 13, color: '#64748B', padding: '24px 0' }}>
              No transactions found for this organization and date filter.
            </p>
          )}
        </SectionCard>
      )}
    </div>
  );
}