import { useCallback, useEffect, useRef, useState } from 'react';
import { DockProvider, DockRoute, findDockRoute } from '@clinic-os/dock-sdk/react';
import { RoleSchema, type Role } from '@clinic-os/schemas';
import {
  FilledButton,
  Frame,
  MessageLine,
  OfflineMessage,
  OpeningSoma,
  PageGuard,
  SkeletonRows,
  WordAction,
} from '@clinic-os/ui';
import { webDocks } from './docks.gen';
import { ClinicList, ClinicSwitcher } from './components/ClinicSwitcher';
import { NotYourPage } from './components/NotYourPage';
import { ReportProblemDialog } from './components/ReportProblemDialog';
import { devEnabledDocks } from './dev-docks';

import { ClinicRoleContext, clinicMenu, menuEntry, useClinicRole } from './lib/clinic-menu';
import {
  fetchMe,
  onClinicChangedElsewhere,
  selectWorkspace,
  signOut,
  type ClinicAccessDto,
  type WorkspaceMembershipDto,
} from './lib/auth-client';
import { getLastApiError, subscribeApiError } from './lib/error-context';
import { landingPath, resolvePostSignInPath } from './lib/post-sign-in-path';
import { AgreementPage } from './pages/AgreementPage';
import { AuthOnboardingPage } from './pages/AuthOnboardingPage';
import { ConsultPage } from './pages/ConsultPage';
import { DevRecorderPage } from './pages/DevRecorderPage';
import { DocksPlanPage } from './pages/DocksPlanPage';
import { MyClinicsPage } from './pages/MyClinicsPage';
import { OwnerOverviewPage } from './pages/OwnerOverviewPage';
import { PatientsPage } from './pages/PatientsPage';
import { PayFirstPage } from './pages/PayFirstPage';
import { ReceptionPage } from './pages/ReceptionPage';
import { SettingsPage } from './pages/SettingsPage';
import { UiKitPage } from './pages/UiKitPage';
import { DownloadData } from './settings/DownloadData';

/** Samples that a clinic never sees. They stay reachable in development for the framework tests. */
const SAMPLE_DOCKS: ReadonlySet<string> = new Set(['hello-dock']);

