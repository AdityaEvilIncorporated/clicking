import { useEffect, useState, type FormEvent } from 'react';
import { Dialog, Field, FilledButton, OnOff, SelectField, WordAction } from '@clinic-os/ui';
import { isUnbuiltFeature } from '@clinic-os/schemas';
import { Problem } from '../../components/bits';
import {
  formatInrPaise,
  onboardAdminClinic,
  sendClinicInvite,
  type AdminPlan,
} from '../../lib/admin-api';
import { mailWords } from '../../lib/invite-mail';
import { FEE_TALLY_LACKS } from '../../lib/billing-words';

const STARTING_DOCK_OPTIONS = [
  { id: 'ambient-scribe', label: 'Voice prescription' },
  { id: 'reception-queue', label: 'Front desk and tokens' },
  { id: 'mini-pharmacy', label: 'Mini pharmacy' },
  { id: 'fee-tally', label: 'Billing and day close' },
  { id: 'multi-doctor', label: 'Multiple doctors' },
  { id: 'multi-location', label: 'Multiple clinics' },
] as const;

export interface OnboardDrawerProps {
  /** The drawer stays mounted while closed, so a half-filled form is kept. */
  open: boolean;
  plans: AdminPlan[];
  onClose: () => void;
  onNavigate: (path: string) => void;
}

export function OnboardDrawer({ open, plans, onClose, onNavigate }: OnboardDrawerProps) {
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [planId, setPlanId] = useState(plans[0]?.id ?? '');

  useEffect(() => {
    if (!planId && plans[0]?.id) {
      setPlanId(plans[0].id);
    }
  }, [planId, plans]);
  const [selectedDocks, setSelectedDocks] = useState<Record<string, boolean>>({
    'ambient-scribe': true,
    'reception-queue': true,
    'mini-pharmacy': false,
    'fee-tally': true,
    'multi-doctor': true,
    'multi-location': true,
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** The clinic is saved, but its owner's email did not go out: say so before leaving. */
  const [unsent, setUnsent] = useState<{
    clinicId: string;
    inviteId: string | null;
    email: string;
    words: string;
  } | null>(null);

  function finish(clinicId: string) {
    onClose();
    setUnsent(null);
    onNavigate(`/clinics/${clinicId}`);
  }

  async function sendAgain() {
    if (!unsent?.inviteId) return;
    setSubmitting(true);
    setError(null);
    try {
      const { mail } = await sendClinicInvite(unsent.clinicId, unsent.inviteId);
      if (mail === 'sent') finish(unsent.clinicId);
      else setUnsent({ ...unsent, words: mailWords(mail, unsent.email) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The email was not sent. Try again.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleOnboard(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || !ownerEmail.trim()) {
      setError('Clinic name and owner email are required');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const startingDocks = Object.entries(selectedDocks)
        .filter(([, on]) => on)
        .map(([id]) => id);
      const created = await onboardAdminClinic({
        name: name.trim(),
        city: city.trim() || null,
        data_region: 'ap-mumbai-1',
        owner_email: ownerEmail.trim().toLowerCase(),
        ...(ownerName.trim() ? { owner_name: ownerName.trim() } : {}),
        ...(planId ? { plan_id: planId } : {}),
        starting_docks: startingDocks,
      });
      setName('');
      setCity('');
      setOwnerEmail('');
      setOwnerName('');
      if (created.mail === 'sent') finish(created.clinic.id);
      else {
        const email = ownerEmail.trim().toLowerCase();
        setUnsent({
          clinicId: created.clinic.id,
          inviteId: created.invite_id,
          email,
          words: mailWords(created.mail, email),
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to onboard clinic');
    } finally {
      setSubmitting(false);
    }
  }

  const menu = [
    selectedDocks['ambient-scribe'] && 'Consult',
    selectedDocks['reception-queue'] && 'Front desk',
    selectedDocks['mini-pharmacy'] && 'Mini pharmacy',
    selectedDocks['fee-tally'] && 'Billing',
    'Patients',
    'Settings',
  ].filter(Boolean);

  if (unsent) {
    return (
      <Dialog
        open={open}
        title="The clinic is added"
        onClose={() => finish(unsent.clinicId)}
        actions={
          <>
            {unsent.inviteId && (
              <WordAction disabled={submitting} onClick={() => void sendAgain()}>
                Send again
              </WordAction>
            )}
            <FilledButton onClick={() => finish(unsent.clinicId)}>Open the clinic</FilledButton>
          </>
        }
      >
        <Problem text={error} />
        <p role="status">{unsent.words}</p>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      title="Add clinic"
      onClose={onClose}
      className="max-h-[92vh] w-[min(34rem,calc(100vw-2rem))] overflow-y-auto"
      actions={
        <>
          <WordAction onClick={onClose}>Cancel</WordAction>
          <FilledButton type="submit" form="add-clinic" busy={submitting} busyLabel="Creating">
            Create clinic
          </FilledButton>
        </>
      }
    >
      <form id="add-clinic" onSubmit={(e) => void handleOnboard(e)} className="flex flex-col gap-4">
        <Problem text={error} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Clinic name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Field label="City" value={city} onChange={(e) => setCity(e.target.value)} />
        </div>
        <Field
          label="Owner name"
          value={ownerName}
          onChange={(e) => setOwnerName(e.target.value)}
        />
        <Field
          label="Owner email (they sign in with it)"
          type="email"
          required
          value={ownerEmail}
          onChange={(e) => setOwnerEmail(e.target.value)}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label="Base plan" value={planId} onChange={(e) => setPlanId(e.target.value)}>
            {plans.length === 0 ? (
              <option value="">Default plan</option>
            ) : (
              plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({formatInrPaise(p.monthly_price_paise)}/mo)
                </option>
              ))
            )}
          </SelectField>
          <p className="text-soma-sm text-soma-muted">Records are kept in Mumbai.</p>
        </div>
        <fieldset>
          <legend className="text-soma-sm text-soma-muted">Starting features</legend>
          {STARTING_DOCK_OPTIONS.map((opt) => (
            <OnOff
              key={opt.id}
              label={isUnbuiltFeature(opt.id) ? `${opt.label} (not built yet)` : opt.label}
              disabled={isUnbuiltFeature(opt.id)}
              checked={Boolean(selectedDocks[opt.id])}
              onChange={(checked) => setSelectedDocks((prev) => ({ ...prev, [opt.id]: checked }))}
            />
          ))}
        </fieldset>
        <p className="text-soma-sm text-soma-muted">
          {`If the plan or the clinic’s deal has Billing and Invoices, that is used instead. ${FEE_TALLY_LACKS}`}
        </p>
        <p className="text-soma-muted">The clinic menu will show: {menu.join(', ')}.</p>
      </form>
    </Dialog>
  );
}
