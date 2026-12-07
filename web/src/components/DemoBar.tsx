import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Sparkles, Repeat } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

/**
 * Shown on every screen of a demo session: says the data is fictitious and lets the
 * visitor flip between the psychologist's and the patient's side of the same story.
 */
export const DemoBar: React.FC = () => {
  const { user, isDemo, enterDemo, logout } = useAuth();
  const navigate = useNavigate();
  const [switching, setSwitching] = useState(false);

  if (!isDemo || !user) return null;

  const isPatient = user.role === 'PATIENT';

  const switchSide = async () => {
    setSwitching(true);
    try {
      const next = await enterDemo(isPatient ? 'PROFESSIONAL' : 'PATIENT');
      navigate(next.role === 'PATIENT' ? '/patient/dashboard' : '/pro/dashboard', { replace: true });
    } catch {
      toast.error('Não foi possível trocar de perfil agora.');
    } finally {
      setSwitching(false);
    }
  };

  return (
    <div className="bg-[#2C332D] text-[#F9F8F4] px-4 py-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs sm:text-sm">
      <div className="flex items-center gap-2 min-w-0">
        <Sparkles className="w-4 h-4 text-[#E8B4A6] shrink-0" aria-hidden="true" />
        <span>
          <strong className="font-bold">Demonstração</strong>
          <span className="text-[#F9F8F4]/75"> · dados fictícios, recriados todo dia</span>
        </span>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void switchSide()}
          disabled={switching}
          className="flex items-center gap-1.5 bg-[#C16E59] hover:bg-[#A95D4A] disabled:opacity-60 text-white px-3 py-1.5 rounded-lg font-bold transition-colors cursor-pointer"
        >
          <Repeat className="w-3.5 h-3.5" aria-hidden="true" />
          {switching ? 'Trocando…' : isPatient ? 'Ver como psicóloga' : 'Ver como paciente'}
        </button>
        <button
          type="button"
          onClick={logout}
          className="px-3 py-1.5 rounded-lg font-semibold text-[#F9F8F4]/85 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
        >
          Sair
        </button>
      </div>
    </div>
  );
};
