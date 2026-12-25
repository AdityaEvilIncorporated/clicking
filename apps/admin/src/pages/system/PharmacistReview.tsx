// Schedules, allergy groups and highest daily doses, signed by a registered pharmacist (T-057).
import { useRef, useState, type FormEvent } from 'react';
import { readReviewSheet, writeReviewSheet } from '@clinic-os/drug-import/review';
import { Area, Field, FilledButton, MessageLine, WordAction } from '@clinic-os/ui';
import { Check, Heading, Problem, Saved } from '../../components/bits';
import { getReviewSheet, saveSignedSheet } from '../../lib/admin-api';
import { todayInIndia } from '../payments/words';
import { problemOf, readAll, saveFile } from './files';

type Sheet = ReturnType<typeof readReviewSheet>;

export function PharmacistReview({ onSaved }: { onSaved: () => void }) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [name, setName] = useState('');
  const [regNo, setRegNo] = useState('');
  const [signedOn, setSignedOn] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<'get' | 'save' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const get = async () => {
    setBusy('get');
    setProblem(null);
    try {
      saveFile(`medicine-review-${todayInIndia()}.csv`, writeReviewSheet(await getReviewSheet()));
    } catch (err) {
      setProblem(problemOf(err));
    } finally {
      setBusy(null);
    }
  };

  const choose = async (files: FileList | null) => {
    setSheet(null);
    setProblem(null);
    setMessage(null);
    setConfirmed(false);
    const [file] = await readAll(files);
    if (!file) return;
    try {
      setSheet(readReviewSheet(file.text));
    } catch (err) {
      setProblem(problemOf(err));
    }
  };

  const ready = sheet !== null && sheet.problems.length === 0 && sheet.signed.length > 0;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!sheet || !ready) return;
    if (!confirmed) return setProblem('Confirm that the pharmacist signed these rows.');
    setBusy('save');
    setProblem(null);
    try {
      const n = await saveSignedSheet({
        pharmacist_name: name.trim(),
        pharmacist_reg_no: regNo.trim(),
        signed_on: signedOn,
        rows: sheet.signed,
      });
      setSheet(null);
      setConfirmed(false);
      if (picker.current) picker.current.value = '';
      setMessage(`Substances saved: ${n}. The safety checks use them from now on.`);
      onSaved();
    } catch (err) {
      setProblem(problemOf(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Area>
      <form
        data-testid="pharmacist-review"
        className="flex flex-col gap-4"
        onSubmit={(e) => void save(e)}
      >
        <Heading
          action={
            <WordAction
              busy={busy === 'get'}
              busyLabel="Preparing the sheet"
              onClick={() => void get()}
            >
              Save the sheet to fill in
            </WordAction>
          }
        >
          Pharmacist’s review
        </Heading>
        <p className="text-soma-muted">
          The list has no legal schedule, allergy group or highest daily dose. A registered
          pharmacist fills these in, with a source, for the substances in the 500 most used brands,
          and says which names are the same medicine. Until a row is signed, the doctor sees “Not
          checked for ...”.
        </p>
        <Saved text={message} onClose={() => setMessage(null)} />
        <Field
          ref={picker}
          label="The filled-in sheet (CSV)"
          type="file"
          accept=".csv,text/csv"
          className="max-w-[24rem]"
          onChange={(e) => void choose(e.target.files)}
        />
        {sheet && sheet.problems.length > 0 && (
          <MessageLine tone="danger" lead="Nothing is saved until these lines are corrected.">
            <ul className="list-disc pl-5">
              {sheet.problems.slice(0, 20).map((p) => (
                <li key={`${p.line}-${p.problem}`}>
                  Line {p.line}, {p.salt || 'no name'}: {p.problem}
                </li>
              ))}
            </ul>
            {sheet.problems.length > 20 && `And ${sheet.problems.length - 20} more.`}
          </MessageLine>
        )}
        {sheet && sheet.problems.length === 0 && (
          <p role="status">
            Signed rows: {sheet.signed.length}. Not signed, so not used: {sheet.unsigned}.
          </p>
        )}
        {ready && (
          <>
            <div className="flex flex-wrap items-end gap-6">
              <Field
                label="Pharmacist’s name"
                required
                minLength={3}
                maxLength={120}
                autoComplete="off"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Field
                label="Registration number"
                required
                minLength={3}
                maxLength={60}
                autoComplete="off"
                value={regNo}
                onChange={(e) => setRegNo(e.target.value)}
              />
              <Field
                label="Signed on"
                type="date"
                required
                max={todayInIndia()}
                value={signedOn}
                onChange={(e) => setSignedOn(e.target.value)}
              />
            </div>
            <Check
              label="This registered pharmacist checked and signed these rows."
              checked={confirmed}
              onChange={setConfirmed}
            />
            <FilledButton
              type="submit"
              className="self-end"
              busy={busy === 'save'}
              busyLabel="Saving"
            >
              Save the signed rows
            </FilledButton>
          </>
        )}
        <Problem text={problem} />
      </form>
    </Area>
  );
}
