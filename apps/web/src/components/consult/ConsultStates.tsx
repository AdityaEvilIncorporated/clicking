import { Area, FilledButton, MessageLine, Skeleton, WordAction } from '@clinic-os/ui';
import type { ReactNode } from 'react';
import { Band } from './PatientBand';

interface StateProps {
  queueButton: ReactNode;
  queuePanel: ReactNode;
}

export interface NextPatient {
  token: number;
  name: string;
  /** True: the button calls a waiting patient in. False: it opens one already there. */
  calls: boolean;
  busy: boolean;
  problem: string | null;
  onGo: () => void;
}

/** The two halves of the page: the form on the left, the prescription on the right. */
export const COLUMNS =
  'grid flex-1 grid-cols-1 content-start min-[1140px]:grid-cols-[6fr_5fr] min-[1140px]:content-stretch';

/** Pale shapes where the patient, the form and the prescription will be. */
export function ConsultLoading({ queueButton, queuePanel }: StateProps) {
  return (
    <>
      <Band queueButton={queueButton}>
        <Skeleton width={260} height={30} className="!bg-white" />
      </Band>
      {queuePanel}
      <div role="status" aria-label="Opening the consultation" className={COLUMNS}>
        <Area tone="work" className="flex flex-col gap-6 !px-6">
          <Skeleton width={180} height={40} />
          <div className="flex gap-6">
            <Skeleton height={56} />
            <Skeleton height={56} />
          </div>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} height={72} />
          ))}
        </Area>
        <Area tone="side" className="!px-6">
          <Skeleton height={540} className="!bg-white" />
        </Area>
      </div>
    </>
  );
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Area tone="work" className="flex flex-1 flex-col items-start gap-4 !px-6">
      <h1 className="font-soma-head text-soma-title">{title}</h1>
      {children}
    </Area>
  );
}

export function ConsultEmpty({
  next,
  onFrontDesk,
  queueButton,
  queuePanel,
}: StateProps & {
  /** Who is next for this doctor. The page opens nobody by itself. */
  next?: NextPatient | undefined;
  /** Left out where this person does not work at the front desk. */
  onFrontDesk?: (() => void) | undefined;
}) {
  return (
    <>
      <Band queueButton={queueButton}>{null}</Band>
      {queuePanel}
      <Notice title="No patient in consultation">
        {next ? (
          <>
            <p className="text-soma-lg">{`Next: token ${next.token}, ${next.name}`}</p>
            {next.problem && (
              <MessageLine tone="danger" lead="Not called in.">
                {next.problem}
              </MessageLine>
            )}
            <FilledButton busy={next.busy} busyLabel="Calling" onClick={next.onGo}>
              {next.calls ? 'Call in' : 'Open'}
            </FilledButton>
            <p className="text-soma-muted">Or choose another patient from the queue.</p>
          </>
        ) : onFrontDesk ? (
          <>
            <p>Choose a patient from the queue, or give a token at the front desk.</p>
            <FilledButton onClick={onFrontDesk}>Open front desk</FilledButton>
          </>
        ) : (
          <p>Patients appear here once the front desk adds them.</p>
        )}
      </Notice>
    </>
  );
}

export function ConsultFailed({
  message,
  onRetry,
  queueButton,
  queuePanel,
}: StateProps & { message: string; onRetry: () => void }) {
  return (
    <>
      <Band queueButton={queueButton}>{null}</Band>
      {queuePanel}
      <Area tone="work" className="flex flex-1 flex-col items-start !px-2">
        <MessageLine tone="danger" lead="This consultation did not open.">
          {message}
        </MessageLine>
        <WordAction onClick={onRetry} className="px-4">
          Try again
        </WordAction>
      </Area>
    </>
  );
}
