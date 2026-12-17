import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Save, Lock, Shield, RefreshCw } from 'lucide-react';
import { SectionCard } from '../components/ui';
import { supabase } from '../lib/supabase';
import { logActivity } from '../lib/activityLogger';

type ProfileRecord = {
  id: string;
  full_name: string;
  role: string;
  email: string;
  status: string;
};
type ActivityItem = { id: string; action: string; created_at: string; organization_id: string | null };

export default function Profile() {
  const [tab, setTab] = useState<'info' | 'security' | 'activity'>('info');
  const [profile, setProfile] = useState<ProfileRecord | null>(null);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setError('');
    const { data: authData, error: authError } = await supabase.auth.getUser();
    if (authError || !authData.user) {
      setError(authError?.message ?? 'Your session could not be verified.');
      setLoading(false);
      return;
    }
    const { data, error: profileError } = await supabase
      .from('user_accounts')
      .select('id, full_name, role, email, status')
      .eq('id', authData.user.id)
      .maybeSingle();
    if (profileError || !data) {
      setError(profileError?.message ?? 'Your profile record was not found.');
      setLoading(false);
      return;
    }
    const mapped: ProfileRecord = {
      id: data.id,
      full_name: data.full_name ?? '',
      role: data.role ?? 'unknown',
      email: authData.user.email ?? data.email ?? '',
      status: data.status ?? 'Active',
    };
    setProfile(mapped);
    setFullName(mapped.full_name);
    setEmail(mapped.email);

    if (mapped.email && mapped.email !== (data.email ?? '')) {
      const { error: emailSyncError } = await supabase
        .from('user_accounts')
        .update({ email: mapped.email })
        .eq('id', mapped.id);
      if (emailSyncError) console.warn('Unable to sync confirmed Auth email to profile:', emailSyncError);
    }

    setLoading(false);
  }, []);

  const loadMyActivity = useCallback(async () => {
    const { data: authData, error: authError } = await supabase.auth.getUser();
    if (authError || !authData.user) {
      setError(authError?.message ?? 'Your session could not be verified.');
      return;
    }
    const { data, error: activityError } = await supabase
      .from('activity_logs')
      .select('id, action, created_at, organization_id')
      .eq('user_id', authData.user.id)
      .order('created_at', { ascending: false })
      .limit(20);
    if (activityError) setError(activityError.message);
    else setActivity(data ?? []);
  }, []);

  useEffect(() => { void loadProfile(); }, [loadProfile]);
  useEffect(() => { if (tab === 'activity') void loadMyActivity(); }, [tab, loadMyActivity]);

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextEmail = email.trim().toLowerCase();
    if (!profile || !fullName.trim() || !nextEmail) {
      setError('Enter your full name and a valid email address.');
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');

    const { error: updateError } = await supabase
      .from('user_accounts')
      .update({ full_name: fullName.trim() })
      .eq('id', profile.id);

    if (updateError) {
      setError(updateError.message);
      setSaving(false);
      return;
    }

    const { error: metadataError } = await supabase.auth.updateUser({
      data: { full_name: fullName.trim() },
    });
    if (metadataError) {
      setError(`Profile saved, but Auth profile metadata could not be updated: ${metadataError.message}`);
      setSaving(false);
      return;
    }

    let savedNotice = 'Profile information saved successfully.';
    if (nextEmail !== profile.email.trim().toLowerCase()) {
      const { error: emailError } = await supabase.auth.updateUser({ email: nextEmail });
      if (emailError) {
        setError(`Profile details were saved, but the email change could not be requested: ${emailError.message}`);
        setSaving(false);
        return;
      }
      savedNotice = 'Profile details saved. Check your email and complete the confirmation steps before the new address becomes active.';
      void logActivity('Requested Super Admin email change');
    }

    setProfile({ ...profile, full_name: fullName.trim() });
    setNotice(savedNotice);
    void logActivity('Updated Super Admin profile');
    window.dispatchEvent(new Event('drymunch-profile-updated'));
    setSaving(false);
  };

  const changePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!profile?.email || !currentPassword || !newPassword || !confirmPassword) {
      setError('Complete all password fields.');
      return;
    }
    if (newPassword.length < 8) {
      setError('Use at least 8 characters for the new password.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }

    setSaving(true);
    setError('');
    setNotice('');
    const { error: verifyError } = await supabase.auth.signInWithPassword({
      email: profile.email,
      password: currentPassword,
    });
    if (verifyError) {
      setError('Current password is incorrect.');
      setSaving(false);
      return;
    }

    const { error: passwordError } = await supabase.auth.updateUser({ password: newPassword });
    if (passwordError) {
      setError(passwordError.message);
    } else {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setNotice('Password updated successfully.');
      void logActivity('Changed Super Admin account password');
    }
    setSaving(false);
  };

  const initials = (profile?.full_name ?? 'S').split(' ').filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase();

  return (
    <div className="max-w-3xl space-y-6 animate-fadeIn">
      <div className="flex items-center justify-between">
        <div><h2 className="text-xl font-bold text-slate-900">My Profile</h2><p className="mt-1 text-sm text-slate-500">Manage your Super Admin account information and security</p></div>
        <button onClick={() => void loadProfile()} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-600"><RefreshCw size={14} /> Refresh</button>
      </div>

      {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {notice && <div className="rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-700">{notice}</div>}

      <div className="flex items-center gap-5 rounded-xl border border-blue-100 bg-gradient-to-r from-blue-50 to-white p-6">
        <div className="flex h-20 w-20 items-center justify-center rounded-2xl bg-blue-600 text-2xl font-black text-white">{initials || 'S'}</div>
        <div className="min-w-0"><div className="text-xl font-bold text-slate-900">{profile?.full_name ?? (loading ? 'Loading profile...' : 'Super Admin')}</div><div className="text-sm text-slate-500">{profile?.email ?? ''}</div><div className="mt-2 flex items-center gap-2 text-xs font-semibold text-green-600"><span className="h-2 w-2 rounded-full bg-green-500" />{profile?.status ?? '—'} · {profile?.role === 'super_admin' ? 'Super Administrator' : profile?.role ?? 'Account'}</div></div>
        <div className="ml-auto rounded-xl border border-blue-100 bg-white p-3 text-center"><Shield size={20} className="mx-auto mb-1 text-blue-600" /><div className="text-xs font-bold text-blue-700">Verified Role</div></div>
      </div>

      <div className="flex w-fit gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1">
        {([{ id: 'info', label: 'Profile Info' }, { id: 'security', label: 'Security' }, { id: 'activity', label: 'My Activity' }] as const).map(item => <button key={item.id} onClick={() => { setTab(item.id); setError(''); setNotice(''); }} className="rounded-lg px-4 py-2 text-sm font-semibold" style={{ background: tab === item.id ? '#DBEAFE' : 'transparent', color: tab === item.id ? '#1D4ED8' : '#64748B' }}>{item.label}</button>)}
      </div>

      {tab === 'info' && <SectionCard>
        <form onSubmit={saveProfile} className="space-y-5">
          <h3 className="text-base font-bold text-slate-800">Personal Information</h3>
          <label className="block text-xs font-semibold text-slate-600">FULL NAME
            <input required value={fullName} onChange={event => setFullName(event.target.value)} disabled={loading} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
          </label>
          <label className="block text-xs font-semibold text-slate-600">EMAIL ADDRESS
            <input type="email" required value={email} onChange={event => setEmail(event.target.value)} disabled={loading || saving} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm text-slate-900" />
            <span className="mt-1 block text-xs font-normal text-slate-400">A confirmation email is required before a new address becomes active.</span>
          </label>
          <label className="block text-xs font-semibold text-slate-600">ROLE
            <input value={profile?.role ?? ''} disabled className="mt-2 w-full rounded-xl border border-slate-200 bg-slate-100 p-3 text-sm text-slate-500" />
          </label>
          <button type="submit" disabled={saving || loading} className="flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50"><Save size={15} />{saving ? 'Saving...' : 'Save Changes'}</button>
        </form>
      </SectionCard>}

      {tab === 'security' && <SectionCard>
        <form onSubmit={changePassword} className="max-w-md space-y-4">
          <h3 className="text-base font-bold text-slate-800">Change Password</h3>
          <label className="block text-xs font-semibold text-slate-600">CURRENT PASSWORD
            <input type="password" required autoComplete="current-password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
          </label>
          <label className="block text-xs font-semibold text-slate-600">NEW PASSWORD
            <input type="password" required minLength={8} autoComplete="new-password" value={newPassword} onChange={event => setNewPassword(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
          </label>
          <label className="block text-xs font-semibold text-slate-600">CONFIRM NEW PASSWORD
            <input type="password" required minLength={8} autoComplete="new-password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-300 p-3 text-sm" />
          </label>
          <button type="submit" disabled={saving} className="flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50"><Lock size={14} />{saving ? 'Updating...' : 'Update Password'}</button>
        </form>
      </SectionCard>}

      {tab === 'activity' && <SectionCard>
        <div className="mb-4 flex items-center justify-between"><h3 className="text-base font-bold text-slate-800">My Recent Activity</h3><button onClick={() => void loadMyActivity()} className="text-xs font-semibold text-blue-600">Refresh activity</button></div>
        {activity.length === 0 ? <p className="text-sm text-slate-500">No activity has been recorded for this account yet.</p> : <div className="space-y-3">
          {activity.map(item => <div key={item.id} className="flex items-center gap-3 border-b border-slate-100 py-3"><div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-50"><Shield size={14} className="text-blue-600" /></div><div className="min-w-0 flex-1"><div className="text-sm text-slate-700">{item.action}</div><div className="text-xs text-slate-400">{new Date(item.created_at).toLocaleString()}</div></div></div>)}
        </div>}
      </SectionCard>}
    </div>
  );
}
