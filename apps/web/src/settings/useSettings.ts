import type { Role } from '@clinic-os/schemas';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchMe } from '../lib/auth-client';
import {
  fetchSettings,
  saveLetterhead as saveLetterheadApi,
  saveSettings,
  uploadSignatureFile,
  type ClinicInviteDto,
  type ClinicMemberDto,
  type SettingsResponseDto,
} from '../lib/clinic-api';
import type { LetterheadAccent, LetterheadStyle } from '../lib/rx-pdf/letterhead-theme';
import { profileFrom } from './doctorDetails';
import { removeLogoFile, uploadLogoFile } from './logo';

export interface SettingsForm {
  clinicName: string;
  city: string;
  stateName: string;
  address: string;
  openingHours: string;
  letterheadStyle: LetterheadStyle;
  accentColor: LetterheadAccent;
  showEmblem: boolean;
  headerBadge: string;
  doctorCredentials: string;
  letterheadEmail: string;
  footerNote: string;
  showDrugCount: boolean;
  validDays: string;
  logoUrl: string | null;
  practiceType: 'solo' | 'polyclinic' | 'specialty';
  phone: string;
  patientIdPrefix: string;
  paperMode: 'blank' | 'preprinted';
  paperSize: 'A4' | 'A5';
  topMarginMm: number;
  bottomMarginMm: number;
  leftMarginMm: number;
  doctorName: string;
  regNumber: string;
  council: string;
  qualificationsText: string;
  specialty: string;
  cabin: string;
  signatureUrl: string | null;
}

function formFrom(res: SettingsResponseDto | undefined, previous?: SettingsForm): SettingsForm {
  const s = res?.settings;
  const lh = s?.letterhead;
  const doc = s?.owner_doctor_profile;
  return {
    clinicName: res?.clinic?.name ?? previous?.clinicName ?? '',
    city: res?.clinic?.city ?? '',
    stateName: res?.clinic?.state ?? '',
    address: res?.clinic?.address ?? '',
    openingHours: lh?.opening_hours ?? '',
    letterheadStyle: lh?.style ?? 'classic',
    accentColor: lh?.accent_color ?? 'navy',
    showEmblem: lh?.show_emblem ?? true,
    headerBadge: lh?.header_badge ?? '',
    doctorCredentials: lh?.doctor_credentials ?? '',
    letterheadEmail: lh?.email ?? '',
    footerNote: lh?.footer_note ?? '',
    showDrugCount: lh?.show_drug_count ?? lh?.style === 'hospital',
    validDays: lh?.valid_days ? String(lh.valid_days) : '',
    logoUrl: lh?.logo_url ?? null,
    practiceType: s?.practice_type ?? 'solo',
    phone: s?.phone ?? '',
    patientIdPrefix: s?.patient_id_prefix ?? previous?.patientIdPrefix ?? 'P',
    paperMode: lh?.mode ?? 'preprinted',
    paperSize: lh?.paper_size ?? 'A4',
    topMarginMm: lh?.top_margin_mm ?? 42,
    bottomMarginMm: lh?.bottom_margin_mm ?? 24,
    leftMarginMm: lh?.left_margin_mm ?? 16,
    doctorName: previous?.doctorName ?? '',
    regNumber: doc?.registration_number ?? previous?.regNumber ?? '',
    council: doc?.council ?? previous?.council ?? '',
    qualificationsText: doc?.qualifications.join(', ') ?? previous?.qualificationsText ?? '',
    specialty: doc ? (doc.specialty ?? '') : (previous?.specialty ?? ''),
    cabin: doc ? (doc.cabin ?? '') : (previous?.cabin ?? ''),
    signatureUrl: doc ? doc.signature_url : (previous?.signatureUrl ?? null),
  };
}

