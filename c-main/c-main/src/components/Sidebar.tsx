import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import {
  LayoutDashboard, Building2, Package, Users, ShoppingCart, Warehouse,
  BarChart3, UserCog, ClipboardList, User, LogOut,
  ChevronRight
} from 'lucide-react';

export type Screen =
  | 'dashboard' | 'org-selection' | 'org-management' | 'org-details'
  | 'products' | 'customers' | 'transactions' | 'inventory' | 'reports'
  | 'staff' | 'activity-logs' | 'profile' | 'logout';

const navItems = [
  { label: 'Dashboard', screen: 'dashboard' as Screen, icon: LayoutDashboard },
  { label: 'Organizations', screen: 'org-management' as Screen, icon: Building2 },
  { label: 'Products', screen: 'products' as Screen, icon: Package },
  { label: 'Customers', screen: 'customers' as Screen, icon: Users },
  { label: 'Transactions', screen: 'transactions' as Screen, icon: ShoppingCart },
  { label: 'Inventory', screen: 'inventory' as Screen, icon: Warehouse },
  { label: 'Reports', screen: 'reports' as Screen, icon: BarChart3 },
  { label: 'Staff', screen: 'staff' as Screen, icon: UserCog },
  { label: 'Activity Logs', screen: 'activity-logs' as Screen, icon: ClipboardList },
];

const bottomItems = [
  { label: 'Profile', screen: 'profile' as Screen, icon: User },
  { label: 'Logout', screen: 'logout' as Screen, icon: LogOut },
];

interface Props {
  active: Screen;
  setScreen: (s: Screen) => void;
}

export default function Sidebar({ active, setScreen }: Props) {
  const [adminName, setAdminName] = useState('Super Admin');
  const [adminRole, setAdminRole] = useState('Super Administrator');

  useEffect(() => {
    let mounted = true;
    const loadAdmin = async () => {
      const { data: authData } = await supabase.auth.getUser();
      if (!authData.user || !mounted) return;
      const { data } = await supabase.from('user_accounts')
        .select('full_name, role')
        .eq('id', authData.user.id)
        .maybeSingle();
      if (!mounted) return;
      setAdminName(data?.full_name || authData.user.email || 'Super Admin');
      setAdminRole(data?.role === 'super_admin' ? 'Super Administrator' : data?.role ?? 'Administrator');
    };
    const handleProfileUpdated = () => { void loadAdmin(); };
    void loadAdmin();
    window.addEventListener('drymunch-profile-updated', handleProfileUpdated);
    return () => {
      mounted = false;
      window.removeEventListener('drymunch-profile-updated', handleProfileUpdated);
    };
  }, []);

  const adminInitials = adminName.split(' ').filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase();

  return (
    <aside
      className="fixed left-0 top-0 h-screen flex flex-col z-40"
      style={{ width: 260, background: '#FFFFFF', borderRight: '1px solid #E2E8F0' }}
    >
      {/* Logo */}
      <div className="flex flex-col items-start px-6 pt-7 pb-6" style={{ borderBottom: '1px solid #E2E8F0' }}>
        <div className="flex items-center gap-2.5 mb-1">
          <div
            className="flex items-center justify-center rounded-lg"
            style={{ width: 36, height: 36, background: 'linear-gradient(135deg, #2563EB, #1D4ED8)' }}
          >
            <span style={{ fontFamily: 'Outfit', fontWeight: 800, fontSize: 16, color: '#F5F8FF' }}>D</span>
          </div>
          <div>
            <div style={{ fontFamily: 'Outfit', fontWeight: 700, fontSize: 17, color: '#0F172A', letterSpacing: '-0.3px' }}>
              DRYMUNCH
            </div>
            <div style={{ fontFamily: 'Inter', fontSize: 10, color: '#64748B', fontWeight: 500, letterSpacing: '0.08em', textTransform: 'uppercase' }}>
              Super Admin System
            </div>
          </div>
        </div>
      </div>

      {/* Main nav */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-0.5">
        <div style={{ fontFamily: 'Inter', fontSize: 10, color: '#64748B', fontWeight: 600, letterSpacing: '0.1em', textTransform: 'uppercase', paddingLeft: 12, paddingBottom: 8 }}>
          Main Menu
        </div>
        {navItems.map(({ label, screen, icon: Icon }) => {
          const isActive = active === screen;
          return (
            <button
              key={screen}
              onClick={() => setScreen(screen)}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-150 group"
              style={{
                background: isActive ? 'linear-gradient(90deg, rgba(37,99,235,0.15), rgba(37,99,235,0.05))' : 'transparent',
                borderLeft: isActive ? '2px solid #2563EB' : '2px solid transparent',
                color: isActive ? '#2563EB' : '#64748B',
              }}
              onMouseEnter={e => {
                if (!isActive) (e.currentTarget as HTMLButtonElement).style.background = '#F8FAFC';
              }}
              onMouseLeave={e => {
                if (!isActive) (e.currentTarget as HTMLButtonElement).style.background = 'transparent';
              }}
            >
              <Icon size={17} strokeWidth={isActive ? 2 : 1.8} />
              <span style={{ fontFamily: 'Inter', fontSize: 13.5, fontWeight: isActive ? 600 : 400 }}>{label}</span>
              {isActive && <ChevronRight size={13} className="ml-auto" style={{ opacity: 0.6 }} />}
            </button>
          );
        })}
      </nav>

      {/* Bottom nav */}
      <div className="px-3 py-4 space-y-0.5" style={{ borderTop: '1px solid #E2E8F0' }}>
        {bottomItems.map(({ label, screen, icon: Icon }) => {
          const isActive = active === screen;
          const isLogout = screen === 'logout';
          return (
            <button
              key={screen}
              onClick={() => setScreen(screen)}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-150 relative"
              style={{
                background: isActive ? (isLogout ? 'rgba(239,68,68,0.12)' : 'rgba(37,99,235,0.12)') : 'transparent',
                color: isLogout ? '#EF4444' : (isActive ? '#2563EB' : '#64748B'),
              }}
              onMouseEnter={e => {
                if (!isActive) (e.currentTarget as HTMLButtonElement).style.background = isLogout ? 'rgba(239,68,68,0.08)' : '#F8FAFC';
              }}
              onMouseLeave={e => {
                if (!isActive) (e.currentTarget as HTMLButtonElement).style.background = 'transparent';
              }}
            >
              <Icon size={17} strokeWidth={1.8} />
              <span style={{ fontFamily: 'Inter', fontSize: 13.5, fontWeight: isActive ? 600 : 400 }}>{label}</span>
            </button>
          );
        })}
      </div>

      {/* Admin info */}
      <div className="px-4 py-4" style={{ borderTop: '1px solid #E2E8F0' }}>
        <div className="flex items-center gap-3">
          <div
            className="flex items-center justify-center rounded-full text-sm font-bold flex-shrink-0"
            style={{ width: 34, height: 34, background: 'linear-gradient(135deg, #2563EB, #1D4ED8)', color: '#F5F8FF', fontFamily: 'Outfit' }}
          >
            {adminInitials || 'S'}
          </div>
          <div className="min-w-0">
            <div style={{ fontFamily: 'Inter', fontSize: 13, fontWeight: 600, color: '#1E293B', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {adminName}
            </div>
            <div style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B', fontWeight: 500 }}>
              {adminRole}
            </div>
          </div>
          <div className="ml-auto w-2 h-2 rounded-full flex-shrink-0" style={{ background: '#22C55E' }} />
        </div>
      </div>
    </aside>
  );
}
