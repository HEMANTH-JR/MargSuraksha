import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { TopBar, type ActiveView } from './components/TopBar';
import { AuthModal } from './components/AuthModal';
import { AccountSecurityModal } from './components/AccountSecurityModal';
import { NavigationWorkspace } from './components/NavigationWorkspace';
import { RiskPredictorView } from './components/RiskPredictorView';
import { ReportHazardView } from './components/ReportHazardView';
import { TripHistoryView } from './components/TripHistoryView';
import { AdminDashboard } from './components/AdminDashboard';
import { MapsAvailabilityContext } from './components/PlacesAutocompleteInput';
import { apiRequest, setAuthToken } from './utils/api';
import type { HazardRecord, LanguageCode, UserProfile } from './types';

const BUILD_MAPS_KEY =
  (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() || '';

export default function App() {
  const [activeView, setActiveView] = useState<ActiveView>('navigation');
  const [user, setUser] = useState<UserProfile | null>(null);
  const [adminBootstrap, setAdminBootstrap] = useState({
    hasClaimedAdmin: false,
  });
  const [hazards, setHazards] = useState<HazardRecord[]>([]);
  const [lang, setLang] = useState<LanguageCode>('en');
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [securityModalOpen, setSecurityModalOpen] = useState(false);
  const [authInitialMode, setAuthInitialMode] = useState<
    'driver_login' | 'driver_register' | 'admin_login'
  >('driver_login');
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [mapsApiKey, setMapsApiKey] = useState<string>(BUILD_MAPS_KEY);
  const [mapsConfigReady, setMapsConfigReady] = useState<boolean>(Boolean(BUILD_MAPS_KEY));
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  useEffect(() => {
    const onQuotaExceeded = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  useEffect(() => {
    if (BUILD_MAPS_KEY) return;
    let cancelled = false;
    apiRequest<{ mapsApiKey: string }>('/api/config/maps')
      .then((res) => {
        if (!cancelled) {
          setMapsApiKey((res.mapsApiKey || '').trim());
          setMapsConfigReady(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMapsConfigReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadSession = useCallback(async () => {
    try {
      const res = await apiRequest<{
        user: UserProfile | null;
        adminBootstrap: { hasClaimedAdmin: boolean };
      }>('/api/auth/me');
      setUser(res.user);
      setAdminBootstrap(res.adminBootstrap);
      if (res.user) {
        setLang(res.user.preferredLang);
      }
    } catch {
      // Ignore initial check failure
    }
  }, []);

  const loadHazards = useCallback(async () => {
    try {
      const res = await apiRequest<{ hazards: HazardRecord[] }>('/api/hazards');
      setHazards(res.hazards);
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    void loadSession();
    void loadHazards();
  }, [loadSession, loadHazards]);

  async function handleLogout() {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore
    }
    setAuthToken(null);
    setUser(null);
    setAuthNotice(null);
    await loadSession();
  }

  function handleChangeLanguage(nextLang: LanguageCode) {
    setLang(nextLang);
    if (user) {
      apiRequest<{ user: UserProfile }>('/api/auth/preferences', {
        method: 'PATCH',
        body: JSON.stringify({ preferredLang: nextLang }),
      })
        .then((res) => setUser(res.user))
        .catch(() => {});
    }
  }

  function openAuth(mode: 'driver_login' | 'driver_register' | 'admin_login' = 'driver_login') {
    setAuthNotice(null);
    setAuthInitialMode(mode);
    setAuthModalOpen(true);
  }

  const wrapWithMapsProvider = (content: ReactNode) => {
    const availability = {
      ready: mapsConfigReady,
      hasKey: Boolean(mapsApiKey),
    };
    if (mapsApiKey) {
      return (
        <APIProvider
          apiKey={mapsApiKey}
          libraries={['marker', 'places', 'routes']}
          language={lang === 'kn' ? 'kn' : 'en'}
          region="IN"
        >
          <MapsAvailabilityContext.Provider value={availability}>
            {content}
          </MapsAvailabilityContext.Provider>
        </APIProvider>
      );
    }
    return (
      <MapsAvailabilityContext.Provider value={availability}>
        {content}
      </MapsAvailabilityContext.Provider>
    );
  };

  return wrapWithMapsProvider(
    <div className="min-h-screen lg:h-screen flex flex-col bg-slate-50 text-slate-900 lg:overflow-hidden">
      {quotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      <TopBar
        activeView={activeView}
        onSelectView={setActiveView}
        user={user}
        lang={lang}
        onOpenAuth={() => openAuth('driver_login')}
        onOpenSecurity={() => setSecurityModalOpen(true)}
        onLogout={() => void handleLogout()}
      />

      {authNotice && (
        <div
          role="status"
          className="bg-emerald-50 border-b border-emerald-200 text-emerald-950 px-4 py-2 text-xs flex items-center justify-between gap-3 shrink-0"
        >
          <span className="font-medium">{authNotice}</span>
          <button
            type="button"
            onClick={() => setAuthNotice(null)}
            className="text-emerald-800 hover:text-emerald-950 font-semibold cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {activeView === 'navigation' && (
        <NavigationWorkspace
          hazards={hazards}
          user={user}
          lang={lang}
          onChangeLang={handleChangeLanguage}
          onOpenAuth={() => openAuth('driver_login')}
        />
      )}

      {activeView === 'predictor' && <RiskPredictorView />}

      {activeView === 'report' && (
        <ReportHazardView
          user={user}
          hazards={hazards}
          lang={lang}
          onOpenAuth={() => openAuth('driver_login')}
        />
      )}

      {activeView === 'trips' && (
        <TripHistoryView
          user={user}
          onUserUpdated={setUser}
          onOpenAuth={() => openAuth('driver_login')}
        />
      )}

      {activeView === 'admin' && (
        <AdminDashboard
          user={user}
          hazards={hazards}
          lang={lang}
          onRefreshHazards={loadHazards}
          onOpenAdminAuth={() => openAuth('admin_login')}
          onAdminResetComplete={() => {
            setAuthToken(null);
            setUser(null);
            void loadSession();
            openAuth('admin_login');
          }}
        />
      )}

      <AuthModal
        key={authInitialMode + (authModalOpen ? '-open' : '-closed')}
        isOpen={authModalOpen}
        initialMode={authInitialMode}
        adminBootstrap={adminBootstrap}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={(loggedInUser, notice) => {
          setUser(loggedInUser);
          setLang(loggedInUser.preferredLang);
          if (notice) setAuthNotice(notice);
          void loadSession();
        }}
      />

      <AccountSecurityModal
        key={(user?.id ?? 'guest') + (securityModalOpen ? '-sec-open' : '-sec-closed')}
        isOpen={securityModalOpen}
        user={user}
        onClose={() => setSecurityModalOpen(false)}
        onUpdated={(updatedUser) => {
          setUser(updatedUser);
          void loadSession();
        }}
      />
    </div>
  );
}
