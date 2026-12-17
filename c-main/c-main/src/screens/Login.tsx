import { useEffect, useState } from 'react';
import { Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { logActivity } from '../lib/activityLogger';

interface Props {
  onLogin: () => void;
}

export default function Login({ onLogin }: Props) {
  const [showPw, setShowPw] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [organizationInCharges, setOrganizationInCharges] = useState({
    driedFish: [] as string[],
    beverages: [] as string[],
  });
  const [isLoadingInCharges, setIsLoadingInCharges] = useState(true);
  const [inChargeLoadFailed, setInChargeLoadFailed] = useState(false);

  useEffect(() => {
    let isMounted = true;

    const loadOrganizationInCharges = async () => {
      try {
        const { data, error: lookupError } = await supabase.functions.invoke<{
          success?: boolean;
          data?: { driedFish?: string[]; beverages?: string[] };
        }>('get-public-organization-incharges');

        if (lookupError) throw lookupError;
        if (!data?.success) throw new Error('Administrator lookup was not successful.');

        if (isMounted) {
          setOrganizationInCharges({
            driedFish: data.data?.driedFish ?? [],
            beverages: data.data?.beverages ?? [],
          });
        }
      } catch (lookupError) {
        console.error('Unable to load organization in-charge names:', lookupError);
        if (isMounted) setInChargeLoadFailed(true);
      } finally {
        if (isMounted) setIsLoadingInCharges(false);
      }
    };

    void loadOrganizationInCharges();
    return () => { isMounted = false; };
  }, []);

  const getInChargeLabel = (names: string[]) => {
    if (isLoadingInCharges) return 'Loading administrator...';
    if (inChargeLoadFailed) return 'Unable to load administrator';
    return names.length ? names.join(', ') : 'No personnel assigned';
  };

  const handleLogin = async () => {
  if (!username.trim() || !password) {
    setError('Please enter your email and password.');
    return;
  }

  setLoading(true);
  setError('');

  try {
    // STEP 1: Verify Supabase login
    const { data, error: loginError } =
      await supabase.auth.signInWithPassword({
        email: username.trim(),
        password,
      });

    if (loginError) {
      setError('LOGIN ERROR: ' + loginError.message);
      return;
    }

    // STEP 2: Check Super Admin profile
    const { data: profile, error: profileError } = await supabase
      .from('user_accounts')
      .select('role, status')
      .eq('id', data.user.id)
      .maybeSingle();

    if (profileError) {
      setError('PROFILE ERROR: ' + profileError.message);
      await supabase.auth.signOut();
      return;
    }

    // STEP 3: Verify role
    if (!profile || profile.role !== 'super_admin' || profile.status === 'Inactive') {
      setError('ACCESS DENIED: Your account is not an active Super Admin account.');
      await supabase.auth.signOut();
      return;
    }

    // STEP 4: Record the successful sign-in, then open the dashboard.
    await logActivity('Logged in to the Super Admin System');
    onLogin();

  } catch (error) {
    console.error('Unexpected login error:', error);
    setError('UNEXPECTED ERROR: Please check your browser console.');
  } finally {
    setLoading(false);
  }
};

  return (
    <div
      className="min-h-screen flex"
      style={{ background: '#F5F8FF' }}
    >
      {/* Left panel */}
      <div
        className="hidden lg:flex flex-col justify-between p-12 relative overflow-hidden"
        style={{ width: '45%', background: 'linear-gradient(160deg, #EAF2FF 0%, #F5F8FF 100%)' }}
      >
        {/* Decorative grid */}
        <div className="absolute inset-0 opacity-5" style={{
          backgroundImage: 'linear-gradient(rgba(37,99,235,0.5) 1px, transparent 1px), linear-gradient(90deg, rgba(37,99,235,0.5) 1px, transparent 1px)',
          backgroundSize: '48px 48px',
        }} />
        {/* Glow */}
        <div className="absolute top-1/3 left-1/4 rounded-full blur-3xl opacity-20" style={{ width: 320, height: 320, background: '#2563EB' }} />

        <div className="relative z-10">
          <div className="flex items-center gap-3 mb-12">
            <div
              className="flex items-center justify-center rounded-xl"
              style={{ width: 48, height: 48, background: 'linear-gradient(135deg, #2563EB, #1D4ED8)' }}
            >
              <span style={{ fontFamily: 'Outfit', fontWeight: 800, fontSize: 22, color: '#F5F8FF' }}>D</span>
            </div>
            <div>
              <div style={{ fontFamily: 'Outfit', fontWeight: 800, fontSize: 22, color: '#0F172A', letterSpacing: '-0.5px' }}>DRYMUNCH</div>
              <div style={{ fontFamily: 'Inter', fontSize: 11, color: '#64748B', letterSpacing: '0.15em', textTransform: 'uppercase' }}>Super Admin System</div>
            </div>
          </div>

          <div style={{ fontFamily: 'Outfit', fontSize: 36, fontWeight: 700, color: '#0F172A', lineHeight: 1.15, maxWidth: 340 }}>
            Centralized<br />
            <span style={{ color: '#2563EB' }}>Business Intelligence</span><br />
            Dashboard
          </div>
          <p style={{ fontFamily: 'Inter', fontSize: 15, color: '#64748B', marginTop: 20, maxWidth: 320, lineHeight: 1.65 }}>
            Monitor and manage all three Drymunch organizations from one unified super admin platform.
          </p>
        </div>

        {/* Org pills */}
        <div className="relative z-10 space-y-3">
          {[
            { name: 'Dried Snacks', code: 'DSN', color: '#22C55E', inCharge: 'Xervy Dusaran' },
            { name: 'Beverages', code: 'BEV', color: '#F97316', inCharge: getInChargeLabel(organizationInCharges.beverages) },
            { name: 'Dried Fish', code: 'DRF', color: '#EF4444', inCharge: getInChargeLabel(organizationInCharges.driedFish) },
          ].map(org => (
            <div
              key={org.code}
              className="flex items-center gap-4 rounded-xl px-5 py-3"
              style={{ background: '#F8FAFC', border: '1px solid #E2E8F0' }}
            >
              <div className="w-2 h-8 rounded-full flex-shrink-0" style={{ background: org.color }} />
              <div>
                <div style={{ fontFamily: 'Inter', fontSize: 13.5, fontWeight: 600, color: '#334155' }}>{org.name}</div>
                <div style={{ fontFamily: 'Inter', fontSize: 11.5, color: '#64748B' }}>In-charge: {org.inCharge}</div>
              </div>
              <div
                className="ml-auto rounded-lg px-2.5 py-1 text-xs font-bold"
                style={{ fontFamily: 'JetBrains Mono', background: `${org.color}18`, color: org.color }}
              >
                {org.code}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Right panel - login form */}
      <div className="flex-1 flex items-center justify-center p-8">
        <div className="w-full max-w-md animate-fadeIn">
          {/* Mobile logo */}
          <div className="lg:hidden flex items-center gap-3 mb-10 justify-center">
            <div
              className="flex items-center justify-center rounded-xl"
              style={{ width: 44, height: 44, background: 'linear-gradient(135deg, #2563EB, #1D4ED8)' }}
            >
              <span style={{ fontFamily: 'Outfit', fontWeight: 800, fontSize: 20, color: '#F5F8FF' }}>D</span>
            </div>
            <div style={{ fontFamily: 'Outfit', fontWeight: 800, fontSize: 20, color: '#0F172A' }}>DRYMUNCH</div>
          </div>

          {/* Shield icon */}
          <div className="flex items-center justify-center mb-8">
            <div
              className="flex items-center justify-center rounded-2xl"
              style={{ width: 64, height: 64, background: 'rgba(37,99,235,0.12)', border: '1px solid rgba(37,99,235,0.25)' }}
            >
              <ShieldCheck size={30} style={{ color: '#2563EB' }} />
            </div>
          </div>

          <div className="text-center mb-8">
            <h2 style={{ fontFamily: 'Outfit', fontSize: 28, fontWeight: 700, color: '#0F172A', margin: 0 }}>Super Admin Login</h2>
            <p style={{ fontFamily: 'Inter', fontSize: 13.5, color: '#64748B', marginTop: 8 }}>
              Restricted to authorized administrators only
            </p>
          </div>

          <div className="space-y-4">
            <div>
              <label style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', fontWeight: 500, letterSpacing: '0.05em', display: 'block', marginBottom: 8 }}>
                USERNAME
              </label>
              <input
                type="email"
                value={username}
                onChange={e => setUsername(e.target.value)}
                placeholder="Enter your registered email"
                className="w-full rounded-xl px-4 py-3 outline-none transition-all"
                style={{
                  background: '#F8FAFC',
                  border: '1px solid #CBD5E1',
                  color: '#0F172A',
                  fontFamily: 'Inter',
                  fontSize: 14,
                }}
                onFocus={e => (e.target.style.border = '1px solid rgba(37,99,235,0.5)')}
                onBlur={e => (e.target.style.border = '1px solid #CBD5E1')}
                onKeyDown={e => e.key === 'Enter' && handleLogin()}
              />
            </div>

            <div>
              <label style={{ fontFamily: 'Inter', fontSize: 12, color: '#64748B', fontWeight: 500, letterSpacing: '0.05em', display: 'block', marginBottom: 8 }}>
                PASSWORD
              </label>
              <div className="relative">
                <input
                  type={showPw ? 'text' : 'password'}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full rounded-xl px-4 py-3 outline-none transition-all pr-12"
                  style={{
                    background: '#F8FAFC',
                    border: '1px solid #CBD5E1',
                    color: '#0F172A',
                    fontFamily: 'Inter',
                    fontSize: 14,
                  }}
                  onFocus={e => (e.target.style.border = '1px solid rgba(37,99,235,0.5)')}
                  onBlur={e => (e.target.style.border = '1px solid #CBD5E1')}
                  onKeyDown={e => e.key === 'Enter' && handleLogin()}
                />
                <button
                  onClick={() => setShowPw(!showPw)}
                  className="absolute right-3 top-1/2 -translate-y-1/2"
                  style={{ color: '#64748B' }}
                >
                  {showPw ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
            </div>

            {error && (
              <div
                className="rounded-lg px-4 py-3 text-sm"
                style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.25)', color: '#EF4444', fontFamily: 'Inter' }}
              >
                {error}
              </div>
            )}

            <button
              onClick={handleLogin}
              disabled={loading}
              className="w-full rounded-xl py-3.5 font-bold text-base transition-all hover:opacity-90 active:scale-98 mt-2"
              style={{
                background: loading ? 'rgba(37,99,235,0.4)' : 'linear-gradient(135deg, #2563EB, #1D4ED8)',
                color: '#F5F8FF',
                fontFamily: 'Outfit',
                fontSize: 15,
                fontWeight: 700,
              }}
            >
              {loading ? 'Authenticating...' : 'Login to Admin Panel'}
            </button>
          </div>

          <div className="mt-10 text-center">
            <p style={{ fontFamily: 'Inter', fontSize: 11, color: '#94A3B8' }}>
              © 2026 Drymunch · BS Information Systems · Data Warehousing & Business Intelligence
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
