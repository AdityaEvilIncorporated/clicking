import type { Role } from '@clinic-os/schemas';
import { WordAction } from '@clinic-os/ui';
import { useId, useState } from 'react';
import { NotReadyToLeave, switchClinic, type WorkspaceMembershipDto } from '../lib/auth-client';
import { landingPath } from '../lib/post-sign-in-path';

const ROLE_WORDS: Record<Role, string> = {
  owner: 'Owner',
  doctor: 'Doctor',
  receptionist: 'Reception',
  nurse: 'Nurse',
  lab: 'Lab',
};

const row =
  'flex min-h-[44px] w-full flex-col justify-center py-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-soma-pen md:min-h-[40px]';

export interface ClinicListProps {
  memberships: readonly WorkspaceMembershipDto[];
  activeClinicId: string | null;
}

/** The person's clinics, one tap each. Opening one loads the app again, in that clinic. */
export function ClinicList({ memberships, activeClinicId }: ClinicListProps) {
  const [opening, setOpening] = useState<string | null>(null);
  const [problem, setProblem] = useState<{
    words: string;
    /** Set when the person may leave all the same, and lose what is not saved. */
    anyway: WorkspaceMembershipDto | null;
  } | null>(null);

  const open = async (clinic: WorkspaceMembershipDto, anyway = false) => {
    if (opening) return;
    setOpening(clinic.clinic_id);
    setProblem(null);
    try {
      await switchClinic(clinic.clinic_id, landingPath(clinic.role), anyway);
    } catch (err) {
      setOpening(null);
      setProblem(
        err instanceof NotReadyToLeave
          ? { words: err.message, anyway: err.mayLeave ? clinic : null }
          : { words: 'Could not open that clinic. Try again.', anyway: null },
      );
    }
  };

  // The role is only worth a line for someone who is not the same everywhere.
  const roles = new Set(memberships.map((m) => m.role)).size > 1;
  return (
    <>
      <ul aria-label="Your clinics" className="flex flex-col">
        {memberships.map((clinic) => {
          const here = clinic.clinic_id === activeClinicId;
          const about = [clinic.city, roles ? ROLE_WORDS[clinic.role] : null, here && 'open now']
            .filter(Boolean)
            .join(', ');
          const words = (
            <>
              <span className="max-w-full break-words font-semibold">{clinic.clinic_name}</span>
              <span className="text-soma-sm text-soma-muted">
                {opening === clinic.clinic_id ? 'Opening' : about}
              </span>
            </>
          );
          return (
            <li key={clinic.clinic_id} className="border-b border-soma-line">
              {here ? (
                <span aria-current="true" className={row}>
                  {words}
                </span>
              ) : (
                <button
                  type="button"
                  disabled={opening !== null}
                  onClick={() => void open(clinic)}
                  className={`${row} text-soma-pen hover:text-soma-deep disabled:opacity-60`}
                >
                  {words}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {problem && (
        <div role="alert" className="py-1 text-soma-sm text-soma-red">
          {problem.words}
          {problem.anyway && (
            <WordAction
              className="text-soma-sm"
              onClick={() => problem.anyway && void open(problem.anyway, true)}
            >
              Switch anyway
            </WordAction>
          )}
        </div>
      )}
    </>
  );
}

export interface ClinicSwitcherProps extends ClinicListProps {
  clinicName: string;
  mayAddClinic: boolean;
}

const quiet =
  'flex min-h-[44px] items-center text-soma-sm font-semibold text-soma-pen hover:text-soma-deep md:min-h-[36px]';

/** The clinic's name at the top of the menu. It opens the person's other clinics, or adds one. */
export function ClinicSwitcher({
  clinicName,
  mayAddClinic,
  memberships,
  activeClinicId,
}: ClinicSwitcherProps) {
  const [open, setOpen] = useState(false);
  const list = useId();
  const add = mayAddClinic && (
    <a href="/my-clinics?add=1" className={quiet} onClick={() => setOpen(false)}>
      Add a clinic
    </a>
  );
  if (memberships.length < 2) {
    return (
      <div className="flex flex-col">
        <span className="break-words text-soma-sm text-soma-muted">{clinicName}</span>
        {add}
      </div>
    );
  }
  return (
    <div
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false);
      }}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={list}
        onClick={() => setOpen(!open)}
        className={row}
      >
        <span className="max-w-full break-words font-semibold text-soma-ink">{clinicName}</span>{' '}
        <span className="text-soma-sm font-semibold text-soma-pen">
          {open ? 'Hide clinics' : 'Switch clinic'}
        </span>
      </button>
      <div id={list} hidden={!open} className="soma-in border-t border-soma-line">
        {open && (
          <>
            <ClinicList memberships={memberships} activeClinicId={activeClinicId} />
            <a href="/my-clinics" className={quiet} onClick={() => setOpen(false)}>
              Today in all clinics
            </a>
            {add}
          </>
        )}
      </div>
    </div>
  );
}
