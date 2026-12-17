export type OrgId = 'DSN' | 'BEV' | 'DRF';

export const ORG_META: Record<OrgId, { name: string; inCharge: string[]; color: string; colorHex: string; shortName: string }> = {
  DSN: { name: 'Dried Snacks', inCharge: ['Xervy Dusaran'], color: 'org-snacks', colorHex: '#22C55E', shortName: 'Dried Snacks' },
  BEV: { name: 'Beverages', inCharge: [], color: 'org-beverages', colorHex: '#F97316', shortName: 'Beverages' },
  DRF: { name: 'Dried Fish', inCharge: [], color: 'org-dried-fish', colorHex: '#EF4444', shortName: 'Dried Fish' },
};

export const organizations = [
  { id: 'ORG-001', orgId: 'DSN' as OrgId, name: 'Dried Snacks', inCharge: 'Xervy Dusaran', products: 4, customers: 520, sales: 285400, status: 'Active' },
];

export const products = [
  { id: 'PRD-1001', name: 'Dried Mango', org: 'DSN' as OrgId, category: 'Dried Fruit', price: 155.00, stock: 320, status: 'Active' },
  { id: 'PRD-1002', name: 'Banana Chips', org: 'DSN' as OrgId, category: 'Dried Fruit', price: 85.00, stock: 210, status: 'Active' },
  { id: 'PRD-1003', name: 'Dried Okra', org: 'DSN' as OrgId, category: 'Dried Vegetable', price: 95.00, stock: 18, status: 'Low Stock' },
  { id: 'PRD-1004', name: 'Dried Potato', org: 'DSN' as OrgId, category: 'Dried Vegetable', price: 75.00, stock: 480, status: 'Active' },
];

export const customers = [
  { id: 'CUS-0101', name: 'Ana Reyes', org: 'DSN' as OrgId, contact: '09171234567', email: 'ana.reyes@email.com', totalOrders: 24, totalSpending: 8640, status: 'Active' },
  { id: 'CUS-0102', name: 'Carlo Santos', org: 'DSN' as OrgId, contact: '09189876543', email: 'carlo.s@gmail.com', totalOrders: 18, totalSpending: 5400, status: 'Active' },
  { id: 'CUS-0103', name: 'Maria Dela Cruz', org: 'DSN' as OrgId, contact: '09201122334', email: 'mdc@outlook.com', totalOrders: 31, totalSpending: 12240, status: 'Active' },
  { id: 'CUS-0104', name: 'Jose Villanueva', org: 'DSN' as OrgId, contact: '09155667788', email: 'josev@email.com', totalOrders: 7, totalSpending: 1890, status: 'Inactive' },
];

export const transactions = [
  { id: 'TXN-241201', org: 'DSN' as OrgId, customer: 'Ana Reyes', product: 'Dried Mango', qty: 5, total: 775, payment: 'GCash', date: '2026-12-01', status: 'Completed' },
  { id: 'TXN-241204', org: 'DSN' as OrgId, customer: 'Maria Dela Cruz', product: 'Dried Potato', qty: 10, total: 750, payment: 'Maya', date: '2026-12-02', status: 'Completed' },
  { id: 'TXN-241207', org: 'DSN' as OrgId, customer: 'Carlo Santos', product: 'Banana Chips', qty: 2, total: 170, payment: 'Cash', date: '2026-12-04', status: 'Completed' },
  { id: 'TXN-241210', org: 'DSN' as OrgId, customer: 'Ana Reyes', product: 'Dried Okra', qty: 3, total: 285, payment: 'Cash', date: '2026-12-05', status: 'Completed' },
];

export const inventory = [
  ...products.map((product, index) => ({
    product: product.name,
    org: product.org,
    currentStock: product.stock,
    reorderLevel: product.org === 'BEV' ? 50 : 30,
    lastUpdated: `2026-12-${String(6 - (index % 5)).padStart(2, '0')}`,
  })),
];

export const staff = [
  { id: 'STF-001', name: 'Xervy Dusaran', org: 'DSN' as OrgId, role: 'Organization Manager', email: 'xervy@drymunch.com', contact: '09171001001', status: 'Active', lastLogin: '2026-12-06 09:14' },
  { id: 'STF-002', name: 'Rina Flores', org: 'DSN' as OrgId, role: 'Inventory Staff', email: 'rina@drymunch.com', contact: '09171001002', status: 'Active', lastLogin: '2026-12-06 08:42' },
  { id: 'STF-003', name: 'Paolo Ramos', org: 'DSN' as OrgId, role: 'Sales Staff', email: 'paolo@drymunch.com', contact: '09171001003', status: 'Active', lastLogin: '2026-12-05 16:20' },
  { id: 'STF-004', name: 'Mika Santos', org: 'DSN' as OrgId, role: 'Production Staff', email: 'mika@drymunch.com', contact: '09171001004', status: 'Inactive', lastLogin: '2026-12-03 14:10' },
];

