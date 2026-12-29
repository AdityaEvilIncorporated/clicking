import {
  Field,
  FilledButton,
  MessageLine,
  SelectField,
  SkeletonRows,
  WordAction,
} from '@clinic-os/ui';
import type { Role } from '@clinic-os/schemas';
import { useEffect, useState, type FormEvent } from 'react';
import {
  completeOnboarding,
  fetchWorkspacesSummary,
  selectWorkspace,
  syncDoctorProfileAcrossClinics,
  type WorkspaceSummaryItemDto,
  type WorkspacesSummaryDto,
} from '../lib/auth-client';
import { landingPath } from '../lib/post-sign-in-path';

export interface MyClinicsPageProps {
  onNavigate: (path: string) => void;
  onClinicSwitched?: (clinicId: string, role: Role) => void;
}

const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  doctor: 'Doctor',
  receptionist: 'Reception',
  nurse: 'Nurse',
  lab: 'Lab',
};

export function MyClinicsPage({ onNavigate, onClinicSwitched }: MyClinicsPageProps) {
  const [summary, setSummary] = useState<WorkspacesSummaryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [clinicName, setClinicName] = useState('');
  const [city, setCity] = useState('');
  const [stateName, setStateName] = useState('');
  const [practiceType, setPracticeType] = useState<'solo' | 'polyclinic' | 'specialty'>('solo');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchWorkspacesSummary();
      setSummary(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your clinics.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleOpenClinic = async (clinic: WorkspaceSummaryItemDto) => {
    setSwitchingId(clinic.clinic_id);
    setError(null);
    try {
      await selectWorkspace(clinic.clinic_id);
      if (onClinicSwitched) onClinicSwitched(clinic.clinic_id, clinic.role);
      onNavigate(landingPath(clinic.role));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not switch clinic.');
    } finally {
      setSwitchingId(null);
    }
  };

  const handleSyncCredentials = async (sourceClinicId?: string) => {
    setSyncing(true);
    setSyncMessage(null);
    setError(null);
    try {
      const res = await syncDoctorProfileAcrossClinics(sourceClinicId);
      setSyncMessage(
        res.updated_count === 0
          ? 'No other active doctor clinics needed updating.'
          : `Credentials copied to ${res.updated_count} other ${res.updated_count === 1 ? 'clinic' : 'clinics'}. Each clinic kept its own cabin.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sync credentials.');
    } finally {
      setSyncing(false);
    }
  };

  const handleCreateClinic = async (e: FormEvent) => {
    e.preventDefault();
    if (!clinicName.trim()) {
      setCreateError('Enter a clinic name.');
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const res = await completeOnboarding({
        clinic_name: clinicName.trim(),
        city: city.trim() || null,
        state: stateName.trim() || null,
        data_region: 'ap-mumbai-1',
        practice_type: practiceType,
        phone: null,
        doctor: null,
        letterhead: {
          mode: 'blank',
          paper_size: 'A4',
          top_margin_mm: 20,
          bottom_margin_mm: 20,
        },
      });
      setAddOpen(false);
      setClinicName('');
      setCity('');
      setStateName('');
      if (onClinicSwitched) onClinicSwitched(res.clinic.id, 'owner');
      onNavigate('/reception');
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Could not create clinic.');
    } finally {
      setCreating(false);
    }
  };

  const doctorClinics = summary?.clinics.filter((c) => c.role === 'doctor') ?? [];
  const activeDoctorClinic = doctorClinics.find((c) => c.clinic_id === summary?.activeClinicId);
  const canSyncCredentials = doctorClinics.length >= 2;
  const canAddClinic =
    summary !== null && summary.owned_count > 0 && summary.owned_count < summary.max_owned_clinics;

  return (
    <main className="flex min-w-0 flex-1 flex-col gap-6 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-soma-row pb-3">
        <div>
          <h1 className="text-soma-h1 font-semibold text-soma-ink">My clinics</h1>
          <p className="text-soma-sm text-soma-muted">
            Switch between clinics and check today&apos;s queue counts without opening each one.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          {canSyncCredentials && (
            <WordAction
              disabled={syncing}
              onClick={() =>
                void handleSyncCredentials(
                  activeDoctorClinic?.clinic_id ?? doctorClinics[0]?.clinic_id,
                )
              }
            >
              {syncing ? 'Syncing…' : 'Sync my credentials to other clinics'}
            </WordAction>
          )}
          {canAddClinic && (
            <FilledButton onClick={() => setAddOpen((prev) => !prev)}>
              {addOpen ? 'Cancel' : 'Add another clinic'}
            </FilledButton>
          )}
        </div>
      </div>

      {error && <MessageLine tone="danger" lead={error} />}
      {syncMessage && <MessageLine tone="info" lead={syncMessage} />}

      {addOpen && canAddClinic && (
        <form
          onSubmit={(e) => void handleCreateClinic(e)}
          className="flex flex-col gap-4 bg-soma-band p-4"
        >
          <h2 className="text-soma-h2 font-semibold text-soma-ink">Add another clinic</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field
              label="Clinic name"
              required
              maxLength={120}
              value={clinicName}
              onChange={(e) => setClinicName(e.target.value)}
              placeholder="e.g. City Care West"
            />
            <Field
              label="City"
              maxLength={80}
              value={city}
              onChange={(e) => setCity(e.target.value)}
              placeholder="e.g. Pune"
            />
            <Field
              label="State"
              maxLength={80}
              value={stateName}
              onChange={(e) => setStateName(e.target.value)}
              placeholder="e.g. Maharashtra"
            />
            <SelectField
              label="Practice type"
              value={practiceType}
              onChange={(e) =>
                setPracticeType(e.target.value as 'solo' | 'polyclinic' | 'specialty')
              }
            >
              <option value="solo">Solo clinic</option>
              <option value="polyclinic">Polyclinic</option>
              <option value="specialty">Specialty clinic</option>
            </SelectField>
          </div>
          {createError && <MessageLine tone="danger" lead={createError} />}
          <div className="flex flex-wrap items-center gap-4">
            <FilledButton type="submit" busy={creating} busyLabel="Creating…">
              Create clinic
            </FilledButton>
            <span className="text-soma-sm text-soma-muted tabular-nums">
              Owned clinics: {summary.owned_count} of {summary.max_owned_clinics}
            </span>
          </div>
        </form>
      )}

      {loading ? (
        <SkeletonRows rows={3} label="Loading your clinics" />
      ) : !summary || summary.clinics.length === 0 ? (
        <p className="text-soma-muted">No active clinics are linked to this account.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-soma-line text-soma-sm text-soma-muted">
                <th className="py-2 pr-4 font-normal">Clinic</th>
                <th className="py-2 pr-4 font-normal">Role</th>
                <th className="py-2 pr-4 font-normal">Waiting</th>
                <th className="py-2 pr-4 font-normal">In consult</th>
                <th className="py-2 pr-4 font-normal">Done today</th>
                <th className="py-2 pr-4 font-normal">Booked today</th>
                <th className="py-2 font-normal text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-soma-row">
              {summary.clinics.map((clinic) => {
                const isActive = clinic.clinic_id === summary.activeClinicId;
                return (
                  <tr key={clinic.clinic_id} className={isActive ? 'bg-soma-wash' : undefined}>
                    <td className="py-3 pr-4">
                      <div className="font-semibold text-soma-ink">
                        {clinic.clinic_name}
                        {isActive ? ' (current)' : ''}
                      </div>
                      <div className="text-soma-sm text-soma-muted">
                        {[clinic.city, clinic.state].filter(Boolean).join(', ') ||
                          clinic.clinic_slug}
                        {clinic.doctor_profile_summary?.cabin
                          ? ` · ${clinic.doctor_profile_summary.cabin}`
                          : ''}
                      </div>
                    </td>
                    <td className="py-3 pr-4 text-soma-sm">{ROLE_LABELS[clinic.role]}</td>
                    <td className="py-3 pr-4 tabular-nums">{clinic.waiting_count ?? '—'}</td>
                    <td className="py-3 pr-4 tabular-nums">{clinic.in_consult_count ?? '—'}</td>
                    <td className="py-3 pr-4 tabular-nums">{clinic.completed_today ?? '—'}</td>
                    <td className="py-3 pr-4 tabular-nums">{clinic.appointments_today ?? '—'}</td>
                    <td className="py-3 text-right">
                      <WordAction
                        disabled={switchingId !== null}
                        onClick={() => void handleOpenClinic(clinic)}
                      >
                        {switchingId === clinic.clinic_id ? 'Opening…' : 'Open clinic'}
                      </WordAction>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
