import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { getActiveOrganizationIds } from '../data';
import type { OrgId } from '../data';
import { PageHeader, SearchBar, FilterSelect, OrgBadge, TableWrapper, Th, Td, Tr } from '../components/ui';
import Pagination from '../components/Pagination';
import { supabase } from '../lib/supabase';
import { fetchAllCentralRows } from '../lib/centralReplica';
import { logActivity } from '../lib/activityLogger';

type ActivityLog = {
  id: string;
  user_id: string | null;
  organization_id: string | null;
  action: string;
  module?: string;
  created_at: string;
  user: {
    full_name: string | null;
    role: string | null;
  } | null;
  organization: {
    org_code: string | null;
    organization_name: string | null;
  } | null;
};

type ExternalActivityResponse = {
  success?: boolean;
  error?: string;
  data?: {
    activityEvents?: Array<{
      id: string;
      module: string;
      action: string;
      actor_id?: string | null;
      actorName: string | null;
      actorRole: string | null;
      created_at: string;
    }>;
  };
};

const MODULE_FILTERS = [
  { value: 'all', label: 'All Modules' },
  { value: 'Reports', label: 'Reports' },
  { value: 'Inventory', label: 'Inventory' },
  { value: 'Transactions', label: 'Transactions' },
  { value: 'Products', label: 'Products' },
  { value: 'Customers', label: 'Customers' },
  { value: 'Organizations', label: 'Organizations' },
  { value: 'Staff', label: 'Staff & User Accounts' },
  { value: 'Audit Logs', label: 'Audit Logs & Exports' },
  { value: 'Settings', label: 'Settings' },
  { value: 'Authentication', label: 'Authentication' },
  { value: 'System', label: 'System' },
];

const MODULE_COLORS: Record<string, string> = {
  Reports: '#8B5CF6',
  Inventory: '#06B6D4',
  Transactions: '#2563EB',
  Products: '#3B82F6',
  Customers: '#22C55E',
  Organizations: '#0EA5E9',
  Staff: '#6366F1',
  'Audit Logs': '#A855F7',
  Settings: '#F97316',
  Authentication: '#EF4444',
  System: '#64748B',
};

function getModuleFromAction(action: string, sourceModule?: string) {
  const normalizedSourceModule = (sourceModule ?? '').trim().toLowerCase();

  // Normalize organization-specific source table names before applying action keywords.
  // Dried Fish uses orders, profiles, and inventory_movements as module names.
  if (normalizedSourceModule === 'orders') return 'Transactions';
  if (normalizedSourceModule === 'profiles') return 'Customers';
  if (normalizedSourceModule === 'inventory_movements') return 'Inventory';
  const value = `${action} ${sourceModule ?? ''}`.toLowerCase();

  if (/login|log in|logout|log out|sign in|sign out|authentication|password/.test(value)) return 'Authentication';
  if (/activity logs|audit log/.test(value)) return 'Audit Logs';
  if (/report|analytics/.test(value)) return 'Reports';
  if (/inventory|stock/.test(value)) return 'Inventory';
  if (/transaction|order|payment/.test(value)) return 'Transactions';
  if (/product/.test(value)) return 'Products';
  if (/customer/.test(value)) return 'Customers';
  if (/organization/.test(value)) return 'Organizations';
  if (/staff|user account|staff access/.test(value)) return 'Staff';
  if (/setting|profile/.test(value)) return 'Settings';

  return 'System';
}

function isViewOnlyActivity(action: string) {
  return /\b(viewed|opened|viewing|opening|navigated|navigation|visited|refreshed|searched|filtered|sorted|pagination)\b/i.test(action);
}

function formatTimestamp(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Invalid date' : date.toLocaleString();
}