/** `/` and unknown paths: send each person to where their role starts. */
function HomeRedirect({ replace }: { replace: (path: string, role?: Role) => void }) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [offline, setOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    void (async () => {
      try {
        const me = await fetchMe();
        if (cancelled) return;
        if (!me) return replace('/login');
        if (me.memberships.length === 0) return replace('/onboarding');
        if (me.activeRole) return replace(landingPath(me.activeRole), me.activeRole);
        const only = me.memberships.length === 1 ? me.memberships[0] : undefined;
        if (!only) return replace('/login');
        await selectWorkspace(only.clinic_id);
        if (!cancelled) replace(landingPath(only.role), only.role);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt, replace]);

  return (
    <div className="flex min-h-screen flex-col bg-soma-wash">
      <OfflineMessage offline={offline} />
      <main className="flex flex-1 flex-col items-center justify-center gap-4 p-6">
        {failed ? (
          <>
            <MessageLine tone="danger" lead="Soma could not open.">
              Check the internet and try again.
            </MessageLine>
            <FilledButton onClick={() => setAttempt((n) => n + 1)}>Try again</FilledButton>
          </>
        ) : (
          <OpeningSoma />
        )}
      </main>
    </div>
  );
}

export interface AppProps {
  initialPath?: string;
  /** Enabled dock ids. Until T-009 serves GET /api/docks, none (fail closed) outside dev. */
  enabledDocks?: readonly string[];
  /** Override dev-only route visibility in unit tests; defaults to `import.meta.env.DEV`. */
  devMode?: boolean;
}

export function App(props: AppProps = {}) {
  const [role, setRole] = useState<Role | null>(null);
  return (
    <ClinicRoleContext.Provider value={role}>
      <Pages {...props} onRole={setRole} />
    </ClinicRoleContext.Provider>
  );
}

const ROLE_WORDS: Record<Role, string> = {
  owner: 'owner',
  doctor: 'doctor',
  receptionist: 'reception',
  nurse: 'nurse',
  lab: 'lab',
};

const openFromStart = () => window.location.assign('/');

/** What the frame says about where the person is and who they are. */
interface FrameNames {
  clinicName?: string;
  who?: string;
}

/** `/consult?repeatRx=1` is the page `/consult`. */
const pathOf = (address: string) => address.split(/[?#]/)[0] ?? address;

/** `/my-clinics?add=1` opens the page with the form for a new clinic. */
const asksToAdd = (address: string) => /[?&]add=1\b/.test(address);

/** Signing in and choosing a clinic happen here, so no clinic's features are known yet. */
const BEFORE_CLINIC = ['/', '/login', '/onboarding'];

/** Pages for building Soma. They need no sign-in. */
const DEVELOPER_PAGES = ['ui-kit', 'dev'];

/** "Not now" lasts until the browser tab is closed, for one clinic. */
const laterKey = (clinicId: string) => `soma-agreement-later:${clinicId}`;

/** A session can run out while Soma is open: how old an answer may be when another page opens. */
const ASK_AGAIN_MS = 5 * 60_000;

function Pages({
  initialPath,
  enabledDocks,
  devMode,
  onRole,
}: AppProps & { onRole: (role: Role | null) => void }) {
  const clinicRole = useClinicRole();
  const [pathname, setPathname] = useState<string>(
    initialPath ?? (typeof window !== 'undefined' ? window.location.pathname : '/'),
  );
  const [reportOpen, setReportOpen] = useState(false);
  const [reportInit, setReportInit] = useState<{
    ref?: string | null;
    summary?: string | null;
  }>({});
  const [hasRecentApiError, setHasRecentApiError] = useState(() => getLastApiError() !== null);
  const [memberships, setMemberships] = useState<WorkspaceMembershipDto[]>([]);
  const [activeClinicId, setActiveClinicId] = useState<string | null>(null);
  const [mayAddClinic, setMayAddClinic] = useState(false);
  const [addAsked, setAddAsked] = useState(() =>
    !initialPath && typeof window !== 'undefined' && asksToAdd(window.location.search) ? 1 : 0,
  );
  const [liveDocks, setLiveDocks] = useState<readonly string[] | null>(null);
  /** The clinic's features were asked for, whatever the answer. Until then no page says "not on". */
  const [docksAsked, setDocksAsked] = useState(false);
  const [names, setNames] = useState<FrameNames>({});
  const [doctorsFrontDesk, setDoctorsFrontDesk] = useState(false);
  const [clinicAccess, setClinicAccess] = useState<ClinicAccessDto | null>(null);
  const [agreementAsked, setAgreementAsked] = useState(false);
  /** The agreement is shown in place of the first page. Never later, in the middle of work. */
  const [agreementFirst, setAgreementFirst] = useState(false);
  const [meRole, setMeRole] = useState<Role | null>(null);
  const refreshAccessRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (initialPath || typeof window === 'undefined') return;
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [initialPath]);

  const section = pathname.split('/')[1];
  const inClinic = !BEFORE_CLINIC.includes(pathname) && !DEVELOPER_PAGES.includes(section ?? '');

  useEffect(() => {
    if (!inClinic) return;
    setHasRecentApiError(getLastApiError() !== null);
    return subscribeApiError((err) => setHasRecentApiError(err !== null));
  }, [inClinic]);

  useEffect(() => {
    if (!inClinic || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && (e.code === 'KeyR' || e.key.toLowerCase() === 'r')) {
        e.preventDefault();
        setReportInit({});
        setReportOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inClinic]);

  useEffect(() => {
    if (!inClinic || initialPath || typeof window === 'undefined') return;
    return onClinicChangedElsewhere(() => window.location.assign('/'));
  }, [inClinic, initialPath]);

  // Replaces the address, so Back does not return to a page that only redirects.
  const replace = useCallback(
    (nextPath: string) => {
      if (typeof window !== 'undefined' && !initialPath) {
        window.history.replaceState({}, '', nextPath);
      }
      setPathname(pathOf(nextPath));
    },
    [initialPath],
  );

  /** The page that was asked for by somebody not signed in. It opens after the sign-in. */
  const wanted = useRef<string | null>(null);
  const takeWanted = useCallback(
    (otherwise: string, role?: Role): string => {
      const queryNext =
        !initialPath && typeof window !== 'undefined'
          ? new URLSearchParams(window.location.search).get('next')
          : null;
      const requested = wanted.current ?? queryNext;
      wanted.current = null;
      if (!role) return otherwise;
      return resolvePostSignInPath(requested, role, { doctorsFrontDesk });
    },
    [doctorsFrontDesk, initialPath],
  );
  /** No page of a clinic can work before the sign-in, or before a clinic is chosen. */
  const leaveFor = useCallback(
    (path: '/login' | '/') => {
      if (initialPath || BEFORE_CLINIC.includes(window.location.pathname)) return;
      wanted.current = window.location.pathname + window.location.search;
      replace(path);
    },
    [initialPath, replace],
  );

  // Loads again after each sign-in or choice of clinic, which move here without a page reload.
  // Sync enabled docks from GET /api/docks and listen to /api/realtime/stream so Super Admin
  // DockToggleSwitch updates reflect in the clinic sidebar within < 1 s via SSE (T-010, T-016).
  useEffect(() => {
    if (!inClinic || enabledDocks !== undefined || typeof window === 'undefined') return;
    if (devEnabledDocks().length > 0) return;
    let closed = false;
    let es: EventSource | null = null;

    const refreshDocks = async (): Promise<boolean> => {
      try {
        const res = await fetch('/api/docks', { credentials: 'same-origin' });
        if (!res.ok || closed) return false;
        const body = (await res.json()) as {
          enabled?: unknown;
          role?: unknown;
          front_desk?: unknown;
        };
        const known = RoleSchema.safeParse(body.role);
        if (!closed) onRole(known.success ? known.data : null);
        if (!closed) setDoctorsFrontDesk(body.front_desk === true);
        if (Array.isArray(body.enabled) && !closed) {
          setLiveDocks(body.enabled.filter((x): x is string => typeof x === 'string'));
        }
        return true;
      } catch {
        return false;
      }
    };

    // A trial can end by the clock, and a phone that slept misses messages: ask again on return.
    const onReturn = () => {
      if (document.visibilityState === 'visible') void refreshDocks();
    };
    document.addEventListener('visibilitychange', onReturn);

    void refreshDocks().then((authenticated) => {
      if (!closed) setDocksAsked(true);
      if (!authenticated || closed || typeof EventSource === 'undefined') return;
      es = new EventSource('/api/realtime/stream');
      const handleDockUpdate = (ev: MessageEvent) => {
        refreshAccessRef.current?.();
        try {
          const parsed = JSON.parse(String(ev.data)) as {
            payload?: { enabled_docks?: unknown };
          };
          const next = parsed.payload?.enabled_docks;
          if (Array.isArray(next)) {
            setLiveDocks(next.filter((x): x is string => typeof x === 'string'));
            return;
          }
        } catch {
          // Fall back to /api/docks fetch below.
        }
        void refreshDocks();
      };
      es.addEventListener('docks.updated', handleDockUpdate as EventListener);
      es.addEventListener('realtime.resync', () => {
        refreshAccessRef.current?.();
        void refreshDocks();
      });
    });

    return () => {
      closed = true;
      document.removeEventListener('visibilitychange', onReturn);
      es?.close();
      setLiveDocks(null);
      setDocksAsked(false);
      setDoctorsFrontDesk(false);
      onRole(null);
    };
  }, [enabledDocks, inClinic, onRole]);

  // Who is here: the names in the frame, and the way to the sign-in when nobody is signed in.
  const askedAt = useRef(0);
  const sentToChoose = useRef(false);
  const meSeq = useRef(0);
  const inClinicRef = useRef(inClinic);
  inClinicRef.current = inClinic;
  const loadMe = useCallback(
    (force = false) => {
      if (!inClinic || initialPath) return;
      if (!force && Date.now() - askedAt.current < ASK_AGAIN_MS) return;
      const seq = (meSeq.current += 1);
      void fetchMe()
        .then((me) => {
          if (seq !== meSeq.current || !inClinicRef.current) return;
          if (!me) return leaveFor('/login');
          if (me.activeClinicId === null) {
            // Once only, so a clinic that does not stay chosen can't send the person round and round.
            if (!sentToChoose.current) leaveFor('/');
            sentToChoose.current = true;
            return;
          }
          sentToChoose.current = false;
          const asked = me.agreementAsked === true;
          setAgreementAsked(asked);
          if (askedAt.current === 0) {
            const page = window.location.pathname.split('/')[1];
            setAgreementFirst(
              asked &&
                page !== 'consult' &&
                page !== 'agreement' &&
                window.sessionStorage.getItem(laterKey(me.activeClinicId)) === null,
            );
          }
          askedAt.current = Date.now();
          setMeRole(me.activeRole);
          setClinicAccess(me.clinicAccess ?? null);
          const list = Array.isArray(me.memberships) ? me.memberships : [];
          setMemberships(list);
          setActiveClinicId(me.activeClinicId ?? null);
          setMayAddClinic(me.mayAddClinic === true);
          const here = list.find((m) => m.clinic_id === me.activeClinicId);
          if (!here) return;
          const who = [me.user.full_name, ROLE_WORDS[here.role]].filter(Boolean).join(', ');
          setNames({ clinicName: here.clinic_name, who });
        })
        .catch(() => undefined);
    },
    [inClinic, initialPath, leaveFor],
  );
  useEffect(() => {
    if (!inClinic) return;
    return () => {
      meSeq.current += 1;
      askedAt.current = 0;
      setNames({});
      setClinicAccess(null);
      setAgreementAsked(false);
      setAgreementFirst(false);
      setMeRole(null);
      setMemberships([]);
      setActiveClinicId(null);
      setMayAddClinic(false);
    };
  }, [inClinic]);
  useEffect(() => {
    refreshAccessRef.current = () => loadMe(true);
    return () => {
      refreshAccessRef.current = null;
    };
  }, [loadMe]);
  useEffect(() => {
    loadMe(false);
  }, [loadMe, section]);

  // Another page starts at its top. Within one page, such as patient to patient, nothing moves.
  useEffect(() => {
    if (!initialPath) window.scrollTo(0, 0);
  }, [section, initialPath]);

  const navigate = (nextPath: string) => {
    if (typeof window !== 'undefined' && !initialPath) window.history.pushState({}, '', nextPath);
    setPathname(pathOf(nextPath));
    setAddAsked((n) => (asksToAdd(nextPath) ? n + 1 : 0));
  };
  // From the sign-in or the choice of a clinic to the page that was asked for, if this role can open it.
  const enter = (path: string, role?: Role) => navigate(takeWanted(path, role));
  const enterFromHome = useCallback(
    (path: string, role?: Role) =>
      replace(BEFORE_CLINIC.includes(path) ? path : takeWanted(path, role)),
    [replace, takeWanted],
  );
  const is = (p: string) => pathname === p || pathname.startsWith(`${p}/`);

  if (is('/ui-kit')) return <UiKitPage />;
  if (is('/dev/recorder') && (devMode ?? import.meta.env.DEV)) {
    return <DevRecorderPage onNavigate={navigate} />;
  }
  // a1 (T-009, AGY's screens): sign-in, 3-minute setup, then the reception home.
  if (is('/login')) return <AuthOnboardingPage initialStep={0} onNavigate={enter} />;
  if (is('/onboarding')) return <AuthOnboardingPage initialStep={1} onNavigate={enter} />;
  const devDocks = devEnabledDocks();
  const givenDocks = enabledDocks ?? (devDocks.length > 0 ? devDocks : undefined);
  const resolvedDocks = givenDocks ?? liveDocks ?? [];
  const clinicDocks =
    (devMode ?? import.meta.env.DEV)
      ? webDocks
      : webDocks.filter((d) => !SAMPLE_DOCKS.has(d.manifest.id));

  // After agreeing, everything this person may open is asked for again.
  const openAgain = openFromStart;
  const leave = () => {
    void signOut().finally(() => replace('/login'));
  };

  const clinicPage = () => {
    if (is('/reception')) {
      if (clinicRole === 'lab') {
        return (
          <NotYourPage
            words="This page is for the front desk."
            back="Back to the lab"
            onBack={() => navigate('/lab-lite')}
          />
        );
      }
      return (
        <ReceptionPage onNavigate={navigate} onReplace={replace} enabledDocks={resolvedDocks} />
      );
    }
    if (is('/consult')) {
      const seg = pathname.startsWith('/consult/')
        ? pathname.slice('/consult/'.length).split('/')[0] || null
        : null;
      const queryEnc =
        typeof window !== 'undefined'
          ? new URLSearchParams(window.location.search).get('encounter')
          : null;
      const consultDocks = givenDocks ?? liveDocks ?? undefined;
      return (
        <ConsultPage
          encounterId={seg ?? queryEnc}
          onNavigate={navigate}
          atFrontDesk={clinicRole !== 'doctor' || doctorsFrontDesk}
          {...(consultDocks ? { enabledDocks: consultDocks } : {})}
        />
      );
    }
    if (is('/patients')) {
      if (clinicRole === 'lab') {
        return (
          <NotYourPage
            words="This page is for the clinic team."
            back="Back to the lab"
            onBack={() => navigate('/lab-lite')}
          />
        );
      }
      const patientId = pathname.startsWith('/patients/')
        ? pathname.slice('/patients/'.length).split('/')[0] || null
        : null;
      return (
        <PatientsPage
          selectedPatientId={patientId}
          onNavigate={navigate}
          {...(enabledDocks ? { enabledDocks } : {})}
          liveDocks={liveDocks}
        />
      );
    }
    if (is('/settings')) return <SettingsPage onNavigate={navigate} />;
    if (is('/overview')) {
      if (clinicRole && clinicRole !== 'owner') {
        return (
          <NotYourPage
            words="This page is for the clinic's owner."
            back={
              clinicRole === 'doctor'
                ? 'Back to the consultation'
                : clinicRole === 'lab'
                  ? 'Back to the lab'
                  : 'Back to the front desk'
            }
            onBack={() => navigate(landingPath(clinicRole))}
          />
        );
      }
      return <OwnerOverviewPage onNavigate={navigate} />;
    }
    if (is('/agreement')) {
      const role = clinicRole ?? meRole;
      if (role && role !== 'owner') {
        return (
          <NotYourPage
            words="This page is for the clinic's owner."
            back="Back"
            onBack={() => navigate(landingPath(role))}
          />
        );
      }
      return <AgreementPage onContinue={openAgain} />;
    }
    if (is('/docks')) return <DocksPlanPage onNavigate={navigate} />;
    if (is('/my-clinics')) {
      return (
        <MyClinicsPage
          addAsked={addAsked}
          onAdded={() => refreshAccessRef.current?.()}
          onNavigate={navigate}
        />
      );
    }

    const dockPath = is('/templates') ? '/templates-formulary' : pathname;
    if (!findDockRoute(clinicDocks, dockPath)) return null;
    return (
      <main className="flex min-w-0 flex-1 flex-col">
        {givenDocks || liveDocks || docksAsked || initialPath ? (
          <DockRoute path={dockPath} />
        ) : (
          <div className="p-5">
            <SkeletonRows rows={5} label="Opening the page" />
          </div>
        )}
      </main>
    );
  };

  const page = clinicPage();
  if (!page) return <HomeRedirect replace={enterFromHome} />;

  const effectiveRole = clinicRole ?? meRole;
  const blocked = clinicAccess?.kind === 'blocked';
  const showDueBanner = clinicAccess?.kind === 'due_notice' && !is('/consult');

  // A clinic that is closed to them must not keep anyone from their other clinics.
  const otherClinics = memberships.length > 1 && (
    <section aria-label="Other clinics" className="w-full border-t border-soma-line pt-3">
      <h2 className="font-semibold text-soma-ink">Open another clinic</h2>
      <ClinicList
        memberships={memberships.filter((m) => m.clinic_id !== activeClinicId)}
        activeClinicId={activeClinicId}
      />
    </section>
  );

  const reportDialog = (
    <ReportProblemDialog
      open={reportOpen}
      pagePath={pathname}
      initialRef={reportInit.ref ?? null}
      initialSummary={reportInit.summary ?? null}
      onClose={() => {
        setReportOpen(false);
        setReportInit({});
      }}
    />
  );

  const payFirst = clinicAccess?.reason === 'payment';
  if (blocked && payFirst && effectiveRole === 'owner') {
    return (
      <>
        <PayFirstPage
          clinicName={names.clinicName ?? 'your clinic'}
          onOpen={openAgain}
          onReport={() => {
            setReportInit({});
            setReportOpen(true);
          }}
          onSignOut={leave}
          otherClinics={otherClinics}
        />
        {reportDialog}
      </>
    );
  }

  if (
    blocked &&
    (payFirst || clinicAccess.reason === 'agreement' || clinicAccess.reason === 'price')
  ) {
    const priceFirst = clinicAccess.reason === 'price';
    if (effectiveRole === 'owner' && !priceFirst) {
      return <AgreementPage onContinue={openAgain} onSignOut={leave} otherClinics={otherClinics} />;
    }
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-soma-wash p-6 font-soma">
        <main className="flex w-full max-w-lg flex-col gap-5 bg-soma-band p-6">
          <h1 className="text-soma-lg font-semibold text-soma-ink">
            {priceFirst
              ? `${names.clinicName ?? 'This clinic'} is not open yet`
              : 'Your clinic opens soon'}
          </h1>
          <p className="text-soma-ink">
            {payFirst
              ? 'AnAtom has to receive the clinic’s first payment. Then everybody can start.'
              : !priceFirst
                ? 'The clinic’s owner has to sign in and agree to the terms first. Then everybody can start.'
                : effectiveRole === 'owner'
                  ? 'Your details are saved. AnAtom sets the price next. Then you accept the agreement and pay here, and the clinic opens. Come back and press Check again to see if it is ready.'
                  : 'AnAtom sets its price first. Then the clinic’s owner accepts the agreement and pays, and everybody can start.'}
          </p>
          {otherClinics}
          <div className="flex flex-wrap items-center gap-4">
            <FilledButton onClick={openAgain}>Check again</FilledButton>
            <WordAction
              onClick={() => {
                setReportInit({});
                setReportOpen(true);
              }}
            >
              Report a problem
            </WordAction>
            <WordAction onClick={leave}>Sign out</WordAction>
          </div>
        </main>
        {reportDialog}
      </div>
    );
  }

  if (blocked) {
    const title =
      clinicAccess.reason === 'paused'
        ? 'Clinic access paused'
        : clinicAccess.reason === 'cancelled'
          ? 'Clinic access cancelled'
          : 'Clinic access stopped';
    const detail =
      clinicAccess.reason === 'paused'
        ? 'Access for this clinic is paused. Contact Soma support to resume.'
        : clinicAccess.reason === 'cancelled'
          ? 'Access for this clinic has been cancelled. Contact Soma support for help.'
          : 'Access for this clinic stopped after the payment due period ended. Contact Soma support to resume.';
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-soma-wash p-6 font-soma">
        <main className="flex w-full max-w-lg flex-col gap-5 bg-soma-band p-6">
          <div className="flex flex-col gap-2">
            <h1 className="text-soma-lg font-semibold text-soma-ink">{title}</h1>
            <p className="text-soma-ink">{detail}</p>
            {clinicAccess.notice_note && (
              <p className="text-soma-sm text-soma-muted">Note: {clinicAccess.notice_note}</p>
            )}
          </div>
          {otherClinics}
          {effectiveRole === 'owner' && (
            <div className="border-t border-soma-line pt-4">
              <DownloadData clinicName={names.clinicName ?? 'Clinic'} />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-4 border-t border-soma-line pt-3">
            <WordAction
              onClick={() => {
                setReportInit({});
                setReportOpen(true);
              }}
            >
              Report a problem
            </WordAction>
            <WordAction onClick={leave}>Sign out</WordAction>
          </div>
        </main>
        {reportDialog}
      </div>
    );
  }

  if (agreementFirst && activeClinicId) {
    return (
      <AgreementPage
        onContinue={openAgain}
        onLater={() => {
          window.sessionStorage.setItem(laterKey(activeClinicId), '1');
          setAgreementFirst(false);
        }}
        onSignOut={leave}
      />
    );
  }

  const dueDays = clinicAccess?.days_left;
  const dueBannerText =
    clinicAccess?.kind === 'due_notice'
      ? `Access stops ${
          dueDays === 0
            ? `at the end of today (${clinicAccess.ends_on} IST)`
            : dueDays === 1
              ? `in 1 day (end of ${clinicAccess.ends_on} IST)`
              : `in ${dueDays} days (end of ${clinicAccess.ends_on} IST)`
        }.${clinicAccess.notice_note ? ` ${clinicAccess.notice_note}` : ''}`
      : null;

  const clinicSwitcher =
    names.clinicName && (memberships.length > 1 || mayAddClinic) ? (
      <ClinicSwitcher
        clinicName={names.clinicName}
        mayAddClinic={mayAddClinic}
        memberships={memberships}
        activeClinicId={activeClinicId}
      />
    ) : undefined;

  // One frame for every page of the clinic: it stays in place while the page inside changes.
  return (
    <DockProvider docks={clinicDocks} enabled={resolvedDocks}>
      <Frame
        items={clinicMenu({
          role: clinicRole,
          docks: givenDocks ?? liveDocks ?? (docksAsked ? [] : null),
          doctorsFrontDesk,
        })}
        current={menuEntry(pathname)}
        onNavigate={navigate}
        clinicSwitcher={clinicSwitcher}
        footer={
          <div className="flex flex-col gap-0.5">
            <WordAction
              className={
                hasRecentApiError
                  ? 'min-h-[36px] self-start px-1 text-soma-sm font-semibold text-soma-pen underline underline-offset-[3px]'
                  : 'min-h-[36px] self-start px-1 text-soma-sm font-normal text-soma-muted hover:text-soma-ink'
              }
              onClick={() => {
                setReportInit({});
                setReportOpen(true);
              }}
            >
              {hasRecentApiError ? 'Report error' : 'Report a problem'}
            </WordAction>
          </div>
        }
        {...names}
      >
        {showDueBanner && dueBannerText && (
          <div className="px-4 pt-3">
            <MessageLine
              tone="warn"
              lead={clinicAccess?.status === 'cancelled' ? 'Access ending:' : 'Payment due:'}
            >
              {dueBannerText}
            </MessageLine>
          </div>
        )}
        {agreementAsked && !is('/consult') && !is('/agreement') && (
          <div className="px-4 pt-3">
            <MessageLine lead="Your agreement with AnAtom is ready.">
              <WordAction onClick={() => navigate('/agreement')}>Read and agree</WordAction>
            </MessageLine>
          </div>
        )}
        <PageGuard
          page={pathname}
          onReport={({ errorName }) => {
            setReportInit({
              summary: errorName ? `Page crashed (${errorName})` : 'Page could not be shown',
            });
            setReportOpen(true);
          }}
        >
          {page}
        </PageGuard>
      </Frame>
      {reportDialog}
    </DockProvider>
  );
}
