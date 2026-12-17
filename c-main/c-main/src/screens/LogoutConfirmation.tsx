import { LogOut, X } from 'lucide-react';

interface Props {
  onConfirm: () => void;
  onCancel: () => void;
}

export default function LogoutConfirmation({ onConfirm, onCancel }: Props) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.8)', backdropFilter: 'blur(8px)' }}>
      <div className="rounded-2xl p-8 w-full max-w-sm animate-fadeIn text-center" style={{ background: '#FFFFFF', border: '1px solid rgba(239,68,68,0.2)' }}>
        <button
          onClick={onCancel}
          className="absolute top-4 right-4 p-2 rounded-lg hover:bg-white/10 transition-all"
          style={{ color: '#64748B' }}
        >
          <X size={16} />
        </button>

        <div
          className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-5"
          style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.3)' }}
        >
          <LogOut size={28} style={{ color: '#EF4444' }} />
        </div>

        <h3 style={{ fontFamily: 'Outfit', fontSize: 22, fontWeight: 700, color: '#0F172A', marginBottom: 8 }}>
          Confirm Logout
        </h3>
        <p style={{ fontFamily: 'Inter', fontSize: 13.5, color: '#64748B', lineHeight: 1.6, marginBottom: 24 }}>
          Are you sure you want to log out of the Drymunch Super Admin System? All unsaved changes will be lost.
        </p>

        <div className="flex gap-3">
          <button
            onClick={onCancel}
            className="flex-1 rounded-xl py-3 font-semibold text-sm transition-all"
            style={{ background: '#F1F5F9', border: '1px solid #CBD5E1', color: '#94A3B8', fontFamily: 'Inter' }}
          >
            Stay Logged In
          </button>
          <button
            onClick={onConfirm}
            className="flex-1 rounded-xl py-3 font-bold text-sm transition-all hover:opacity-90"
            style={{ background: 'linear-gradient(135deg, #EF4444, #DC2626)', color: '#fff', fontFamily: 'Outfit', fontSize: 14 }}
          >
            Yes, Logout
          </button>
        </div>
      </div>
    </div>
  );
}
