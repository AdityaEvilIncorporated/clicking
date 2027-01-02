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
  ClinicUnfinished,
  completeOnboarding,
  fetchWorkspacesSummary,
  switchClinic,
  syncDoctorProfileAcrossClinics,
  type WorkspaceSummaryItemDto,
  type WorkspacesSummaryDto,
} from '../lib/auth-client';
import { landingPath } from '../lib/post-sign-in-path';

export interface MyClinicsPageProps {
  /** Goes up each time "Add a clinic" is chosen in the menu. 0: the page was opened to look. */
  addAsked?: number;
  /** A clinic was added, and this one stays open. */
  onAdded?: () => void;
  onNavigate: (path: string) => void;
}

const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  doctor: 'Doctor',
  receptionist: 'Reception',
  nurse: 'Nurse',
  lab: 'Lab',
};

export function MyClinicsPage({ addAsked = 0, onAdded, onNavigate }: MyClinicsPageProps) {
  const [summary, setSummary] = useState<WorkspacesSummaryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(addAsked > 0);
  const [clinicName, setClinicName] = useState('');
  const [city, setCity] = useState('');
  const [stateName, setStateName] = useState('');
  const [practiceType, setPracticeType] = useState<'solo' | 'polyclinic' | 'specialty'>('solo');
  /** Created, but not finished: trying again must not make a second clinic. */
  const [unfinished, setUnfinished] = useState<string | null>(null);
  /** The name of the clinic that was just added. */
  const [added, setAdded] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    setAddOpen(addAsked > 0);
  }, [addAsked]);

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
    if (clinic.clinic_id === summary?.activeClinicId) {
      onNavigate(landingPath(clinic.role));
      return;
    }
    setSwitchingId(clinic.clinic_id);
    setError(null);
    try {
      await switchClinic(clinic.clinic_id, landingPath(clinic.role));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not switch clinic.');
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
    setAdded(null);
    try {
      // The new clinic is closed at first, so this one stays open and nothing here has to be left.
      await completeOnboarding({
        ...(unfinished ? { clinic_id: unfinished } : {}),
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
      setUnfinished(null);
      setAdded(clinicName.trim());
      onAdded?.();
      await load();
    } catch (err) {
      if (err instanceof ClinicUnfinished) setUnfinished(err.clinicId);
      setCreateError(err instanceof Error ? err.message : 'Could not create clinic.');
    } finally {
      setCreating(false);
    }
  };

  const doctorClinics = summary?.clinics.filter((c) => c.role === 'doctor') ?? [];
  const activeDoctorClinic = doctorClinics.find((c) => c.clinic_id === summary?.activeClinicId);
  const canSyncCredentials = doctorClinics.length >= 2;
  const canAddClinic = summary?.may_add_clinic === true;
  // Said only to someone who came to add one.
  const whyNot =
    !summary || canAddClinic || summary.owned_count === 0
      ? null
      : summary.owned_count >= summary.max_owned_clinics
        ? `You own ${summary.owned_count} clinics, the most one account can have. Ask Soma support for more.`
        : 'Adding clinics is not switched on for you. Ask Soma support to turn it on.';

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
          {canAddClinic && !addOpen && (
            <FilledButton onClick={() => setAddOpen(true)}>Add a clinic</FilledButton>
          )}
        </div>
      </div>

      {error && <MessageLine tone="danger" lead={error} />}
      {syncMessage && <MessageLine tone="info" lead={syncMessage} />}

      {added && (
        <MessageLine lead={`${added} is added.`}>
          AnAtom sets its price first. Then open it here to accept the agreement and pay, and it
          starts.
        </MessageLine>
      )}

      {addOpen && whyNot && <MessageLine lead={whyNot} />}

      {addOpen && canAddClinic && (
        <form
          onSubmit={(e) => void handleCreateClinic(e)}
          className="flex flex-col gap-4 bg-soma-band p-4"
        >
          <h2 className="text-soma-h2 font-semibold text-soma-ink">Add a clinic</h2>
          <p>
            It gets its own patients, team, settings and plan. Nothing is copied or shared from this
            clinic. It opens when AnAtom has set its price and you have accepted the agreement and
            paid. Until then you keep working here.
          </p>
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
            <FilledButton type="submit" busy={creating} busyLabel="Adding…">
              Add clinic
            </FilledButton>
            <WordAction disabled={creating} onClick={() => setAddOpen(false)}>
              Cancel
            </WordAction>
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
                    {clinic.opens_after ? (
                      <td colSpan={4} className="py-3 pr-4 text-soma-sm">
                        {clinic.opens_after === 'price'
                          ? 'Not open yet. AnAtom sets its price first.'
                          : clinic.opens_after === 'payment'
                            ? clinic.role === 'owner'
                              ? 'Open it to pay. It opens when the payment is in.'
                              : 'Opens when its first payment is in.'
                            : clinic.role === 'owner'
                              ? 'Open it to accept the agreement.'
                              : 'Opens when its owner has accepted the agreement.'}
                      </td>
                    ) : (
                      <>
                        <td className="py-3 pr-4 tabular-nums">{clinic.waiting_count ?? '—'}</td>
                        <td className="py-3 pr-4 tabular-nums">{clinic.in_consult_count ?? '—'}</td>
                        <td className="py-3 pr-4 tabular-nums">{clinic.completed_today ?? '—'}</td>
                        <td className="py-3 pr-4 tabular-nums">
                          {clinic.appointments_today ?? '—'}
                        </td>
                      </>
                    )}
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
