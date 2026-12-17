import { useCallback, useEffect, useState } from 'react';
import { Eye, PowerOff, Power } from 'lucide-react';
import { getAssignedExternalSourceForOrganization, getExternalOrganizationIds, ORG_META, isOrganizationActive } from '../data';
import type { OrgId } from '../data';
import { PageHeader, TableWrapper, Th, Td, Tr, StatusBadge, SearchBar, SectionCard, fmt } from '../components/ui';
import type { Screen } from '../components/Sidebar';
import { supabase } from '../lib/supabase';
import { fetchAllCentralRows } from '../lib/centralReplica';

interface Props {
  setScreen: (s: Screen) => void;
  setSelectedOrg: (id: string) => void;
}

interface OrganizationRow {
  id: string;
  organization_name: string;
  org_code: string;
  status: 'Active' | 'Inactive';
  created_at: string;
  products: number;
  customers: number;
  sales: number;
  inCharge: string[];
  inChargeSource: string | null;
  inChargeExternalUserId: string | null;
}

type ExternalPersonnelSource = 'dried-snacks' | 'dried-fish' | 'beverages';
type ExternalPersonnelOption = {
  id: string;
  name: string;
  email: string | null;
  role: string;
  source: ExternalPersonnelSource;
};

function isOrganizationAdmin(role: string | null | undefined, jobTitle?: string | null) {
  const normalizedRole = (role ?? '').trim().toLowerCase().replace(/[ -]+/g, '_');
  const normalizedTitle = (jobTitle ?? '').trim().toLowerCase();
  return ['admin', 'organization_admin', 'org_admin', 'owner'].includes(normalizedRole) ||
    /\b(admin|administrator|owner)\b/.test(normalizedTitle);
}

function isCompletedExternalOrder(status: string | null | undefined) {
  const value = (status ?? '').trim().toLowerCase().replace(/[_-]+/g, ' ');
  return ['completed', 'complete', 'delivered', 'fulfilled', 'paid'].includes(value);
}

