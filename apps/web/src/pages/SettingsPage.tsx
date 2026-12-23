import type { Role } from '@clinic-os/schemas';
import { ClinicalToast, TableSkeleton, cn, loadDevanagariFont } from '@clinic-os/ui';
import { CheckCircle2, FileText, Lock, Printer, Shield, Upload, UserPlus } from 'lucide-react';
import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { ClinicChrome } from '../components/ClinicChrome';
import { fetchMe } from '../lib/auth-client';
import {
  changeStaffRole,
  fetchAuditLogs,
  fetchEnabledDocks,
  fetchSettings,
  inviteClinicStaff,
  removeStaffMember,
  resolveSignatureImgSrc,
  revokeClinicInvite,
  saveSettings,
  uploadSignatureFile,
  type AuditLogEntryDto,
  type ClinicInviteDto,
  type ClinicMemberDto,
  type SettingsResponseDto,
} from '../lib/clinic-api';

export type SettingsTab =
  'letterhead' | 'clinic' | 'doctor' | 'team' | 'consent' | 'docks' | 'audit' | 'privacy';

export interface SettingsPageProps {
  initialTab?: SettingsTab;
  onNavigate?: (path: string) => void;
  /** Optional preloaded state for isolated SSR / unit tests. */
  initialState?: {
    settings: SettingsResponseDto;
    auditLogs?: AuditLogEntryDto[];
    enabledDocks?: string[];
  };
}

const TABS: readonly { id: SettingsTab; label: string }[] = [
  { id: 'letterhead', label: 'Letterhead Calibrator' },
  { id: 'clinic', label: 'Clinic & Branches' },
  { id: 'doctor', label: 'Doctor Profile & Signature' },
  { id: 'team', label: 'Team & Roles' },
  { id: 'consent', label: 'Desk Consent Card (EN/हिं)' },
  { id: 'docks', label: 'Enabled Dock Settings' },
  { id: 'audit', label: 'Audit Log' },
  { id: 'privacy', label: 'Offline Sync & Privacy' },
];

function formatIstTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  }).format(d);
}

function formatAuditDetails(entry: AuditLogEntryDto): string {
  const parts: string[] = [];
  if (entry.entity_id) parts.push(`${entry.entity_type}:${entry.entity_id.slice(0, 8)}`);
  for (const [k, v] of Object.entries(entry.metadata)) {
    if (v !== null && v !== '') parts.push(`${k}=${String(v)}`);
  }
  return parts.join(' · ') || '—';
}

