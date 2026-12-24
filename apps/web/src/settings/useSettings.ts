import type { Role } from '@clinic-os/schemas';
import { useCallback, useEffect, useState } from 'react';
import { fetchMe } from '../lib/auth-client';
import {
  fetchSettings,
  saveSettings,
  uploadSignatureFile,
  type ClinicInviteDto,
  type ClinicMemberDto,
  type SettingsResponseDto,
} from '../lib/clinic-api';

export interface SettingsForm {
  clinicName: string;
  city: string;
  stateName: string;
  practiceType: 'solo' | 'polyclinic' | 'specialty';
  phone: string;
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
  signatureUrl: string | null;
}

function formFrom(res: SettingsResponseDto | undefined, previous?: SettingsForm): SettingsForm {
  const s = res?.settings;
  const doc = s?.owner_doctor_profile;
  return {
    clinicName: res?.clinic?.name ?? previous?.clinicName ?? '',
    city: res?.clinic?.city ?? '',
    stateName: res?.clinic?.state ?? '',
    practiceType: s?.practice_type ?? 'solo',
    phone: s?.phone ?? '',
    paperMode: s?.letterhead.mode ?? 'preprinted',
    paperSize: s?.letterhead.paper_size ?? 'A4',
    topMarginMm: s?.letterhead.top_margin_mm ?? 42,
    bottomMarginMm: s?.letterhead.bottom_margin_mm ?? 24,
    leftMarginMm: s?.letterhead.left_margin_mm ?? 16,
    doctorName: previous?.doctorName ?? '',
    regNumber: doc?.registration_number ?? previous?.regNumber ?? '',
    council: doc?.council ?? previous?.council ?? 'State Medical Council',
    qualificationsText: doc?.qualifications.join(', ') ?? previous?.qualificationsText ?? 'MBBS',
    specialty: doc ? (doc.specialty ?? '') : (previous?.specialty ?? ''),
    signatureUrl: doc ? doc.signature_url : (previous?.signatureUrl ?? null),
  };
}

export interface UseSettingsOptions {
  initial: SettingsResponseDto | undefined;
  notify: (message: string) => void;
}

/** Clinic settings as one form: letterhead, clinic and doctor are saved together. */
export function useSettings({ initial, notify }: UseSettingsOptions) {
  const [form, setForm] = useState<SettingsForm>(() => formFrom(initial));
  const [role, setRole] = useState<Role>(initial?.role ?? 'owner');
  const [dataRegion, setDataRegion] = useState(initial?.clinic?.data_region ?? 'ap-mumbai-1');
  const [members, setMembers] = useState<ClinicMemberDto[]>(initial?.members ?? []);
  const [invites, setInvites] = useState<ClinicInviteDto[]>(initial?.invites ?? []);
  const [me, setMe] = useState<{ id: string; name: string | null } | null>(null);
  const [loading, setLoading] = useState(!initial);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  const set = <K extends keyof SettingsForm>(key: K, value: SettingsForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  /** Fetches and applies everything. Throws if the settings cannot be read. */
  const reload = useCallback(async (isCancelled: () => boolean = () => false) => {
    const [res, user] = await Promise.all([fetchSettings(), fetchMe().catch(() => null)]);
    if (isCancelled()) return;
    setRole(res.role);
    if (res.clinic) setDataRegion(res.clinic.data_region);
    if (user) setMe({ id: user.user.id, name: user.user.full_name });
    setForm((prev) => ({
      ...formFrom(res, prev),
      ...(user?.user.full_name ? { doctorName: user.user.full_name } : {}),
    }));
    setMembers(res.members);
    setInvites(res.invites);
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

  const save = async () => {
    if (role !== 'owner') {
      setError('Only the clinic owner can save clinic settings.');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const quals = form.qualificationsText
        .split(',')
        .map((q) => q.trim())
        .filter(Boolean);
      await saveSettings({
        clinic: {
          name: form.clinicName.trim() || 'Clinic',
          city: form.city.trim() || null,
          state: form.stateName.trim() || null,
        },
        practice_type: form.practiceType,
        phone: form.phone.trim() || null,
        letterhead: {
          mode: form.paperMode,
          paper_size: form.paperSize,
          top_margin_mm: form.topMarginMm,
          bottom_margin_mm: form.bottomMarginMm,
          left_margin_mm: form.leftMarginMm,
        },
        ...(form.regNumber.trim()
          ? {
              owner_doctor_profile: {
                registration_number: form.regNumber.trim(),
                council: form.council.trim() || 'State Medical Council',
                qualifications: quals.length > 0 ? quals : ['MBBS'],
                specialty: form.specialty.trim() || null,
                signature_url: form.signatureUrl,
              },
            }
          : {}),
        ...(form.doctorName.trim() ? { doctor_full_name: form.doctorName.trim() } : {}),
      });
      notify('Settings saved');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save settings');
    } finally {
      setSaving(false);
    }
  };

  const uploadSignature = async (file: File) => {
    setError(null);
    setUploading(true);
    try {
      const uploaded = await uploadSignatureFile(file);
      set('signatureUrl', uploaded.signature_url);
      notify('Signature uploaded');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Signature upload failed');
    } finally {
      setUploading(false);
    }
  };

  return {
    form,
    set,
    role,
    canEdit: role === 'owner',
    dataRegion,
    members,
    invites,
    setInvites,
    me,
    loading,
    loadError,
    retry: () => void load(),
    reload,
    error,
    setError,
    saving,
    save: () => void save(),
    uploading,
    uploadSignature,
  };
}

export type Settings = ReturnType<typeof useSettings>;