export default function OrganizationManagement({ setScreen, setSelectedOrg }: Props) {
  const [search, setSearch] = useState('');
  const [orgs, setOrgs] = useState<OrganizationRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [busyOrgId, setBusyOrgId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [externalPersonnel, setExternalPersonnel] = useState<ExternalPersonnelOption[]>([]);

  const loadOrganizations = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      const [
        organizationsResult,
        centralProducts,
        centralCustomers,
        centralOrders,
        replicaProducts,
        replicaCustomers,
        replicaOrders,
        replicaStaff,
      ] = await Promise.all([
        supabase
          .from('organizations')
          .select('id, organization_name, org_code, status, created_at, in_charge_external_user_id, in_charge_source')
          .order('organization_name', { ascending: true }),
        fetchAllCentralRows<{ organization_id: string }>((from, to) =>
          supabase.from('products').select('organization_id').order('organization_id').range(from, to)
        ),
        fetchAllCentralRows<{ organization_id: string }>((from, to) =>
          supabase.from('customers').select('organization_id').order('organization_id').range(from, to)
        ),
        fetchAllCentralRows<{ organization_id: string; total_amount: number | null; status: string | null }>((from, to) =>
          supabase.from('orders').select('organization_id, total_amount, status').order('organization_id').range(from, to)
        ),
        fetchAllCentralRows<{ organization_id: string }>((from, to) =>
          supabase.from('central_products').select('organization_id').eq('is_current', true).order('organization_id').range(from, to)
        ),
        fetchAllCentralRows<{ organization_id: string }>((from, to) =>
          supabase.from('central_customers').select('organization_id').eq('is_current', true).order('organization_id').range(from, to)
        ),
        fetchAllCentralRows<{ organization_id: string; total_amount: number | null; status: string | null }>((from, to) =>
          supabase.from('central_orders').select('organization_id, total_amount, status').eq('is_current', true).order('organization_id').range(from, to)
        ),
        fetchAllCentralRows<{
          organization_id: string;
          source_id: string;
          full_name: string | null;
          email: string | null;
          role: string | null;
          status: string | null;
          source_record: Record<string, unknown> | null;
        }>((from, to) =>
          supabase.from('central_staff')
            .select('organization_id, source_id, full_name, email, role, status, source_record')
            .eq('is_current', true)
            .order('organization_id')
            .range(from, to)
        ),
      ]);

      if (organizationsResult.error) throw organizationsResult.error;

      const organizations = organizationsResult.data ?? [];
      const externallyManagedOrganizationIds = getExternalOrganizationIds(organizations);
      const organizationById = new Map(organizations.map(org => [org.id, org]));
      const isActiveExternalStaff = (status: string | null) =>
        (status ?? '').trim().toLowerCase() === 'active';

      const availableExternalPersonnel: ExternalPersonnelOption[] = replicaStaff.flatMap(person => {
        const organization = organizationById.get(person.organization_id);
        if (!organization || !externallyManagedOrganizationIds.has(person.organization_id)) return [];

        const source = getAssignedExternalSourceForOrganization(organization, organizations);
        if (!source || !isActiveExternalStaff(person.status)) return [];

        const sourceRecord = person.source_record && typeof person.source_record === 'object'
          ? person.source_record
          : {};
        const jobTitle = typeof sourceRecord.job_title === 'string' ? sourceRecord.job_title : null;
        if (!isOrganizationAdmin(person.role, jobTitle)) return [];

        return [{
          id: String(person.source_id),
          name: person.full_name?.trim() || 'Unnamed organization admin',
          email: person.email ?? null,
          role: 'Organization Admin',
          source,
        }];
      });
      setExternalPersonnel(availableExternalPersonnel);

      const formattedOrganizations: OrganizationRow[] = organizations.map(org => {
        const organizationDataSource = getAssignedExternalSourceForOrganization(org, organizations);
        const isExternalOrganization = Boolean(organizationDataSource);
        const organizationIsActive = isOrganizationActive(org);
        const assignedExternalUserId = String(org.in_charge_external_user_id ?? '');
        const assignedExternalPerson = assignedExternalUserId && organizationDataSource
          ? availableExternalPersonnel.find(person =>
              person.id === assignedExternalUserId && person.source === organizationDataSource
            )
          : undefined;
        const assignedUsers = organizationIsActive && assignedExternalPerson
          ? [assignedExternalPerson.name]
          : [];

        const productCount = isExternalOrganization
          ? replicaProducts.filter(product => product.organization_id === org.id).length
          : centralProducts.filter(product => product.organization_id === org.id).length;
        const customerCount = isExternalOrganization
          ? replicaCustomers.filter(customer => customer.organization_id === org.id).length
          : centralCustomers.filter(customer => customer.organization_id === org.id).length;
        const organizationOrders = isExternalOrganization
          ? replicaOrders.filter(order => order.organization_id === org.id)
          : centralOrders.filter(order => order.organization_id === org.id);

        const organizationSales = organizationOrders
          .filter(order => isExternalOrganization
            ? isCompletedExternalOrder(order.status)
            : String(order.status ?? '').trim().toLowerCase() === 'completed')
          .reduce((total, order) => total + Number(order.total_amount ?? 0), 0);

        return {
          id: org.id,
          organization_name: org.organization_name,
          org_code: org.org_code ?? '',
          status: isOrganizationActive(org) ? 'Active' : 'Inactive',
          created_at: org.created_at,
          products: organizationIsActive ? productCount : 0,
          customers: organizationIsActive ? customerCount : 0,
          sales: organizationIsActive ? organizationSales : 0,
          inCharge: assignedUsers,
          inChargeSource: organizationDataSource,
          inChargeExternalUserId: organizationDataSource ? org.in_charge_external_user_id ?? null : null,
        };
      });

      setOrgs(formattedOrganizations);
    } catch (loadError) {
      console.error('Organization loading error:', loadError);
      setError(loadError instanceof Error ? loadError.message : 'Unable to load organizations from Supabase.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOrganizations();
  }, [loadOrganizations]);

  const filtered = orgs.filter((org) => {
    const query = search.toLowerCase();
    return (
      org.organization_name.toLowerCase().includes(query) ||
      org.org_code.toLowerCase().includes(query) ||
      org.inCharge.join(' ').toLowerCase().includes(query)
    );
  });

  const toggleStatus = async (org: OrganizationRow) => {
    const nextStatus = org.status === 'Active' ? 'Inactive' : 'Active';
    const confirmation = window.confirm(
      `${nextStatus === 'Inactive' ? 'Deactivate' : 'Activate'} ${org.organization_name}?`
    );

    if (!confirmation) return;

    setBusyOrgId(org.id);
    setError(null);
    setNotice(null);

    try {
      const { error: updateError } = await supabase
        .from('organizations')
        .update({ status: nextStatus })
        .eq('id', org.id);

      if (updateError) throw updateError;

      setNotice(`${org.organization_name} is now ${nextStatus.toLowerCase()}.`);
      await loadOrganizations();
    } catch (statusError) {
      console.error('Organization status update error:', statusError);
      setError(statusError instanceof Error ? statusError.message : 'Unable to update organization status.');
    } finally {
      setBusyOrgId(null);
    }
  };

  const colorFor = (orgCode: string) =>
    ORG_META[orgCode as OrgId]?.colorHex ?? '#2563EB';

  return (
    <div className="space-y-6 animate-fadeIn">
      <PageHeader
        title="Organization Management"
        sub="Manage all Drymunch organizations"
      />

      {error && (
        <div className="rounded-xl px-4 py-3 text-sm" style={{ background: '#FEF2F2', color: '#B91C1C', border: '1px solid #FECACA' }}>
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl px-4 py-3 text-sm" style={{ background: '#F0FDF4', color: '#166534', border: '1px solid #BBF7D0' }}>
          {notice}
        </div>
      )}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {isLoading && orgs.length === 0 ? (
          <SectionCard><div className="text-sm" style={{ color: '#64748B' }}>Loading organizations...</div></SectionCard>
        ) : orgs.map((org) => {
          const color = colorFor(org.org_code);
          return (
            <SectionCard key={org.id}>
              <div className="flex items-center gap-3 mb-3">
                <div
                  className="w-10 h-10 rounded-lg flex items-center justify-center font-black text-xs"
                  style={{ background: `${color}18`, color, fontFamily: 'JetBrains Mono' }}
                >
                  {org.org_code || 'ORG'}
                </div>
                <div className="min-w-0">
                  <div style={{ fontFamily: 'Outfit', fontSize: 14, fontWeight: 700, color: '#1E293B' }}>{org.organization_name}</div>
                  <div style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B' }}>{org.org_code || 'No organization code'}</div>
                </div>
                <div className="ml-auto"><StatusBadge status={org.status} /></div>
              </div>
              <div className="grid grid-cols-3 gap-3 mt-3">
                <div className="text-center">
                  <div style={{ fontFamily: 'Outfit', fontSize: 18, fontWeight: 700, color }}>{org.status === 'Inactive' ? '—' : org.products}</div>
                  <div style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B' }}>Products</div>
                </div>
                <div className="text-center">
                  <div style={{ fontFamily: 'Outfit', fontSize: 18, fontWeight: 700, color }}>{org.status === 'Inactive' ? '—' : org.customers}</div>
                  <div style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B' }}>Registered Customers</div>
                </div>
                <div className="text-center">
                  <div style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color }}>{org.status === 'Inactive' ? '—' : fmt(org.sales)}</div>
                  <div style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B' }}>All-time Completed Sales</div>
                </div>
              </div>
            </SectionCard>
          );
        })}
      </div>

      <div>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h3 style={{ fontFamily: 'Outfit', fontSize: 15, fontWeight: 700, color: '#1E293B' }}>All Organizations</h3>
            <p style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', marginTop: 3 }}>
              {orgs.length} organization{orgs.length === 1 ? '' : 's'} registered
            </p>
          </div>
          <SearchBar value={search} onChange={setSearch} placeholder="Search organizations..." />
        </div>

        <TableWrapper>
          <table>
            <thead>
              <tr>
                <Th>Org Code</Th>
                <Th>Organization Name</Th>
                <Th>In-Charge</Th>
                <Th right>Products</Th>
                <Th right>Registered Customers</Th>
                <Th right>All-time Sales</Th>
                <Th>Status</Th>
                <Th>Actions</Th>
              </tr>
            </thead>
            <tbody>
              {isLoading && orgs.length === 0 ? (
                <Tr><Td>Loading organizations...</Td></Tr>
              ) : filtered.length === 0 ? (
                <Tr><Td>No organizations found.</Td></Tr>
              ) : filtered.map((org) => {
                const color = colorFor(org.org_code);
                return (
                  <Tr key={org.id}>
                    <Td mono><span style={{ color }}>{org.org_code || '—'}</span></Td>
                    <Td>
                      <div className="flex items-center gap-2.5">
                        <div className="w-2 h-6 rounded-full" style={{ background: color, flexShrink: 0 }} />
                        <span style={{ fontFamily: 'Inter', fontWeight: 600, color: '#1E293B' }}>{org.organization_name}</span>
                      </div>
                    </Td>
                    <Td>{org.status === 'Inactive' ? 'Hidden while inactive' : (org.inCharge.length ? org.inCharge.join(', ') : 'No personnel assigned')}</Td>
                    <Td right mono>{org.status === 'Inactive' ? '—' : org.products}</Td>
                    <Td right mono>{org.status === 'Inactive' ? '—' : org.customers}</Td>
                    <Td right mono><span style={{ color: '#2563EB' }}>{org.status === 'Inactive' ? '—' : fmt(org.sales)}</span></Td>
                    <Td><StatusBadge status={org.status} /></Td>
                    <Td>
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => { setSelectedOrg(org.org_code); setScreen('org-details'); }}
                          className="p-1.5 rounded-lg transition-all hover:bg-white/10"
                          title="View Details"
                          aria-label={`View ${org.organization_name} details`}
                          style={{ color: '#3B82F6' }}
                        >
                          <Eye size={15} />
                        </button>
                        <button
                          onClick={() => void toggleStatus(org)}
                          disabled={busyOrgId === org.id}
                          className="p-1.5 rounded-lg transition-all hover:bg-white/10 disabled:opacity-50"
                          title={org.status === 'Active' ? 'Deactivate' : 'Activate'}
                          aria-label={`${org.status === 'Active' ? 'Deactivate' : 'Activate'} ${org.organization_name}`}
                          style={{ color: org.status === 'Active' ? '#EF4444' : '#22C55E' }}
                        >
                          {org.status === 'Active' ? <PowerOff size={15} /> : <Power size={15} />}
                        </button>
                      </div>
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </table>
        </TableWrapper>
      </div>


    </div>
  );
}
