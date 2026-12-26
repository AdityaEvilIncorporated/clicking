import type { Language } from '@clinic-os/schemas';
import { MessageLine, WordAction } from '@clinic-os/ui';
import { useEffect, useRef } from 'react';
import { fetchRxApprover } from '../lib/clinic-api';
import {
  rxPdfIsMissing,
  storeRxPdf,
  type ConsultApproveResponseDto,
  type ConsultWorkspaceDto,
} from '../lib/consult-api';
import { blobToBase64, generateRxPdfBlob } from '../lib/rx-pdf/browser';
import { rxPdfInput, type RxPdfSource } from '../lib/rx-pdf/from-consult';
import { offerPdf, savePdf, useRxPdfSaves } from './rx-pdf-saves';

async function makeAndStore(prescriptionId: string, source: RxPdfSource): Promise<void> {
  const blob = await generateRxPdfBlob(await rxPdfInput(source));
  await storeRxPdf(prescriptionId, await blobToBase64(blob));
}

export interface RxPdfSavesProps {
  workspace: ConsultWorkspaceDto;
  approved: ConsultApproveResponseDto | null;
  language: Language;
}

/** Saves the PDF when a prescription is approved, and says so when one is not saved. */
export function RxPdfSaves({ workspace, approved, language }: RxPdfSavesProps) {
  const saves = useRxPdfSaves();
  const started = useRef<string | null>(null);
  const now = useRef({ workspace, language });
  useEffect(() => {
    now.current = { workspace, language };
  });

  useEffect(() => {
    if (!approved || started.current === approved.prescription.id) return;
    const { prescription } = approved;
    started.current = prescription.id;
    const { workspace: ws, language: lang } = now.current;
    void savePdf({
      prescriptionId: prescription.id,
      token: ws.encounter.token_number,
      version: prescription.version,
      run: () =>
        makeAndStore(prescription.id, {
          prescription,
          patient: ws.patient,
          clinic: ws.clinic,
          vitals: ws.encounter.vitals,
          language: lang,
        }),
    });
  }, [approved]);

  // A visit opened again after approval: the page may have been closed before the PDF was saved.
  useEffect(() => {
    const { workspace: ws } = now.current;
    const { id, status, version, structured_rx, approved_at, letterhead } = ws.prescription;
    if (!id || status !== 'approved') return;
    let open = true;
    void rxPdfIsMissing(id).then((missing) => {
      if (!open || !missing) return;
      offerPdf({
        prescriptionId: id,
        token: ws.encounter.token_number,
        version,
        run: async () =>
          makeAndStore(id, {
            prescription: {
              version,
              approved_at,
              // The server approves only complete prescriptions.
              structured_rx:
                structured_rx as ConsultApproveResponseDto['prescription']['structured_rx'],
              approver: await fetchRxApprover(id),
            },
            patient: ws.patient,
            clinic: { ...ws.clinic, letterhead: letterhead ?? ws.clinic.letterhead },
            vitals: ws.encounter.vitals,
            language: now.current.language,
          }),
      });
    });
    return () => {
      open = false;
    };
  }, []);

  return (
    <div className="print:hidden">
      {saves.map((save) => {
        const which = `Token ${save.token}, prescription v${save.version}:`;
        if (save.state === 'saving') {
          return (
            <p key={save.prescriptionId} role="status" className="px-6 py-2 text-soma-muted">
              {`${which} saving the PDF for the front desk`}
            </p>
          );
        }
        return (
          <MessageLine
            key={save.prescriptionId}
            tone={save.state === 'failed' ? 'danger' : 'warn'}
            lead={
              save.state === 'failed'
                ? `${which} the PDF was not saved.`
                : `${which} no PDF is saved.`
            }
            className="!px-6"
          >
            {[save.reason, 'It is approved, but the front desk can’t print it yet.']
              .filter(Boolean)
              .join(' ')}{' '}
            <WordAction onClick={() => void savePdf(save)}>
              {save.state === 'failed' ? 'Try again' : 'Save the PDF'}
            </WordAction>
          </MessageLine>
        );
      })}
    </div>
  );
}