export const activityLogs = [];

export const monthlySalesData = [
  { month: 'Jul', DSN: 38000, BEV: 0, DRF: 0 },
  { month: 'Aug', DSN: 42000, BEV: 0, DRF: 0 },
  { month: 'Sep', DSN: 48000, BEV: 0, DRF: 0 },
  { month: 'Oct', DSN: 52000, BEV: 0, DRF: 0 },
  { month: 'Nov', DSN: 56000, BEV: 0, DRF: 0 },
  { month: 'Dec', DSN: 48000, BEV: 0, DRF: 0 },
];

export const orgSalesShare = [
  { name: 'Dried Snacks', value: 285400, color: '#22C55E' },
];

export const notifications = [
  { id: 1, type: 'warning', title: 'Low Stock Alert', message: 'Dried Okra (DSN) has only 18 units remaining — below reorder level.', time: '2 hours ago', read: false, org: 'DSN' as OrgId },
  { id: 6, type: 'success', title: 'Report Generated', message: 'December Consolidated Sales Report has been generated and is ready for download.', time: '1 day ago', read: true, org: null },
  { id: 8, type: 'info', title: 'Stock Updated', message: 'Dried Potato (DSN) inventory was recently replenished.', time: '3 days ago', read: true, org: 'DSN' as OrgId },
];

export type ExternalOrganizationDataSource = 'dried-snacks' | 'dried-fish' | 'beverages';

export function isOrganizationActive(
  organization: { status?: string | null } | null | undefined
): boolean {
  return (organization?.status ?? 'Active').trim().toLowerCase() === 'active';
}

export function getActiveOrganizationIds<T extends { id: string; status?: string | null }>(
  organizations: T[]
): Set<string> {
  return new Set(organizations.filter(isOrganizationActive).map(organization => organization.id));
}

export const EXTERNAL_ORGANIZATION_SOURCES: ExternalOrganizationDataSource[] = [
  'dried-snacks',
  'dried-fish',
  'beverages',
];

type OrganizationSourceRecord = {
  id: string;
  org_code: string | null;
  in_charge_source?: string | null;
  created_at?: string | null;
};

const DEFAULT_EXTERNAL_ORGANIZATION_CODES: Record<ExternalOrganizationDataSource, string> = {
  'dried-snacks': 'DSN',
  'dried-fish': 'DRF',
  beverages: 'BEV',
};

export function isExternalOrganizationDataSource(
  value: string | null | undefined
): value is ExternalOrganizationDataSource {
  return EXTERNAL_ORGANIZATION_SOURCES.includes(value as ExternalOrganizationDataSource);
}

export function getOrganizationDataSource(
  orgCode: string,
  configuredSource?: string | null
): ExternalOrganizationDataSource | null {
  if (isExternalOrganizationDataSource(configuredSource)) return configuredSource;
  if (orgCode === 'DSN') return 'dried-snacks';
  if (orgCode === 'DRF') return 'dried-fish';
  if (orgCode === 'BEV') return 'beverages';
  return null;
}

/**
 * Resolves which central organization owns each connected external source.
 * An explicitly selected source wins over the legacy DSN/DRF/BEV code mapping.
 */
export function getOrganizationForExternalSource<T extends OrganizationSourceRecord>(
  organizations: T[],
  source: ExternalOrganizationDataSource
): T | undefined {
  const explicitlyAssigned = organizations
    .filter(org => org.in_charge_source === source)
    .sort((a, b) => {
      const aCreatedAt = a.created_at ? new Date(a.created_at).getTime() : 0;
      const bCreatedAt = b.created_at ? new Date(b.created_at).getTime() : 0;
      return bCreatedAt - aCreatedAt;
    });
  if (explicitlyAssigned.length > 0) return explicitlyAssigned[0];

  return organizations.find(org =>
    org.org_code === DEFAULT_EXTERNAL_ORGANIZATION_CODES[source] &&
    !isExternalOrganizationDataSource(org.in_charge_source)
  );
}

export function getAssignedExternalSourceForOrganization<T extends OrganizationSourceRecord>(
  organization: T,
  organizations: T[]
): ExternalOrganizationDataSource | null {
  const source = getOrganizationDataSource(
    organization.org_code ?? '',
    organization.in_charge_source
  );
  if (!source) return null;

  const sourceOwner = getOrganizationForExternalSource(organizations, source);
  return sourceOwner?.id === organization.id ? source : null;
}

export function getExternalOrganizationIds<T extends OrganizationSourceRecord>(
  organizations: T[]
): Set<string> {
  return new Set(
    EXTERNAL_ORGANIZATION_SOURCES
      .map(source => getOrganizationForExternalSource(organizations, source)?.id)
      .filter((id): id is string => Boolean(id))
  );
}

