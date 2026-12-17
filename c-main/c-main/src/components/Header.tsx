import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import type { Screen } from './Sidebar';
import { supabase } from '../lib/supabase';

const screenTitles: Record<Screen, string> = {
  dashboard: 'Centralized Dashboard',
  'org-selection': 'Organization Selection',
  'org-management': 'Organization Management',
  'org-details': 'Organization Details',
  products: 'Product Management',
  customers: 'Customer Management',
  transactions: 'Transaction Management',
  inventory: 'Inventory Management',
  reports: 'Reports & Analytics',
  staff: 'User & Staff Management',
  'activity-logs': 'Activity Logs',
  profile: 'My Profile',
  logout: 'Logout',
};

interface Props {
  active: Screen;
  setScreen: (s: Screen) => void;
}

export default function Header({ active, setScreen }: Props) {
  const [search, setSearch] = useState('');
  const [profileName, setProfileName] = useState('Super Admin');
  const [profileRole, setProfileRole] = useState('Super Administrator');
  const today = new Date().toLocaleDateString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  });

  useEffect(() => {
    let mounted = true;
    const loadIdentity = async () => {
      const { data: authData } = await supabase.auth.getUser();
      if (!authData.user || !mounted) return;
      const { data } = await supabase
        .from('user_accounts')
        .select('full_name, role')
        .eq('id', authData.user.id)
        .maybeSingle();
      if (!mounted) return;
      setProfileName(data?.full_name || authData.user.email || 'Super Admin');
      setProfileRole(data?.role === 'super_admin' ? 'Super Administrator' : data?.role ?? 'Administrator');
    };
    const handleProfileUpdated = () => { void loadIdentity(); };
    void loadIdentity();
    window.addEventListener('drymunch-profile-updated', handleProfileUpdated);
    return () => {
      mounted = false;
      window.removeEventListener('drymunch-profile-updated', handleProfileUpdated);
    };
  }, []);

  const searchResults = Object.entries(screenTitles)
    .filter(([screen, title]) => screen !== 'logout'
      && (title.toLowerCase().includes(search.trim().toLowerCase())
        || screen.replace('-', ' ').toLowerCase().includes(search.trim().toLowerCase())))
    .slice(0, 6);

  const openSearchResult = (screen: Screen) => {
    setScreen(screen);
    setSearch('');
  };

  const handleSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && searchResults.length > 0) {
      openSearchResult(searchResults[0][0] as Screen);
    }
    if (event.key === 'Escape') setSearch('');
  };

  const initials = profileName.split(' ').filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase();

  return (
    <header
      className="fixed top-0 right-0 flex items-center justify-between px-6"
      style={{
        left: 260,
        height: 64,
        background: 'rgba(255,255,255,0.9)',
        backdropFilter: 'blur(12px)',
        borderBottom: '1px solid #E2E8F0',
        zIndex: 30,
      }}
    >
      <div>
        <h1 style={{ fontFamily: 'Outfit', fontSize: 18, fontWeight: 700, color: '#0F172A', margin: 0 }}>
          {screenTitles[active]}
        </h1>
        <p style={{ fontFamily: 'Inter', fontSize: 11.5, color: '#64748B', margin: 0 }}>{today}</p>
      </div>

      <div className="flex items-center gap-3">
        <div className="relative hidden md:flex items-center">
          <Search size={14} className="absolute left-3" style={{ color: '#64748B' }} />
          <input
            type="search"
            value={search}
            onChange={event => setSearch(event.target.value)}
            onKeyDown={handleSearchKey}
            placeholder="Search pages..."
            aria-label="Search system pages"
            className="rounded-lg pl-9 pr-4 py-2 text-sm outline-none transition-all"
            style={{
              width: 220,
              background: '#F8FAFC',
              border: '1px solid #DBEAFE',
              color: '#1E293B',
              fontFamily: 'Inter',
              fontSize: 13,
            }}
          />
          {search.trim() && <div className="absolute right-0 top-full mt-2 w-64 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
            {searchResults.length > 0 ? searchResults.map(([screen, title]) => <button
              key={screen}
              type="button"
              onClick={() => openSearchResult(screen as Screen)}
              className="block w-full px-4 py-3 text-left text-sm hover:bg-blue-50"
              style={{ color: '#334155', fontFamily: 'Inter' }}
            >{title}</button>) : <div className="px-4 py-3 text-xs text-slate-500">No matching system page found.</div>}
          </div>}
        </div>

        <button
          onClick={() => setScreen('profile')}
          className="flex items-center gap-2.5 rounded-lg px-3 py-1.5 transition-all"
          style={{ background: '#F8FAFC', border: '1px solid #DBEAFE' }}
        >
          <div
            className="flex items-center justify-center rounded-full font-bold"
            style={{ width: 26, height: 26, background: 'linear-gradient(135deg, #2563EB, #1D4ED8)', color: '#F5F8FF', fontFamily: 'Outfit', fontSize: 12 }}
          >
            {initials || 'S'}
          </div>
          <div className="hidden md:block text-left">
            <div style={{ fontFamily: 'Inter', fontSize: 12.5, fontWeight: 600, color: '#1E293B' }}>{profileName}</div>
            <div style={{ fontFamily: 'Inter', fontSize: 10.5, color: '#64748B' }}>{profileRole}</div>
          </div>
        </button>
      </div>
    </header>
  );
}