function escapeCsv(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

export default function ActivityLogs() {
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [search, setSearch] = useState('');
  const [moduleFilter, setModuleFilter] = useState('all');
  const [orgFilter, setOrgFilter] = useState('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [organizationFilters, setOrganizationFilters] = useState([{ value: 'all', label: 'All Organizations' }]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [sourceWarning, setSourceWarning] = useState('');

  const fetchActivityLogs = useCallback(async () => {
    setLoading(true);
    setLoadError('');

    const [logsResult, organizationsResult] = await Promise.all([
      supabase
        .from('activity_logs')
        .select(`
          id,
          user_id,
          organization_id,
          action,
          created_at,
          user: user_accounts!activity_logs_user_id_fkey(full_name, role),
          organization: organizations!activity_logs_organization_id_fkey(org_code, organization_name)
        `)
        .order('created_at', { ascending: false }),
      supabase.from('organizations').select('id, org_code, organization_name, status, in_charge_source, created_at').order('organization_name'),
    ]);

    if (logsResult.error || organizationsResult.error) {
      setLoadError('Unable to load activity logs. Please check your connection and try again.');
      setLoading(false);
      return;
    }

    let replicaLogs: any[] = [];
    try {
      replicaLogs = await fetchAllCentralRows<any>((from, to) => supabase.from('central_activity_logs')
        .select('organization_id, source_id, module, action, actor_source_id, actor_name, actor_role, source_created_at, synced_at')
        .eq('is_current', true)
        .order('source_created_at', { ascending: false })
        .range(from, to));
    } catch (replicaError) {
      setLoadError(replicaError instanceof Error ? replicaError.message : 'Unable to load centralized organization activity.');
      setLoading(false);
      return;
    }

    const normalizedLogs: ActivityLog[] = (logsResult.data ?? []).map((log) => ({
      ...log,
      user: Array.isArray(log.user) ? log.user[0] ?? null : log.user,
      organization: Array.isArray(log.organization) ? log.organization[0] ?? null : log.organization,
    }));

    const sourceOrganizations = organizationsResult.data ?? [];
    const activeOrganizationIds = getActiveOrganizationIds(sourceOrganizations);
    const organizationById = new Map(sourceOrganizations.map(org => [org.id, org]));

    const externalLogs: ActivityLog[] = replicaLogs.flatMap(log => {
      const organization = organizationById.get(log.organization_id);
      if (!organization || !activeOrganizationIds.has(log.organization_id)) return [];

      // Hide generic order-update sync notices. Specific events such as order creation
      // and status changes are retained and provide the useful activity details.
      const isGenericOrderUpdate =
        (log.module ?? '').toLowerCase() === 'transactions' &&
        (/^order-updated-/i.test(log.source_id ?? '') ||
          /^order record last updated:/i.test(log.action ?? ''));
      if (isGenericOrderUpdate) return [];

      const code = organization.org_code ?? '';
      if (!['DSN', 'DRF', 'BEV'].includes(code)) return [];
      return [{
        id: `${code}-${log.source_id}`,
        user_id: log.actor_source_id ?? null,
        organization_id: log.organization_id,
        action: log.action ?? 'Activity recorded',
        module: log.module ?? undefined,
        created_at: log.source_created_at ?? log.synced_at,
        user: {
          full_name: log.actor_name?.trim() || 'Not Captured',
          role: log.actor_role?.trim() || (log.actor_name?.trim() ? 'Role not captured' : 'Not Captured'),
        },
        organization: {
          org_code: organization.org_code ?? null,
          organization_name: organization.organization_name ?? null,
        },
      }];
    });

    setSourceWarning('');
    setLogs([...normalizedLogs, ...externalLogs]
      .filter(log => !log.organization_id || activeOrganizationIds.has(log.organization_id))
      .filter(log => !isViewOnlyActivity(log.action))
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()));
    setOrganizationFilters([
      { value: 'all', label: 'All Organizations' },
      ...sourceOrganizations
        .filter(org => Boolean(org.org_code) && activeOrganizationIds.has(org.id))
        .map(org => ({ value: org.org_code as string, label: org.organization_name })),
    ]);
    setLoading(false);
  }, []);

  useEffect(() => {
    void fetchActivityLogs();
  }, [fetchActivityLogs]);

  const filtered = logs.filter((log) => {
    const module = getModuleFromAction(log.action, log.module);
    const userName = log.user?.full_name ?? 'System / API';
    const organizationName = log.organization?.organization_name ?? 'System';
    const organizationCode = log.organization?.org_code ?? '';

    const searchValue = search.toLowerCase();
    const matchSearch =
      userName.toLowerCase().includes(searchValue) ||
      log.action.toLowerCase().includes(searchValue) ||
      organizationName.toLowerCase().includes(searchValue) ||
      organizationCode.toLowerCase().includes(searchValue);

    const matchModule = moduleFilter === 'all' || module === moduleFilter;
    const matchOrganization = orgFilter === 'all' || organizationCode === orgFilter;

    return matchSearch && matchModule && matchOrganization;
  });

  const PAGE_SIZE = 20;
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const activePage = Math.min(currentPage, totalPages);
  const paginatedLogs = filtered.slice(
    (activePage - 1) * PAGE_SIZE,
    activePage * PAGE_SIZE,
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [search, moduleFilter, orgFilter]);

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  const handleExport = () => {
    const rows = [
      ['Log ID', 'Actor', 'Role', 'Action', 'Module', 'Organization', 'Timestamp'],
      ...filtered.map((log) => [
        log.id,
        log.user?.full_name ?? 'System / API',
        log.user?.role ?? 'System / Integration',
        log.action,
        getModuleFromAction(log.action, log.module),
        log.organization?.organization_name ?? 'System',
        formatTimestamp(log.created_at),
      ]),
    ];

    const csv = rows.map((row) => row.map((value) => escapeCsv(String(value))).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'drymunch-activity-logs.csv';
    link.click();
    URL.revokeObjectURL(url);
    void logActivity('Exported activity logs as CSV');
  };

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader
        title="Activity Logs"
        sub="Central Super Admin actions plus organization events. Actors are shown only when a source record identifies them."
        action={
          <div className="flex gap-2">
            <button
              onClick={() => void fetchActivityLogs()}
              disabled={loading}
              className="flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-semibold disabled:opacity-50"
              style={{ background: '#F8FAFC', border: '1px solid #DBEAFE', color: '#64748B', fontFamily: 'Inter' }}
            >
              <RefreshCw size={14} /> Refresh
            </button>
            <button
              onClick={handleExport}
              disabled={loading || filtered.length === 0}
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold disabled:opacity-50"
              style={{ background: '#F8FAFC', border: '1px solid #DBEAFE', color: '#64748B', fontFamily: 'Inter' }}
            >
              <Download size={14} /> Export Logs
            </button>
          </div>
        }
      />

      {sourceWarning && (
        <div className="rounded-xl px-4 py-3 text-sm" style={{ background: '#FFF7ED', border: '1px solid #FED7AA', color: '#9A3412', fontFamily: 'Inter' }}>
          {sourceWarning}
        </div>
      )}

      {/* Recent activity timeline */}
      <div className="rounded-xl p-5" style={{ background: '#FFFFFF', border: '1px solid #E2E8F0' }}>
        <div className="flex items-center justify-between mb-4">
          <h3 style={{ fontFamily: 'Outfit', fontSize: 14, fontWeight: 700, color: '#1E293B', margin: 0 }}>Recent Activity</h3>
          <span style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B' }}>Latest 5 entries</span>
        </div>

        {loading ? (
          <p style={{ fontFamily: 'Inter', fontSize: 13, color: '#64748B' }}>Loading activity logs...</p>
        ) : loadError ? (
          <p style={{ fontFamily: 'Inter', fontSize: 13, color: '#DC2626' }}>{loadError}</p>
        ) : filtered.length === 0 ? (
          <p style={{ fontFamily: 'Inter', fontSize: 13, color: '#64748B' }}>No activity records match the selected filters.</p>
        ) : (
          <div className="relative">
            <div className="absolute left-3.5 top-0 bottom-0 w-px" style={{ background: '#E2E8F0' }} />
            <div className="space-y-4">
              {filtered.slice(0, 5).map((log) => {
                const module = getModuleFromAction(log.action, log.module);
                const moduleColor = MODULE_COLORS[module] || '#2563EB';

                return (
                  <div key={log.id} className="flex gap-4 relative">
                    <div
                      className="w-7 h-7 rounded-full flex items-center justify-center flex-shrink-0 z-10"
                      style={{ background: `${moduleColor}20`, border: `2px solid ${moduleColor}` }}
                    >
                      <div className="w-1.5 h-1.5 rounded-full" style={{ background: moduleColor }} />
                    </div>
                    <div className="flex-1 pb-4" style={{ borderBottom: '1px solid #F8FAFC' }}>
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div style={{ fontFamily: 'Inter', fontSize: 13.5, fontWeight: 600, color: '#1E293B' }}>
                            {log.user?.full_name ?? 'System / API'}
                          </div>
                          <div style={{ fontFamily: 'Inter', fontSize: 13, color: '#64748B', marginTop: 2 }}>{log.action}</div>
                          <div className="flex items-center gap-2 mt-2">
                            <span
                              className="px-2 py-0.5 rounded-full text-xs font-semibold"
                              style={{ background: `${moduleColor}18`, color: moduleColor, fontFamily: 'Inter', border: `1px solid ${moduleColor}30` }}
                            >
                              {module}
                            </span>
                            {log.organization?.org_code ? (
                              <OrgBadge org={log.organization.org_code as OrgId} />
                            ) : (
                              <span style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B' }}>System-wide</span>
                            )}
                          </div>
                        </div>
                        <div className="text-right flex-shrink-0">
                          <div style={{ fontFamily: 'JetBrains Mono', fontSize: 11, color: '#64748B' }}>{formatTimestamp(log.created_at)}</div>
                          <div style={{ fontFamily: 'Inter', fontSize: 10, color: '#94A3B8', marginTop: 2 }}>{log.user?.role ?? 'System / Integration'}</div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3 items-center">
        <SearchBar value={search} onChange={setSearch} placeholder="Search actor, action, or organization..." />
        <FilterSelect value={moduleFilter} onChange={setModuleFilter} options={MODULE_FILTERS} />
        <FilterSelect value={orgFilter} onChange={setOrgFilter} options={organizationFilters} />
        <span style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginLeft: 'auto' }}>
          {filtered.length} log entries
        </span>
      </div>

      <TableWrapper>
        <table>
          <thead>
            <tr>
              <Th>Log ID</Th>
              <Th>Actor</Th>
              <Th>Action</Th>
              <Th>Module</Th>
              <Th>Organization</Th>
              <Th>Timestamp</Th>
              <Th>Role</Th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} style={{ padding: 24, textAlign: 'center', color: '#64748B', fontFamily: 'Inter', fontSize: 13 }}>Loading activity logs...</td></tr>
            ) : loadError ? (
              <tr><td colSpan={7} style={{ padding: 24, textAlign: 'center', color: '#DC2626', fontFamily: 'Inter', fontSize: 13 }}>{loadError}</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={7} style={{ padding: 24, textAlign: 'center', color: '#64748B', fontFamily: 'Inter', fontSize: 13 }}>No activity records found.</td></tr>
            ) : (
              paginatedLogs.map((log) => {
                const module = getModuleFromAction(log.action, log.module);
                const moduleColor = MODULE_COLORS[module] || '#2563EB';

                return (
                  <Tr key={log.id}>
                    <Td mono><span style={{ color: '#64748B' }}>{log.id.slice(0, 8)}</span></Td>
                    <Td>
                      <span style={{ fontFamily: 'Inter', fontWeight: 600, color: '#1E293B' }}>
                        {log.user?.full_name ?? 'System / API'}
                      </span>
                    </Td>
                    <Td>
                      <span style={{ fontFamily: 'Inter', fontSize: 12.5, color: '#64748B', maxWidth: 300, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {log.action}
                      </span>
                    </Td>
                    <Td>
                      <span
                        className="inline-flex px-2 py-0.5 rounded-full text-xs font-semibold"
                        style={{ background: `${moduleColor}15`, color: moduleColor, fontFamily: 'Inter', border: `1px solid ${moduleColor}30` }}
                      >
                        {module}
                      </span>
                    </Td>
                    <Td>
                      {log.organization?.org_code && ['DSN', 'BEV', 'DRF'].includes(log.organization.org_code) ? (
                        <OrgBadge org={log.organization.org_code as OrgId} />
                      ) : (
                        <span style={{ color: '#64748B', fontSize: 12 }}>System-wide</span>
                      )}
                    </Td>
                    <Td mono>{formatTimestamp(log.created_at)}</Td>
                    <Td><span style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B' }}>{log.user?.role ?? 'System / Integration'}</span></Td>
                  </Tr>
                );
              })
            )}
          </tbody>
        </table>
      </TableWrapper>
      <Pagination
        currentPage={activePage}
        totalItems={filtered.length}
        pageSize={PAGE_SIZE}
        onPageChange={setCurrentPage}
      />
    </div>
  );
}