export function SettingsPage({
  initialTab = 'letterhead',
  onNavigate,
  initialState,
}: SettingsPageProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [loading, setLoading] = useState(!initialState);
  const [saving, setSaving] = useState(false);
  const [uploadingSig, setUploadingSig] = useState(false);
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const [role, setRole] = useState<Role>(initialState?.settings.role ?? 'owner');

  // Clinic & settings form state
  const [clinicName, setClinicName] = useState(
    initialState?.settings.clinic?.name ?? 'Arogya Care Clinic',
  );
  const [city, setCity] = useState(initialState?.settings.clinic?.city ?? '');
  const [stateName, setStateName] = useState(initialState?.settings.clinic?.state ?? '');
  const [dataRegion, setDataRegion] = useState(
    initialState?.settings.clinic?.data_region ?? 'ap-mumbai-1',
  );
  const [practiceType, setPracticeType] = useState<'solo' | 'polyclinic' | 'specialty'>(
    initialState?.settings.settings.practice_type ?? 'solo',
  );
  const [phone, setPhone] = useState(initialState?.settings.settings.phone ?? '');

  // Letterhead state
  const [paperMode, setPaperMode] = useState<'blank' | 'preprinted'>(
    initialState?.settings.settings.letterhead.mode ?? 'preprinted',
  );
  const [paperSize, setPaperSize] = useState<'A4' | 'A5'>(
    initialState?.settings.settings.letterhead.paper_size ?? 'A4',
  );
  const [topMarginMm, setTopMarginMm] = useState(
    initialState?.settings.settings.letterhead.top_margin_mm ?? 42,
  );
  const [bottomMarginMm, setBottomMarginMm] = useState(
    initialState?.settings.settings.letterhead.bottom_margin_mm ?? 24,
  );
  const [leftMarginMm, setLeftMarginMm] = useState(
    initialState?.settings.settings.letterhead.left_margin_mm ?? 16,
  );

  // Doctor profile & signature state
  const [doctorName, setDoctorName] = useState('Dr. Ananya Sharma');
  const [regNumber, setRegNumber] = useState(
    initialState?.settings.settings.owner_doctor_profile?.registration_number ?? '',
  );
  const [council, setCouncil] = useState(
    initialState?.settings.settings.owner_doctor_profile?.council ?? 'State Medical Council',
  );
  const [qualificationsText, setQualificationsText] = useState(
    initialState?.settings.settings.owner_doctor_profile?.qualifications.join(', ') ?? 'MBBS',
  );
  const [specialty, setSpecialty] = useState(
    initialState?.settings.settings.owner_doctor_profile?.specialty ?? '',
  );
  const [signatureUrl, setSignatureUrl] = useState<string | null>(
    initialState?.settings.settings.owner_doctor_profile?.signature_url ?? null,
  );

  // Team & invites state
  const [members, setMembers] = useState<ClinicMemberDto[]>(initialState?.settings.members ?? []);
  const [invites, setInvites] = useState<ClinicInviteDto[]>(initialState?.settings.invites ?? []);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('receptionist');
  const [inviteReg, setInviteReg] = useState('');
  const [inviteCouncil, setInviteCouncil] = useState('State Medical Council');
  const [inviting, setInviting] = useState(false);
  const [myUserId, setMyUserId] = useState<string | null>(null);

  // The staff change waiting for confirmation (T-082)
  const [staffAction, setStaffAction] = useState<{
    kind: 'role' | 'remove';
    member: ClinicMemberDto;
  } | null>(null);
  const [newRole, setNewRole] = useState<Role>('receptionist');
  const [newReg, setNewReg] = useState('');
  const [newCouncil, setNewCouncil] = useState('');
  const [newQualifications, setNewQualifications] = useState('');
  const [staffError, setStaffError] = useState<string | null>(null);
  const [staffSaving, setStaffSaving] = useState(false);

  // Consent card language (strictly one language at a time)
  const [consentLang, setConsentLang] = useState<'en' | 'hi'>('en');

  // Docks & Audit log
  const [enabledDocks, setEnabledDocks] = useState<string[]>(initialState?.enabledDocks ?? []);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntryDto[]>(initialState?.auditLogs ?? []);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditActionFilter, setAuditActionFilter] = useState('');
  const [auditEntityFilter, setAuditEntityFilter] = useState('');

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3200);
  };

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const applySettingsResponse = (
    res: SettingsResponseDto,
    me: Awaited<ReturnType<typeof fetchMe>> | null,
    docks: string[],
  ) => {
    setRole(res.role);
    if (res.clinic) {
      setClinicName(res.clinic.name);
      setCity(res.clinic.city ?? '');
      setStateName(res.clinic.state ?? '');
      setDataRegion(res.clinic.data_region);
    }
    setPracticeType(res.settings.practice_type);
    setPhone(res.settings.phone ?? '');
    setPaperMode(res.settings.letterhead.mode);
    setPaperSize(res.settings.letterhead.paper_size);
    setTopMarginMm(res.settings.letterhead.top_margin_mm);
    setBottomMarginMm(res.settings.letterhead.bottom_margin_mm);
    setLeftMarginMm(res.settings.letterhead.left_margin_mm ?? 16);

    if (me) setMyUserId(me.user.id);
    if (me?.user.full_name) setDoctorName(me.user.full_name);
    const doc = res.settings.owner_doctor_profile;
    if (doc) {
      setRegNumber(doc.registration_number);
      setCouncil(doc.council);
      setQualificationsText(doc.qualifications.join(', '));
      setSpecialty(doc.specialty ?? '');
      setSignatureUrl(doc.signature_url);
    }
    setMembers(res.members);
    setInvites(res.invites);
    setEnabledDocks(docks);
  };

  const loadAllSettings = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [res, me, docks] = await Promise.all([
        fetchSettings(),
        fetchMe().catch(() => null),
        fetchEnabledDocks(),
      ]);
      applySettingsResponse(res, me, docks);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load settings');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialState) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const [res, me, docks] = await Promise.all([
          fetchSettings(),
          fetchMe().catch(() => null),
          fetchEnabledDocks(),
        ]);
        if (!cancelled) applySettingsResponse(res, me, docks);
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to load settings');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialState]);

  useEffect(() => {
    if (initialState || tab !== 'audit') return;
    let cancelled = false;
    void (async () => {
      setLoadingAudit(true);
      try {
        const logs = await fetchAuditLogs({
          ...(auditActionFilter ? { action: auditActionFilter } : {}),
          ...(auditEntityFilter ? { entity_type: auditEntityFilter } : {}),
        });
        if (!cancelled) setAuditLogs(logs);
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to load audit log');
        }
      } finally {
        if (!cancelled) setLoadingAudit(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab, auditActionFilter, auditEntityFilter, initialState]);

  const handleSaveSettings = async () => {
    if (role !== 'owner') {
      setErrorMsg('Only the clinic owner can save clinic settings.');
      return;
    }
    setErrorMsg(null);
    setSaving(true);
    try {
      const quals = qualificationsText
        .split(',')
        .map((q) => q.trim())
        .filter(Boolean);
      const hasDoctorProfile = regNumber.trim().length > 0;
      await saveSettings({
        clinic: {
          name: clinicName.trim() || 'Clinic',
          city: city.trim() || null,
          state: stateName.trim() || null,
        },
        practice_type: practiceType,
        phone: phone.trim() || null,
        letterhead: {
          mode: paperMode,
          paper_size: paperSize,
          top_margin_mm: topMarginMm,
          bottom_margin_mm: bottomMarginMm,
          left_margin_mm: leftMarginMm,
        },
        ...(hasDoctorProfile
          ? {
              owner_doctor_profile: {
                registration_number: regNumber.trim(),
                council: council.trim() || 'State Medical Council',
                qualifications: quals.length > 0 ? quals : ['MBBS'],
                specialty: specialty.trim() || null,
                signature_url: signatureUrl,
              },
            }
          : {}),
        ...(doctorName.trim() ? { doctor_full_name: doctorName.trim() } : {}),
      });
      showToast('Settings saved');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save settings');
    } finally {
      setSaving(false);
    }
  };

  const handleSignatureUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setUploadingSig(true);
    try {
      const uploaded = await uploadSignatureFile(file);
      setSignatureUrl(uploaded.signature_url);
      showToast('Signature uploaded to storage');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Signature upload failed');
    } finally {
      setUploadingSig(false);
      e.target.value = '';
    }
  };

  const handleInviteStaff = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInviting(true);
    try {
      const res = await inviteClinicStaff({
        email: inviteEmail.trim(),
        full_name: inviteName.trim(),
        role: inviteRole,
        doctor_profile:
          inviteRole === 'doctor'
            ? {
                registration_number: inviteReg.trim() || 'PENDING-REG',
                council: inviteCouncil.trim() || 'State Medical Council',
                qualifications: ['MBBS'],
                specialty: null,
                signature_url: null,
              }
            : null,
      });
      setInviteName('');
      setInviteEmail('');
      setInviteReg('');
      await loadAllSettings();
      showToast(res.outcome === 'member' ? 'Staff member added' : 'Staff invitation sent');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not send invitation');
    } finally {
      setInviting(false);
    }
  };

  const handleRevokeInvite = async (id: string) => {
    setErrorMsg(null);
    try {
      await revokeClinicInvite(id);
      setInvites((prev) => prev.filter((i) => i.id !== id));
      showToast('Invitation revoked');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not revoke invitation');
    }
  };

  const openStaffAction = (kind: 'role' | 'remove', member: ClinicMemberDto) => {
    setNewRole(member.role);
    setNewReg('');
    setNewCouncil('');
    setNewQualifications('');
    setStaffError(null);
    setStaffAction({ kind, member });
  };

  const closeStaffAction = () => {
    if (!staffSaving) setStaffAction(null);
  };

  const handleConfirmStaffAction = async (e: FormEvent) => {
    e.preventDefault();
    if (!staffAction) return;
    const { kind, member } = staffAction;
    setStaffError(null);
    setStaffSaving(true);
    try {
      if (kind === 'remove') {
        await removeStaffMember(member.id);
      } else {
        await changeStaffRole(member.id, {
          role: newRole,
          doctor_profile:
            newRole === 'doctor'
              ? {
                  registration_number: newReg.trim(),
                  council: newCouncil.trim(),
                  qualifications: newQualifications
                    .split(',')
                    .map((q) => q.trim())
                    .filter(Boolean),
                  specialty: null,
                  signature_url: null,
                }
              : null,
        });
      }
      setStaffAction(null);
      await loadAllSettings();
      showToast(kind === 'remove' ? 'Staff member removed' : 'Role changed');
    } catch (err) {
      setStaffError(err instanceof Error ? err.message : 'Could not save this change');
    } finally {
      setStaffSaving(false);
    }
  };

  const handleSwitchConsentLanguage = (lang: 'en' | 'hi') => {
    setConsentLang(lang);
    if (lang === 'hi') {
      void loadDevanagariFont().catch(() => undefined);
    }
  };

  const resolvedSigSrc = resolveSignatureImgSrc(signatureUrl);
  const canEdit = role === 'owner';
  const activeOwners = members.filter((m) => m.active && m.role === 'owner').length;
  // The server refuses these too; hiding them saves the owner a dead end.
  const isLastOwner = (m: ClinicMemberDto) => m.role === 'owner' && activeOwners <= 1;

  return (
    <ClinicChrome
      active="settings"
      clinicName={clinicName}
      subtitle="Settings"
      offline={isOffline}
      {...(onNavigate ? { onNavigate } : {})}
      headerRight={
        <button
          type="button"
          disabled={saving || !canEdit}
          onClick={() => void handleSaveSettings()}
          className="min-h-[36px] px-gutter-md rounded bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm disabled:opacity-50 transition-colors duration-state-change"
        >
          {saving ? 'Saving...' : 'Save Changes'}
        </button>
      }
    >
      <div className="flex-1 max-w-6xl mx-auto w-full grid grid-cols-1 lg:grid-cols-12">
        {/* Clean Left Sub-Menu */}
        <aside className="lg:col-span-3 border-r border-light-outline-variant p-gutter-lg flex flex-col gap-gutter-xs print:hidden">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              id={`nav-${item.id}`}
              aria-current={tab === item.id ? 'page' : undefined}
              onClick={() => setTab(item.id)}
              className={cn(
                'min-h-[44px] px-gutter-md rounded text-left font-label text-label-sm transition-colors duration-state-change',
                tab === item.id
                  ? 'bg-light-primary-container text-light-on-primary-container'
                  : 'text-light-on-surface-variant hover:bg-light-surface-container',
              )}
            >
              {item.label}
            </button>
          ))}
        </aside>

        {/* Main Settings Content */}
        <main className="lg:col-span-9 p-gutter-xl flex flex-col gap-gutter-lg">
          {errorMsg ? (
            <div
              role="alert"
              className="rounded-lg border border-safety-red/30 bg-safety-red-bg px-gutter-md py-gutter-sm text-on-safety-red-bg text-body-sm print:hidden"
            >
              {errorMsg}
            </div>
          ) : null}

          {loading ? (
            <TableSkeleton
              columns={[
                { label: 'Setting', widthClass: 'w-2/5' },
                { label: 'Value', widthClass: 'flex-1' },
              ]}
              rows={4}
            />
          ) : null}

          {/* 1. Letterhead Calibrator */}
          {!loading && tab === 'letterhead' ? (
            <section
              id="set-letterhead"
              className="grid grid-cols-1 md:grid-cols-2 gap-gutter-xl items-start"
            >
              <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-lg print:hidden">
                <div>
                  <h1 className="font-headline text-headline-md text-light-on-surface">
                    Letterhead Calibrator
                  </h1>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Align printed prescriptions with your clinic&apos;s pre-printed paper.
                  </p>
                </div>

                <div className="flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Paper Mode
                  </span>
                  <div className="grid grid-cols-2 gap-gutter-sm">
                    <button
                      type="button"
                      aria-pressed={paperMode === 'preprinted'}
                      onClick={() => setPaperMode('preprinted')}
                      className={cn(
                        'min-h-[44px] rounded font-label text-label-sm border transition-colors duration-state-change',
                        paperMode === 'preprinted'
                          ? 'bg-light-primary-container text-light-on-primary-container border-light-primary'
                          : 'border-light-outline-variant text-light-on-surface',
                      )}
                    >
                      Pre-Printed
                    </button>
                    <button
                      type="button"
                      aria-pressed={paperMode === 'blank'}
                      onClick={() => setPaperMode('blank')}
                      className={cn(
                        'min-h-[44px] rounded font-label text-label-sm border transition-colors duration-state-change',
                        paperMode === 'blank'
                          ? 'bg-light-primary-container text-light-on-primary-container border-light-primary'
                          : 'border-light-outline-variant text-light-on-surface',
                      )}
                    >
                      Printed Header
                    </button>
                  </div>
                </div>

                <div className="flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Paper Size
                  </span>
                  <div className="grid grid-cols-2 gap-gutter-sm">
                    {(['A4', 'A5'] as const).map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        aria-pressed={paperSize === sz}
                        onClick={() => setPaperSize(sz)}
                        className={cn(
                          'min-h-[40px] rounded font-label text-label-sm border transition-colors duration-state-change',
                          paperSize === sz
                            ? 'bg-light-primary-container text-light-on-primary-container border-light-primary'
                            : 'border-light-outline-variant text-light-on-surface',
                        )}
                      >
                        {sz}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="flex flex-col gap-gutter-xs tabular-nums">
                  <div className="flex justify-between font-label text-label-sm">
                    <span className="text-light-on-surface-variant">Top Header Margin</span>
                    <span id="val-top" className="text-light-on-surface">
                      {`${topMarginMm} mm`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={12}
                    max={64}
                    value={topMarginMm}
                    aria-label="Top Header Margin (mm)"
                    onChange={(e) => setTopMarginMm(Number(e.target.value))}
                    className="accent-light-primary"
                  />
                </label>

                <label className="flex flex-col gap-gutter-xs tabular-nums">
                  <div className="flex justify-between font-label text-label-sm">
                    <span className="text-light-on-surface-variant">Bottom Footer Margin</span>
                    <span id="val-bottom" className="text-light-on-surface">
                      {`${bottomMarginMm} mm`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={12}
                    max={48}
                    value={bottomMarginMm}
                    aria-label="Bottom Footer Margin (mm)"
                    onChange={(e) => setBottomMarginMm(Number(e.target.value))}
                    className="accent-light-primary"
                  />
                </label>

                <label className="flex flex-col gap-gutter-xs tabular-nums">
                  <div className="flex justify-between font-label text-label-sm">
                    <span className="text-light-on-surface-variant">Left Margin</span>
                    <span id="val-left" className="text-light-on-surface">
                      {`${leftMarginMm} mm`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={8}
                    max={40}
                    value={leftMarginMm}
                    aria-label="Left Margin (mm)"
                    onChange={(e) => setLeftMarginMm(Number(e.target.value))}
                    className="accent-light-primary"
                  />
                </label>

                <button
                  type="button"
                  onClick={() => {
                    if (typeof window !== 'undefined') window.print();
                  }}
                  className="min-h-[44px] w-full rounded border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container inline-flex items-center justify-center gap-2"
                >
                  <Printer className="w-4 h-4" aria-hidden="true" />
                  Test Print
                </button>
              </div>

              {/* Live Paper Margin Preview */}
              <div
                className={cn(
                  'bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col justify-between',
                  paperSize === 'A5' ? 'aspect-[148/210]' : 'aspect-[210/297]',
                )}
              >
                <div
                  id="preview-sheet"
                  className="border border-dashed border-light-primary/60 rounded p-gutter-md flex-1 flex flex-col justify-between"
                  style={{
                    marginTop: `${topMarginMm}px`,
                    marginBottom: `${bottomMarginMm}px`,
                    marginLeft: `${leftMarginMm}px`,
                  }}
                >
                  <div>
                    {paperMode === 'blank' ? (
                      <div className="pb-gutter-sm mb-gutter-sm border-b border-light-outline-variant">
                        <p className="font-headline text-title-md text-light-on-surface">
                          {clinicName}
                        </p>
                        <p className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
                          {[city, stateName, phone].filter(Boolean).join(' · ') || 'OPD Clinic'}
                        </p>
                      </div>
                    ) : null}
                    <p className="font-label text-label-lg text-light-on-surface">
                      Test Patient · 48M
                    </p>
                    <p className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
                      19 Dec 2026 · BP 140/90
                    </p>
                    <div className="mt-gutter-md pt-gutter-md border-t border-light-outline-variant font-body text-body-sm text-light-on-surface">
                      1. Dolo 650 · 1-1-1 · After food · 5 days
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    {resolvedSigSrc ? (
                      <img
                        src={resolvedSigSrc}
                        alt="Doctor signature preview"
                        className="h-10 object-contain"
                      />
                    ) : null}
                    <p className="font-body text-body-sm text-light-on-surface-variant text-right">
                      {doctorName}
                      {regNumber ? ` (${regNumber})` : ''}
                    </p>
                  </div>
                </div>
              </div>
            </section>
          ) : null}

          {/* 2. Clinic & Branches */}
          {!loading && tab === 'clinic' ? (
            <section
              id="set-clinic"
              className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xl flex flex-col gap-gutter-lg"
            >
              <div>
                <h1 className="font-headline text-headline-md text-light-on-surface">
                  Clinic &amp; Branches
                </h1>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Clinic name, phone number printed on prescriptions, and India data region.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Clinic Name
                  </span>
                  <input
                    value={clinicName}
                    disabled={!canEdit}
                    onChange={(e) => setClinicName(e.target.value)}
                    className="h-10 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-md"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Practice Type
                  </span>
                  <select
                    value={practiceType}
                    disabled={!canEdit}
                    onChange={(e) =>
                      setPracticeType(e.target.value as 'solo' | 'polyclinic' | 'specialty')
                    }
                    className="h-10 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-md"
                  >
                    <option value="solo">Solo Practice</option>
                    <option value="polyclinic">Polyclinic (2–5 Doctors)</option>
                    <option value="specialty">Specialty Clinic</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    City
                  </span>
                  <input
                    value={city}
                    disabled={!canEdit}
                    onChange={(e) => setCity(e.target.value)}
                    className="h-10 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-md"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    State
                  </span>
                  <input
                    value={stateName}
                    disabled={!canEdit}
                    onChange={(e) => setStateName(e.target.value)}
                    className="h-10 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-md"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Clinic Contact Phone (+91)
                  </span>
                  <input
                    value={phone}
                    disabled={!canEdit}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+919820144120"
                    className="h-10 px-gutter-md rounded border border-light-outline-variant bg-light-surface font-mono text-body-md"
                  />
                </label>
                <div className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Data Region
                  </span>
                  <div className="h-10 px-gutter-md rounded border border-light-outline-variant bg-light-surface-container-low flex items-center font-mono text-body-sm text-light-on-surface-variant">
                    {dataRegion} (India)
                  </div>
                </div>
              </div>
            </section>
          ) : null}

          {/* 3. Doctor Profile & Signature */}
          {!loading && tab === 'doctor' ? (
            <section
              id="set-doctor"
              className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xl flex flex-col gap-gutter-lg"
            >
              <div>
                <h1 className="font-headline text-headline-md text-light-on-surface">
                  Doctor Profile &amp; Signature
                </h1>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Mandatory NMC/IMC registration fields and digital signature printed on
                  prescriptions.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Doctor Full Name
                  </span>
                  <input
                    value={doctorName}
                    disabled={!canEdit}
                    onChange={(e) => setDoctorName(e.target.value)}
                    className="h-10 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-md"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Registration Number (NMC/IMC)
                  </span>
                  <input
                    value={regNumber}
                    disabled={!canEdit}
                    onChange={(e) => setRegNumber(e.target.value)}
                    placeholder="KMC-48291"
                    className="h-10 px-gutter-md rounded border border-light-outline-variant bg-light-surface font-mono text-body-md"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Medical Council
                  </span>
                  <input
                    value={council}
                    disabled={!canEdit}
                    onChange={(e) => setCouncil(e.target.value)}
                    className="h-10 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-md"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Qualifications
                  </span>
                  <input
                    value={qualificationsText}
                    disabled={!canEdit}
                    onChange={(e) => setQualificationsText(e.target.value)}
                    placeholder="MBBS, MD"
                    className="h-10 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-md"
                  />
                </label>
                <label className="md:col-span-2 flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Specialty (optional)
                  </span>
                  <input
                    value={specialty}
                    disabled={!canEdit}
                    onChange={(e) => setSpecialty(e.target.value)}
                    placeholder="General Medicine"
                    className="h-10 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-md"
                  />
                </label>
              </div>

              <div className="border-t border-light-outline-variant pt-gutter-lg flex flex-col gap-gutter-md">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Doctor Signature (stored in Mumbai GCS)
                </span>
                <div className="flex flex-wrap items-center gap-gutter-lg">
                  <label className="min-h-[40px] px-gutter-md rounded border border-light-outline-variant hover:bg-light-surface-container cursor-pointer inline-flex items-center gap-2 font-label text-label-sm text-light-on-surface">
                    <Upload className="w-4 h-4 text-light-primary" aria-hidden="true" />
                    {uploadingSig ? 'Uploading...' : 'Upload Signature PNG/JPG'}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      aria-label="Upload doctor signature"
                      disabled={uploadingSig}
                      onChange={handleSignatureUpload}
                      className="sr-only"
                    />
                  </label>
                  {resolvedSigSrc ? (
                    <div className="border border-light-outline-variant rounded p-gutter-sm bg-light-surface-container-low">
                      <img
                        src={resolvedSigSrc}
                        alt="Uploaded doctor signature"
                        className="h-12 object-contain"
                      />
                    </div>
                  ) : (
                    <span className="font-body text-body-sm text-light-on-surface-variant">
                      No signature uploaded yet.
                    </span>
                  )}
                </div>
              </div>
            </section>
          ) : null}

          {/* 4. Team & Roles */}
          {!loading && tab === 'team' ? (
            <section id="set-team" className="flex flex-col gap-gutter-lg">
              <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xl flex flex-col gap-gutter-md">
                <h1 className="font-headline text-headline-md text-light-on-surface">
                  Team &amp; Roles
                </h1>
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-light-outline-variant font-label text-label-sm text-light-on-surface-variant">
                      <th className="py-gutter-sm pr-gutter-md">Name</th>
                      <th className="py-gutter-sm px-gutter-md">Email</th>
                      <th className="py-gutter-sm px-gutter-md">Role</th>
                      <th className="py-gutter-sm pl-gutter-md">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-light-outline-variant font-body text-body-sm">
                    {members.map((m) => (
                      <tr key={m.id}>
                        <td className="py-gutter-sm pr-gutter-md font-label text-label-lg">
                          {m.full_name}
                        </td>
                        <td className="py-gutter-sm px-gutter-md font-mono text-mono-sm text-light-on-surface-variant">
                          {m.email}
                        </td>
                        <td className="py-gutter-sm px-gutter-md capitalize">{m.role}</td>
                        <td className="py-gutter-sm pl-gutter-md">
                          <div className="flex items-center justify-between gap-gutter-md">
                            <span>{m.active ? 'Active' : 'Inactive'}</span>
                            {canEdit && m.active && !isLastOwner(m) ? (
                              <span className="flex items-center gap-gutter-md">
                                <button
                                  type="button"
                                  aria-label={`Change role for ${m.full_name}`}
                                  onClick={() => openStaffAction('role', m)}
                                  className="font-label text-label-sm text-light-primary hover:underline"
                                >
                                  Change role
                                </button>
                                {m.user_id !== myUserId ? (
                                  <button
                                    type="button"
                                    aria-label={`Remove ${m.full_name}`}
                                    onClick={() => openStaffAction('remove', m)}
                                    className="font-label text-label-sm text-safety-red hover:underline"
                                  >
                                    Remove
                                  </button>
                                ) : null}
                              </span>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {invites.map((inv) => (
                      <tr key={inv.id} className="bg-light-surface-container-low">
                        <td className="py-gutter-sm pr-gutter-md">{inv.full_name}</td>
                        <td className="py-gutter-sm px-gutter-md font-mono text-mono-sm text-light-on-surface-variant">
                          {inv.email}
                        </td>
                        <td className="py-gutter-sm px-gutter-md capitalize">{inv.role}</td>
                        <td className="py-gutter-sm pl-gutter-md flex items-center justify-between gap-2">
                          <span className="text-safety-amber">Pending invite</span>
                          {canEdit ? (
                            <button
                              type="button"
                              onClick={() => void handleRevokeInvite(inv.id)}
                              className="font-label text-label-sm text-safety-red hover:underline"
                            >
                              Revoke
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {canEdit ? (
                <form
                  onSubmit={handleInviteStaff}
                  className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xl grid grid-cols-1 md:grid-cols-3 gap-gutter-md"
                >
                  <div className="md:col-span-3 flex items-center gap-2 font-title text-title-md text-light-on-surface">
                    <UserPlus className="w-4 h-4 text-light-primary" aria-hidden="true" />
                    Invite Staff Member
                  </div>
                  <label className="flex flex-col gap-1">
                    <span className="font-label text-label-sm text-light-on-surface-variant">
                      Full Name
                    </span>
                    <input
                      required
                      value={inviteName}
                      onChange={(e) => setInviteName(e.target.value)}
                      placeholder="Priya Nair"
                      className="h-9 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-sm"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="font-label text-label-sm text-light-on-surface-variant">
                      Email
                    </span>
                    <input
                      required
                      type="email"
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="staff@clinic.in"
                      className="h-9 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-sm"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="font-label text-label-sm text-light-on-surface-variant">
                      Role
                    </span>
                    <select
                      value={inviteRole}
                      onChange={(e) => setInviteRole(e.target.value as Role)}
                      className="h-9 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-sm"
                    >
                      <option value="receptionist">Receptionist</option>
                      <option value="doctor">Doctor</option>
                      <option value="nurse">Nurse</option>
                      <option value="owner">Owner</option>
                    </select>
                  </label>
                  {inviteRole === 'doctor' ? (
                    <>
                      <label className="flex flex-col gap-1">
                        <span className="font-label text-label-sm text-light-on-surface-variant">
                          NMC Reg Number
                        </span>
                        <input
                          required
                          value={inviteReg}
                          onChange={(e) => setInviteReg(e.target.value)}
                          placeholder="KMC-10293"
                          className="h-9 px-gutter-md rounded border border-light-outline-variant bg-light-surface font-mono text-body-sm"
                        />
                      </label>
                      <label className="md:col-span-2 flex flex-col gap-1">
                        <span className="font-label text-label-sm text-light-on-surface-variant">
                          Medical Council
                        </span>
                        <input
                          required
                          value={inviteCouncil}
                          onChange={(e) => setInviteCouncil(e.target.value)}
                          className="h-9 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-sm"
                        />
                      </label>
                    </>
                  ) : null}
                  <div className="md:col-span-3 flex justify-end">
                    <button
                      type="submit"
                      disabled={inviting}
                      className="min-h-[38px] px-gutter-md rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-clinical-teal-hover disabled:opacity-60"
                    >
                      {inviting ? 'Sending...' : 'Send Invite'}
                    </button>
                  </div>
                </form>
              ) : null}
            </section>
          ) : null}

          {/* 5. Desk Consent Card (EN / हिन्दी) */}
          {!loading && tab === 'consent' ? (
            <section
              id="set-consent"
              className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xl flex flex-col gap-gutter-lg"
            >
              <div className="flex items-center justify-between gap-gutter-md print:hidden">
                <div>
                  <h1 className="font-headline text-headline-md text-light-on-surface">
                    Desk Consent Card
                  </h1>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Print for your reception desk under DPDP 2023 notice requirements.
                  </p>
                </div>
                <div className="flex items-center gap-gutter-sm">
                  <button
                    type="button"
                    onClick={() => handleSwitchConsentLanguage('en')}
                    className={cn(
                      'min-h-[36px] px-gutter-md rounded border font-label text-label-sm',
                      consentLang === 'en'
                        ? 'bg-light-primary-container text-light-on-primary-container border-light-primary'
                        : 'border-light-outline-variant text-light-on-surface',
                    )}
                  >
                    English
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchConsentLanguage('hi')}
                    className={cn(
                      'min-h-[36px] px-gutter-md rounded border font-label text-label-sm',
                      consentLang === 'hi'
                        ? 'bg-light-primary-container text-light-on-primary-container border-light-primary'
                        : 'border-light-outline-variant text-light-on-surface',
                    )}
                  >
                    हिन्दी
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (typeof window !== 'undefined') window.print();
                    }}
                    className="min-h-[36px] px-gutter-md rounded border border-light-outline-variant font-label text-label-sm inline-flex items-center gap-1.5"
                  >
                    <Printer className="w-4 h-4" aria-hidden="true" />
                    Print Card
                  </button>
                </div>
              </div>

              {consentLang === 'en' ? (
                <div className="border border-light-outline-variant rounded-lg p-gutter-xl flex flex-col gap-gutter-md">
                  <h2 className="font-headline text-headline-md text-light-on-surface">
                    Patient Privacy &amp; Consultation Notice · {clinicName}
                  </h2>
                  <p className="font-body text-body-md text-light-on-surface">
                    Your doctor may use a clinical documentation assistant during consultation so
                    they can focus on you instead of typing.
                  </p>
                  <ul className="list-disc pl-5 font-body text-body-sm text-light-on-surface-variant flex flex-col gap-1">
                    <li>Audio is processed transiently and deleted within 5 minutes.</li>
                    <li>All medical records are hosted exclusively in Mumbai, India.</li>
                    <li>Only your doctor approves and signs every prescription.</li>
                    <li>You may request export or erasure of your records at reception anytime.</li>
                  </ul>
                </div>
              ) : (
                <div
                  lang="hi"
                  className="font-devanagari border border-light-outline-variant rounded-lg p-gutter-xl flex flex-col gap-gutter-md"
                >
                  <h2 className="text-headline-md font-bold text-light-on-surface">
                    रोगी गोपनीयता एवं परामर्श सूचना · {clinicName}
                  </h2>
                  <p className="text-devanagari-md text-light-on-surface">
                    आपके डॉक्टर परामर्श के समय टाइप करने के बजाय आप पर ध्यान देने के लिए क्लिनिकल सहायक का
                    उपयोग कर सकते हैं।
                  </p>
                  <ul className="list-disc pl-5 text-devanagari-sm text-light-on-surface-variant flex flex-col gap-1">
                    <li>ऑडियो अस्थायी रूप से प्रोसेस होता है और 5 मिनट में हटा दिया जाता है।</li>
                    <li>सभी स्वास्थ्य रिकॉर्ड केवल मुंबई, भारत में सुरक्षित रहते हैं।</li>
                    <li>हर पर्चे को केवल आपके डॉक्टर ही जांचकर स्वीकृत करते हैं।</li>
                    <li>आप कभी भी रिसेप्शन से अपने रिकॉर्ड की प्रति या हटाने का अनुरोध कर सकते हैं।</li>
                  </ul>
                </div>
              )}
            </section>
          ) : null}

          {/* 6. Enabled Dock Settings */}
          {!loading && tab === 'docks' ? (
            <section
              id="set-docks"
              className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xl flex flex-col gap-gutter-md"
            >
              <h1 className="font-headline text-headline-md text-light-on-surface">
                Enabled Dock Settings
              </h1>
              {enabledDocks.length === 0 ? (
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Core station modules active. Optional docks enabled for your clinic appear here.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
                  {enabledDocks.map((dockId) => (
                    <div
                      key={dockId}
                      className="border border-light-outline-variant rounded-lg p-gutter-md flex items-center justify-between"
                    >
                      <span className="font-label text-label-lg text-light-on-surface capitalize">
                        {dockId.replaceAll('-', ' ')}
                      </span>
                      <span className="inline-flex items-center gap-1 font-label text-label-sm text-safety-green">
                        <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                        Active
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          ) : null}

          {/* 7. Audit Log */}
          {!loading && tab === 'audit' ? (
            <section id="set-audit" className="flex flex-col gap-gutter-md">
              <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                <h1 className="font-headline text-headline-md text-light-on-surface">Audit Log</h1>
                <div className="flex items-center gap-gutter-sm">
                  <select
                    aria-label="Filter by entity type"
                    value={auditEntityFilter}
                    onChange={(e) => setAuditEntityFilter(e.target.value)}
                    className="h-9 px-gutter-sm rounded border border-light-outline-variant bg-light-surface text-body-sm"
                  >
                    <option value="">All entities</option>
                    <option value="clinic">Clinic</option>
                    <option value="patient">Patient</option>
                    <option value="encounter">Encounter</option>
                    <option value="membership">Membership</option>
                    <option value="invite">Invite</option>
                  </select>
                  <input
                    type="search"
                    value={auditActionFilter}
                    onChange={(e) => setAuditActionFilter(e.target.value)}
                    placeholder="Filter exact action..."
                    aria-label="Filter by action"
                    className="h-9 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-sm"
                  />
                </div>
              </div>

              {loadingAudit ? (
                <TableSkeleton
                  columns={[
                    { label: 'Timestamp', widthClass: 'w-1/4' },
                    { label: 'Actor', widthClass: 'w-1/4' },
                    { label: 'Action', widthClass: 'w-1/4' },
                    { label: 'Details', widthClass: 'flex-1' },
                  ]}
                  rows={4}
                />
              ) : (
                <div className="bg-light-surface border border-light-outline-variant rounded-lg overflow-hidden">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-light-outline-variant bg-light-surface-container-low font-label text-label-sm text-light-on-surface-variant">
                        <th className="py-gutter-sm px-gutter-lg">Timestamp (IST)</th>
                        <th className="py-gutter-sm px-gutter-md">Actor</th>
                        <th className="py-gutter-sm px-gutter-md">Action</th>
                        <th className="py-gutter-sm px-gutter-lg">Details (IDs &amp; Codes)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-light-outline-variant font-body text-body-sm tabular-nums">
                      {auditLogs.length === 0 ? (
                        <tr>
                          <td
                            colSpan={4}
                            className="py-gutter-xl px-gutter-lg text-center text-light-on-surface-variant"
                          >
                            No audit entries match the filter.
                          </td>
                        </tr>
                      ) : (
                        auditLogs.map((entry) => (
                          <tr key={entry.id}>
                            <td className="py-gutter-md px-gutter-lg font-mono text-mono-sm text-light-on-surface-variant">
                              {formatIstTimestamp(entry.occurred_at)}
                            </td>
                            <td className="py-gutter-md px-gutter-md">
                              {entry.actor_label}
                              {entry.actor_role ? ` (${entry.actor_role})` : ''}
                            </td>
                            <td className="py-gutter-md px-gutter-md font-mono text-mono-sm">
                              {entry.action}
                            </td>
                            <td className="py-gutter-md px-gutter-lg font-mono text-mono-sm text-light-on-surface-variant">
                              {formatAuditDetails(entry)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          ) : null}

          {/* 8. Offline Sync & Privacy */}
          {!loading && tab === 'privacy' ? (
            <section
              id="set-privacy"
              className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xl flex flex-col gap-gutter-md"
            >
              <h1 className="font-headline text-headline-md text-light-on-surface inline-flex items-center gap-2">
                <Shield className="w-5 h-5 text-light-primary" aria-hidden="true" />
                Offline Sync &amp; Privacy
              </h1>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
                <div className="border border-light-outline-variant rounded-lg p-gutter-md flex flex-col gap-1">
                  <span className="font-label text-label-lg text-light-on-surface inline-flex items-center gap-1.5">
                    <Lock className="w-4 h-4 text-light-primary" aria-hidden="true" />
                    India Data Residency
                  </span>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Mumbai ({dataRegion}) hosting · Postgres RLS isolation enabled across all
                    patient records.
                  </p>
                </div>
                <div className="border border-light-outline-variant rounded-lg p-gutter-md flex flex-col gap-1">
                  <span className="font-label text-label-lg text-light-on-surface inline-flex items-center gap-1.5">
                    <FileText className="w-4 h-4 text-light-primary" aria-hidden="true" />
                    5-Minute Audio Wipe &amp; DPDP
                  </span>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Consultation audio is never retained long-term and wipes within 5 minutes.
                    Patient JSON export and erasure are available in the Patients chart.
                  </p>
                </div>
              </div>
            </section>
          ) : null}
        </main>
      </div>

      <div className="print:hidden">
        {staffAction ? (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="staff-action-title"
            onKeyDown={(e) => {
              if (e.key === 'Escape') closeStaffAction();
            }}
            className="fixed inset-0 z-40 flex items-center justify-center bg-light-on-surface/20 p-gutter-lg print:hidden"
          >
            <form
              onSubmit={(e) => void handleConfirmStaffAction(e)}
              className="w-full max-w-md rounded-lg bg-light-surface border border-light-outline-variant p-gutter-xl flex flex-col gap-gutter-md"
            >
              <h2
                id="staff-action-title"
                className="font-headline text-headline-md text-light-on-surface"
              >
                {staffAction.kind === 'remove'
                  ? `Remove ${staffAction.member.full_name}?`
                  : `Change role for ${staffAction.member.full_name}`}
              </h2>

              {staffAction.kind === 'remove' ? (
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  They lose access to this clinic straight away. Their past work stays in your
                  records, and you can invite them again later.
                </p>
              ) : (
                <>
                  <label className="flex flex-col gap-1">
                    <span className="font-label text-label-sm text-light-on-surface-variant">
                      New role
                    </span>
                    <select
                      autoFocus
                      value={newRole}
                      onChange={(e) => setNewRole(e.target.value as Role)}
                      className="h-10 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-sm"
                    >
                      <option value="receptionist">Receptionist</option>
                      <option value="doctor">Doctor</option>
                      <option value="nurse">Nurse</option>
                      <option value="owner">Owner</option>
                    </select>
                  </label>
                  {newRole === 'doctor' && staffAction.member.role !== 'doctor' ? (
                    <>
                      {(
                        [
                          ['Registration number', newReg, setNewReg],
                          ['Medical council', newCouncil, setNewCouncil],
                          [
                            'Qualifications (separate with commas)',
                            newQualifications,
                            setNewQualifications,
                          ],
                        ] as const
                      ).map(([label, value, setValue]) => (
                        <label key={label} className="flex flex-col gap-1">
                          <span className="font-label text-label-sm text-light-on-surface-variant">
                            {label}
                          </span>
                          <input
                            required
                            pattern=".*[^\s,].*"
                            value={value}
                            onChange={(e) => setValue(e.target.value)}
                            className="h-10 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-sm"
                          />
                        </label>
                      ))}
                    </>
                  ) : null}
                  {staffAction.member.role === 'doctor' && newRole !== 'doctor' ? (
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      This clears their doctor registration details. You will need to enter them
                      again to make them a doctor later.
                    </p>
                  ) : null}
                  {staffAction.member.user_id === myUserId && newRole !== 'owner' ? (
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      You will no longer be able to manage staff or clinic settings.
                    </p>
                  ) : null}
                </>
              )}

              {staffError ? (
                <p
                  role="alert"
                  className="rounded border border-safety-red/30 bg-safety-red-bg text-on-safety-red-bg px-gutter-md py-gutter-sm font-body text-body-sm"
                >
                  {staffError}
                </p>
              ) : null}

              <div className="flex justify-end gap-gutter-sm">
                <button
                  type="button"
                  autoFocus={staffAction.kind === 'remove'}
                  disabled={staffSaving}
                  onClick={closeStaffAction}
                  className="min-h-[44px] px-gutter-md rounded border border-light-outline-variant font-label text-label-sm text-light-on-surface disabled:opacity-60"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    staffSaving ||
                    (staffAction.kind === 'role' && newRole === staffAction.member.role)
                  }
                  className={cn(
                    'min-h-[44px] px-gutter-md rounded font-label text-label-sm disabled:opacity-60',
                    staffAction.kind === 'remove'
                      ? 'border border-safety-red text-safety-red'
                      : 'bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover',
                  )}
                >
                  {staffSaving
                    ? 'Saving...'
                    : staffAction.kind === 'remove'
                      ? 'Remove from clinic'
                      : 'Change role'}
                </button>
              </div>
            </form>
          </div>
        ) : null}

        <ClinicalToast
          visible={toastMsg !== null}
          message={toastMsg ?? ''}
          onDismiss={() => setToastMsg(null)}
        />
      </div>
    </ClinicChrome>
  );
}
