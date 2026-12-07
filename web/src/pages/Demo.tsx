import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth, DemoRole } from '../context/AuthContext';
import { Logo } from '../components/Logo';
import { Button, Card } from '../components/UI';

/** `?perfil=` values accepted by the link, so the portfolio can deep-link either side. */
const ROLE_BY_PARAM: Record<string, DemoRole> = {
  psicologa: 'PROFESSIONAL',
  psicologo: 'PROFESSIONAL',
  profissional: 'PROFESSIONAL',
  paciente: 'PATIENT',
};

/** After this long, warn that the free-tier API may be waking up. */
const SLOW_NOTICE_MS = 6000;

/**
 * `/demo?perfil=psicologa|paciente` — one click into the app with ready-made data.
 * Lives outside PublicRoute on purpose: it must work even if the tab had a session.
 */
export default function Demo() {
  const { enterDemo } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const role = ROLE_BY_PARAM[(params.get('perfil') || '').toLowerCase()] ?? 'PROFESSIONAL';

  const [failed, setFailed] = useState(false);
  const [slow, setSlow] = useState(false);
  const started = useRef(false);

  const start = useCallback(async () => {
    setFailed(false);
    setSlow(false);
    const timer = window.setTimeout(() => setSlow(true), SLOW_NOTICE_MS);
    try {
      const user = await enterDemo(role);
      navigate(user.role === 'PATIENT' ? '/patient/dashboard' : '/pro/dashboard', { replace: true });
    } catch (err) {
      console.error(err);
      setFailed(true);
    } finally {
      window.clearTimeout(timer);
    }
  }, [enterDemo, navigate, role]);

  useEffect(() => {
    // StrictMode runs effects twice in development; one demo login is enough.
    if (started.current) return;
    started.current = true;
    void start();
  }, [start]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#F9F8F4] px-4 py-12">
      <div className="w-full max-w-md flex flex-col items-center gap-8 text-center animate-fade-in">
        <Logo size="xl" />
        <Card className="w-full shadow-md flex flex-col items-center gap-4 py-8">
          {failed ? (
            <>
              <p className="text-base font-bold text-[#2C332D]">Não foi possível abrir a demonstração.</p>
              <p className="text-sm text-[#6D736E]">Verifique sua conexão e tente de novo.</p>
              <div className="flex flex-col sm:flex-row gap-3 w-full">
                <Button variant="primary" className="flex-1" onClick={() => void start()}>
                  Tentar de novo
                </Button>
                <Link to="/login" className="flex-1">
                  <Button variant="secondary" className="w-full">Ir para o login</Button>
                </Link>
              </div>
            </>
          ) : (
            <>
              <div className="animate-spin rounded-full h-9 w-9 border-b-2 border-[#C16E59]" aria-hidden="true" />
              <p className="text-base font-bold text-[#2C332D]" role="status">
                Preparando a demonstração como {role === 'PATIENT' ? 'paciente' : 'psicóloga'}…
              </p>
              <p className="text-sm text-[#6D736E] max-w-xs">
                {slow
                  ? 'O servidor gratuito está acordando. Isso leva menos de um minuto, só na primeira visita.'
                  : 'Dados fictícios, recriados todos os dias.'}
              </p>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