function letterheadPayload(form: SettingsForm) {
  const parsedValid = Number.parseInt(form.validDays.trim(), 10);
  const validDays =
    form.validDays.trim() && Number.isFinite(parsedValid) && parsedValid >= 1 && parsedValid <= 365
      ? parsedValid
      : null;
  return {
    mode: form.paperMode,
    paper_size: form.paperSize,
    top_margin_mm: form.topMarginMm,
    bottom_margin_mm: form.bottomMarginMm,
    left_margin_mm: form.leftMarginMm,
    opening_hours: form.openingHours.trim(),
    style: form.letterheadStyle,
    accent_color: form.accentColor,
    show_emblem: form.showEmblem,
    header_badge: form.headerBadge.trim(),
    doctor_credentials: form.doctorCredentials.trim(),
    email: form.letterheadEmail.trim(),
    footer_note: form.footerNote.trim(),
    show_drug_count: form.showDrugCount,
    valid_days: validDays,
  };
}

export interface UseSettingsOptions {
  initial: SettingsResponseDto | undefined;
  notify: (message: string) => void;
}

/** Clinic settings as one form: letterhead (owner or doctor), clinic and doctor details. */
export function useSettings({ initial, notify }: UseSettingsOptions) {
  const [form, setForm] = useState<SettingsForm>(() => formFrom(initial));
  const [role, setRole] = useState<Role>(initial?.role ?? 'owner');
  /** The signed-in owner has saved their own registration details. */
  const [hasDetails, setHasDetails] = useState(Boolean(initial?.settings?.owner_doctor_profile));
  const [dataRegion, setDataRegion] = useState(initial?.clinic?.data_region ?? 'ap-mumbai-1');
  const [members, setMembers] = useState<ClinicMemberDto[]>(initial?.members ?? []);
  const [invites, setInvites] = useState<ClinicInviteDto[]>(initial?.invites ?? []);
  const [doctorsFrontDesk, setDoctorsFrontDesk] = useState(initial?.doctors_front_desk === true);
  const [doctorIds, setDoctorIds] = useState<string[]>(initial?.doctor_ids ?? []);
  const [doctorFees, setDoctorFees] = useState(initial?.doctor_fees ?? {});
  const [me, setMe] = useState<{ id: string; name: string | null } | null>(null);
  const [loading, setLoading] = useState(!initial);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  /** A signature was chosen, but it is not in anyone's saved details yet. */
  const [signatureWaits, setSignatureWaits] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);

  const set = <K extends keyof SettingsForm>(key: K, value: SettingsForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  /** The form is filled once: a later read must not throw away what is typed but not saved. */
  const filled = useRef(Boolean(initial));

  /** Fetches and applies everything. Throws if the settings cannot be read. */
  const reload = useCallback(async (isCancelled: () => boolean = () => false) => {
    const [res, user] = await Promise.all([fetchSettings(), fetchMe().catch(() => null)]);
    if (isCancelled()) return;
    setRole(res.role);
    setHasDetails(Boolean(res.settings?.owner_doctor_profile));
    if (res.clinic) setDataRegion(res.clinic.data_region);
    if (user) setMe({ id: user.user.id, name: user.user.full_name });
    if (!filled.current) {
      filled.current = true;
      setForm((prev) => ({
        ...formFrom(res, prev),
        ...(user?.user.full_name ? { doctorName: user.user.full_name } : {}),
      }));
    }
    setMembers(res.members);
    setInvites(res.invites);
    setDoctorsFrontDesk(res.doctors_front_desk === true);
    setDoctorIds(res.doctor_ids ?? []);
    setDoctorFees(res.doctor_fees ?? {});
    setLoadError(null);
  }, []);

  const load = useCallback(
    async (isCancelled: () => boolean = () => false) => {
      setLoading(true);
      setLoadError(null);
      try {
        await reload(isCancelled);
      } catch (err) {
        if (!isCancelled()) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load settings');
        }
      } finally {
        if (!isCancelled()) setLoading(false);
      }
    },
    [reload],
  );

  useEffect(() => {
    if (initial) return;
    let cancelled = false;
    void load(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [initial, load]);

  const saveLetterheadOnly = async () => {
    if (role !== 'owner' && role !== 'doctor') {
      setError('Only an owner or doctor can edit the letterhead.');
      return;
    }
    const rawDays = form.validDays.trim();
    if (rawDays) {
      const n = Number(rawDays);
      if (!Number.isInteger(n) || n < 1 || n > 365) {
        setError('Prescription validity days must be between 1 and 365.');
        return;
      }
    }
    setError(null);
    setSaving(true);
    try {
      await saveLetterheadApi(letterheadPayload(form));
      notify('Letterhead saved');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save letterhead');
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    if (role !== 'owner') {
      setError('Only the clinic owner can save clinic settings.');
      return;
    }
    const rawDays = form.validDays.trim();
    if (rawDays) {
      const n = Number(rawDays);
      if (!Number.isInteger(n) || n < 1 || n > 365) {
        setError('Prescription validity days must be between 1 and 365.');
        return;
      }
    }
    const details = profileFrom(
      { reg: form.regNumber, council: form.council, qualifications: form.qualificationsText },
      form.specialty.trim() || null,
      form.cabin.trim() || null,
    );
    const filledCount = [
      details.registration_number,
      details.council,
      details.qualifications.length,
    ].filter(Boolean).length;
    if (filledCount < 3 && (filledCount > 0 || hasDetails)) {
      setError(
        'Enter your registration number, medical council and qualifications under Doctor and signature.',
      );
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const saved = await saveSettings({
        clinic: {
          name: form.clinicName.trim() || 'Clinic',
          city: form.city.trim() || null,
          state: form.stateName.trim() || null,
          address: form.address.trim() || null,
        },
        practice_type: form.practiceType,
        phone: form.phone.trim() || null,
        ...(form.patientIdPrefix.trim()
          ? { patient_id_prefix: form.patientIdPrefix.trim().toUpperCase() }
          : {}),
        letterhead: letterheadPayload(form),
        ...(filledCount === 3
          ? { owner_doctor_profile: { ...details, signature_url: form.signatureUrl } }
          : {}),
        ...(form.doctorName.trim() ? { doctor_full_name: form.doctorName.trim() } : {}),
      });
      setHasDetails(Boolean(saved?.owner_doctor_profile));
      if (filledCount === 3) setSignatureWaits(false);
      notify('Settings saved');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save settings');
    } finally {
      setSaving(false);
    }
  };

  /** After the signed-in person changed their own name. */
  const renamedMe = (name: string) => {
    setMe((m) => (m ? { ...m, name } : m));
    set('doctorName', name);
    setMembers((all) => all.map((m) => (m.user_id === me?.id ? { ...m, full_name: name } : m)));
  };

  const uploadSignature = async (file: File) => {
    setError(null);
    setUploading(true);
    try {
      const uploaded = await uploadSignatureFile(file);
      set('signatureUrl', uploaded.signature_url);
      setSignatureWaits(!uploaded.linked);
      if (uploaded.linked) notify('Signature uploaded');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Signature upload failed');
    } finally {
      setUploading(false);
    }
  };

  /** The logo is saved as soon as it is chosen, like the signature. */
  const changeLogo = async (file: File | null) => {
    setError(null);
    setUploadingLogo(true);
    try {
      if (file) set('logoUrl', await uploadLogoFile(file));
      else {
        await removeLogoFile();
        set('logoUrl', null);
      }
      notify(file ? 'Logo uploaded' : 'Logo removed');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The logo was not changed');
    } finally {
      setUploadingLogo(false);
    }
  };

  return {
    uploadingLogo,
    changeLogo,
    form,
    set,
    role,
    canEdit: role === 'owner',
    canEditLetterhead: role === 'owner' || role === 'doctor',
    hasDetails,
    dataRegion,
    members,
    invites,
    setInvites,
    doctorsFrontDesk,
    setDoctorsFrontDesk,
    doctorIds,
    doctorFees,
    setDoctorFees,
    me,
    renamedMe,
    loading,
    loadError,
    retry: () => void load(),
    reload,
    error,
    setError,
    saving,
    save: () => void save(),
    saveLetterhead: () => void saveLetterheadOnly(),
    uploading,
    uploadSignature,
    signatureWaits,
  };
}

export type Settings = ReturnType<typeof useSettings>;
