import { useCallback, useEffect, useState } from 'react';
import Sidebar from './components/Sidebar';
import Header from './components/Header';
import type { Screen } from './components/Sidebar';
import Login from './screens/Login';
import Dashboard from './screens/Dashboard';
import OrganizationManagement from './screens/OrganizationManagement';
import OrganizationDetails from './screens/OrganizationDetails';
import ProductManagement from './screens/ProductManagement';
import CustomerManagement from './screens/CustomerManagement';
import TransactionManagement from './screens/TransactionManagement';
import InventoryManagement from './screens/InventoryManagement';
import Reports from './screens/Reports';
import StaffManagement from './screens/StaffManagement';
import ActivityLogs from './screens/ActivityLogs';
import Profile from './screens/Profile';
import LogoutConfirmation from './screens/LogoutConfirmation';
import { supabase } from './lib/supabase';
import { logActivity } from './lib/activityLogger';
import { fmt } from './components/ui';

type OrganizationCard = {
  id: string;
  org_code: string;
  organization_name: string;
  status: string;
  products: number;
  customers: number;
  orders: number;
  sales: number;
  inCharge: string[];
};

export default function App() {
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [isCheckingSession, setIsCheckingSession] = useState(true);
  const [screen, setScreen] = useState<Screen>('dashboard');
  const [selectedOrg, setSelectedOrg] = useState('');
  const [showLogout, setShowLogout] = useState(false);
  const [organizationCards, setOrganizationCards] = useState<OrganizationCard[]>([]);
  const [organizationCardsLoading, setOrganizationCardsLoading] = useState(false);
  const [organizationCardsError, setOrganizationCardsError] = useState('');

  const handleSetScreen = (s: Screen) => {
    if (s === 'logout') {
      setShowLogout(true);
    } else {
      setScreen(s);
    }
  };

  useEffect(() => {
    let mounted = true;
    const restoreSession = async () => {
      const { data: authData, error: authError } = await supabase.auth.getUser();
      if (!mounted) return;

      if (!authError && authData.user) {
        const { data: account, error: accountError } = await supabase
          .from('user_accounts')
          .select('role, status')
          .eq('id', authData.user.id)
          .maybeSingle();

        if (!mounted) return;
        if (!accountError && account?.role === 'super_admin' && account.status !== 'Inactive') {
          setIsLoggedIn(true);
        } else {
          await supabase.auth.signOut();
          if (!mounted) return;
          setIsLoggedIn(false);
        }
      } else {
        setIsLoggedIn(false);
      }

      if (mounted) setIsCheckingSession(false);
    };

    void restoreSession();
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (!isLoggedIn) return;

    let mounted = true;
    let timeoutId: number | undefined;
    const activityEvents: (keyof WindowEventMap)[] = [
      'mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'click',
    ];

    const startInactivityTimer = () => {
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
      timeoutId = window.setTimeout(async () => {
        await logActivity('Automatically signed out after 30 minutes of inactivity');
        const { error } = await supabase.auth.signOut();
        if (error) console.error('Automatic session timeout sign-out failed:', error);
        if (mounted) {
          setIsLoggedIn(false);
          setScreen('dashboard');
          setShowLogout(false);
        }
      }, 30 * 60 * 1000);
    };

    const removeActivityListeners = () => {
      activityEvents.forEach(eventName => window.removeEventListener(eventName, startInactivityTimer));
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
        timeoutId = undefined;
      }
    };

    // Keep the existing 30-minute inactivity protection as a fixed security
    // behavior rather than reading a preference from the removed Settings page.
    activityEvents.forEach(eventName => window.addEventListener(eventName, startInactivityTimer, { passive: true }));
    startInactivityTimer();

    return () => {
      mounted = false;
      removeActivityListeners();
    };
  }, [isLoggedIn]);

  const loadOrganizationCards = useCallback(async () => {
    setOrganizationCardsLoading(true);
    setOrganizationCardsError('');

    const [organizationsResult, productsResult, customersResult, ordersResult, usersResult] = await Promise.all([
      supabase.from('organizations').select('id, org_code, organization_name, status').order('organization_name'),
      supabase.from('products').select('organization_id'),
      supabase.from('customers').select('organization_id'),
      supabase.from('orders').select('organization_id, total_amount, status'),
      supabase.from('user_accounts').select('organization_id, full_name, role, status'),
    ]);

    const loadError = organizationsResult.error || productsResult.error || customersResult.error || ordersResult.error || usersResult.error;
    if (loadError) {
      setOrganizationCardsError(loadError.message);
      setOrganizationCardsLoading(false);
      return;
    }

    const products = productsResult.data ?? [];
    const customers = customersResult.data ?? [];
    const orders = ordersResult.data ?? [];
    const users = usersResult.data ?? [];

    const cards: OrganizationCard[] = (organizationsResult.data ?? []).map(org => {
      const organizationOrders = orders.filter(order => order.organization_id === org.id);
      return {
        id: org.id,
        org_code: org.org_code ?? '',
        organization_name: org.organization_name,
        status: org.status ?? 'Active',
        products: products.filter(item => item.organization_id === org.id).length,
        customers: customers.filter(item => item.organization_id === org.id).length,
        orders: organizationOrders.length,
        sales: organizationOrders
          .filter(order => String(order.status ?? '').toLowerCase() === 'completed')
          .reduce((total, order) => total + Number(order.total_amount ?? 0), 0),
        inCharge: users
          .filter(user => user.organization_id === org.id && user.role?.toLowerCase() !== 'super_admin' && user.status !== 'Inactive')
          .map(user => user.full_name)
          .filter(Boolean),
      };
    });

    setOrganizationCards(cards);
    setOrganizationCardsLoading(false);
  }, []);

  useEffect(() => {
    if (isLoggedIn && screen === 'org-selection') void loadOrganizationCards();
  }, [isLoggedIn, screen, loadOrganizationCards]);

  const handleLogout = async () => {
    await logActivity('Logged out of the Super Admin System');

    const { error } = await supabase.auth.signOut();
    if (error) {
      console.error('Logout error:', error);
      return;
    }

    setIsLoggedIn(false);
    setScreen('dashboard');
    setShowLogout(false);
  };

  if (isCheckingSession) {
    return (
      <div className="flex min-h-screen items-center justify-center" style={{ background: '#F5F8FF' }}>
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-4 text-sm text-slate-600 shadow-sm">
          Checking Super Admin session...
        </div>
      </div>
    );
  }

  if (!isLoggedIn) {
    return <Login onLogin={() => setIsLoggedIn(true)} />;
  }

  return (
    <div className="min-h-screen" style={{ background: '#F5F8FF' }}>
      <Sidebar active={screen} setScreen={handleSetScreen} />

      <div style={{ marginLeft: 260 }}>
        <Header active={screen} setScreen={handleSetScreen} />

        <main
          className="overflow-y-auto"
          style={{ paddingTop: 64, minHeight: '100vh' }}
        >
          <div className="p-6 max-w-[1600px]">
            {screen === 'dashboard' && <Dashboard />}
            {screen === 'org-management' && (
              <OrganizationManagement
                setScreen={handleSetScreen}
                setSelectedOrg={setSelectedOrg}
              />
            )}
            {screen === 'org-details' && (
              <OrganizationDetails orgId={selectedOrg} setScreen={handleSetScreen} />
            )}
            {screen === 'products' && <ProductManagement />}
            {screen === 'customers' && <CustomerManagement />}
            {screen === 'transactions' && <TransactionManagement />}
            {screen === 'inventory' && <InventoryManagement />}
            {screen === 'reports' && <Reports />}
            {screen === 'staff' && <StaffManagement />}
            {screen === 'activity-logs' && <ActivityLogs />}
            {screen === 'profile' && <Profile />}
            {screen === 'org-selection' && (
              <div className="space-y-6 animate-fadeIn">
                <div className="flex items-start justify-between">
                  <div>
                    <h2 style={{ fontFamily: 'Outfit', fontSize: 20, fontWeight: 700, color: '#0F172A' }}>Select Organization</h2>
                    <p style={{ fontFamily: 'Inter', fontSize: 13, color: '#64748B', marginTop: 4 }}>Choose an organization to view its live database records</p>
                  </div>
                  <button onClick={() => void loadOrganizationCards()} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600">Refresh</button>
                </div>
                {organizationCardsError && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{organizationCardsError}</div>}
                {organizationCardsLoading ? <p className="text-sm text-slate-500">Loading organizations...</p>
                : organizationCards.length === 0 ? <p className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">No organizations found.</p>
                : <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
                  {organizationCards.map((org, index) => {
                    const colors = ['#2563EB', '#0D9488', '#D97706', '#7C3AED', '#DC2626', '#0891B2'];
                    const color = colors[index % colors.length];
                    return <button
                      key={org.id}
                      disabled={org.status === 'Inactive'}
                      onClick={() => { setSelectedOrg(org.org_code); setScreen('org-details'); }}
                      className="rounded-2xl p-6 text-left transition-all hover:scale-[1.01] disabled:cursor-not-allowed disabled:opacity-50"
                      style={{ background: '#FFFFFF', border: `1px solid ${color}30` }}
                    >
                      <div className="mb-3 flex items-center justify-between">
                        <span className="text-2xl font-black" style={{ fontFamily: 'JetBrains Mono', color }}>{org.org_code}</span>
                        <span className="rounded-full px-2.5 py-1 text-xs font-semibold" style={{ background: org.status === 'Inactive' ? '#FEE2E2' : '#DCFCE7', color: org.status === 'Inactive' ? '#B91C1C' : '#166534' }}>{org.status}</span>
                      </div>
                      <div className="mb-1 text-lg font-bold text-slate-800">{org.organization_name}</div>
                      <div className="mb-5 text-xs text-slate-500">In-charge: {org.inCharge.length ? org.inCharge.join(', ') : 'No personnel assigned'}</div>
                      <div className="grid grid-cols-2 gap-3">
                        <div><div className="text-lg font-extrabold" style={{ color }}>{fmt(org.sales)}</div><div className="text-xs text-slate-500">Completed Sales</div></div>
                        <div><div className="text-lg font-extrabold" style={{ color }}>{org.orders.toLocaleString()}</div><div className="text-xs text-slate-500">Transactions</div></div>
                        <div><div className="text-sm font-bold text-slate-700">{org.products}</div><div className="text-xs text-slate-500">Products</div></div>
                        <div><div className="text-sm font-bold text-slate-700">{org.customers}</div><div className="text-xs text-slate-500">Customers</div></div>
                      </div>
                    </button>;
                  })}
                </div>}
              </div>
            )}
          </div>
        </main>
      </div>

      {showLogout && (
        <LogoutConfirmation
          onConfirm={handleLogout}
          onCancel={() => setShowLogout(false)}
        />
      )}
    </div>
  );
}
