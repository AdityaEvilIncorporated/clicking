// The medicine list that is live, a new one waiting to be checked, and the way back (T-057).
import { useState, type FormEvent } from 'react';
import { CdciFormatError, readCdci, type CdciResult } from '@clinic-os/drug-import/cdci';
import {
  Area,
  Dialog,
  Field,
  FilledButton,
  MedicineListCredit,
  MessageLine,
  WordAction,
} from '@clinic-os/ui';
import { Facts, Heading, Problem, Saved } from '../../components/bits';
import { Loaded } from '../../components/SomaPage';
import {
  activateDrugList,
  discardDrugList,
  getDrugLists,
  uploadDrugList,
  type AdminDrugList,
} from '../../lib/admin-api';
import { useLoad } from '../../lib/use-load';
import { dayWords, todayInIndia } from '../payments/words';
import { csvLine, problemOf, readAll, saveFile } from './files';
import { ListChanges } from './ListChanges';

const number = (n: number) => n.toLocaleString('en-IN');
const nameOf = (list: AdminDrugList) => {
  if (list.kind === 'before') return 'The medicines from before the first list';
  // A list loaded with tools/drug-import may carry a name instead of a date.
  const isDay = /^\d{4}-\d{2}-\d{2}$/.test(list.release);
  return `List of ${isDay ? dayWords(list.release) : list.release}`;
};

export function MedicineLists({ onLiveListChanged }: { onLiveListChanged: () => void }) {
  const { data, failed, reload } = useLoad(getDrugLists);
  const [message, setMessage] = useState<string | null>(null);

  const done = (text: string, liveListChanged: boolean) => {
    setMessage(text);
    void reload();
    if (liveListChanged) onLiveListChanged();
  };

  return (
    <section data-testid="medicine-lists" className="flex flex-col gap-4">
      <Saved text={message} onClose={() => setMessage(null)} />
      <Loaded
        label="Loading the medicine lists"
        data={data}
        failed={failed}
        onRetry={() => void reload()}
      >
        {(lists) => {
          const live = lists.find((l) => l.status === 'active') ?? null;
          const waiting = lists.find((l) => l.status === 'ready' || l.status === 'loading');
          const earlier = lists.find((l) => l.status === 'previous');
          return (
            <>
              <LiveList live={live} earlier={earlier} onDone={done} />
              {waiting ? (
                <WaitingList key={waiting.id} list={waiting} live={live} onDone={done} />
              ) : (
                <UploadForm onDone={done} />
              )}
              {live?.kind === 'cdci' && <MedicineListCredit release={live.release} />}
            </>
          );
        }}
      </Loaded>
    </section>
  );
}

type Done = (text: string, liveListChanged: boolean) => void;

function LiveList({
  live,
  earlier,
  onDone,
}: {
  live: AdminDrugList | null;
  earlier: AdminDrugList | undefined;
  onDone: Done;
}) {
  const [goingBack, setGoingBack] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const goBack = async () => {
    if (!earlier) return;
    setBusy(true);
    setProblem(null);
    try {
      await activateDrugList(earlier.id, live?.id ?? null);
      setGoingBack(false);
      onDone(`${nameOf(earlier)} is live again.`, true);
    } catch (err) {
      setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };

  if (!live) {
    return (
      <MessageLine tone="warn" lead="No full medicine list yet.">
        Doctors have no full list to choose medicines from. Upload the Common Drug Codes for India
        below.
      </MessageLine>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-6">
      <p className="mr-auto">
        <strong className="font-semibold">Live now: {nameOf(live)}.</strong>{' '}
        {number(live.brand_count)} brands
        {live.left_out_count > 0 && `, ${number(live.left_out_count)} lines left out`}.
      </p>
      {earlier && (
        <WordAction onClick={() => setGoingBack(true)}>Go back to the one before</WordAction>
      )}
      {goingBack && earlier && (
        <Dialog
          open
          title="Go back to the one before"
          className="w-[min(46rem,calc(100vw-2rem))]"
          onClose={() => setGoingBack(false)}
          actions={
            <>
              <WordAction onClick={() => setGoingBack(false)}>Cancel</WordAction>
              <FilledButton busy={busy} busyLabel="Going back" onClick={() => void goBack()}>
                Go back
              </FilledButton>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <p>
              {nameOf(earlier)}, {number(earlier.brand_count)} brands. Saved prescriptions and each
              doctor’s own list stay as they are.
            </p>
            <ListChanges listId={earlier.id} />
            <Problem text={problem} />
          </div>
        </Dialog>
      )}
    </div>
  );
}

function WaitingList({
  list,
  live,
  onDone,
}: {
  list: AdminDrugList;
  live: AdminDrugList | null;
  onDone: Done;
}) {
  const [busy, setBusy] = useState<'live' | 'discard' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const complete = list.status === 'ready';

  const run = async (what: 'live' | 'discard') => {
    setBusy(what);
    setProblem(null);
    try {
      if (what === 'live') await activateDrugList(list.id, live?.id ?? null);
      else await discardDrugList(list.id);
      onDone(
        what === 'live' ? `${nameOf(list)} is live.` : 'The upload is discarded.',
        what === 'live',
      );
    } catch (err) {
      setProblem(problemOf(err));
      setBusy(null);
    }
  };

  return (
    <Area className="flex flex-col gap-4">
      <Heading>{nameOf(list)}, not live yet</Heading>
      {complete ? (
        <>
          <p>
            {number(list.brand_count)} brands, {number(list.left_out_count)} lines left out. Doctors
            still use the list that is live. Check what will change first.
          </p>
          <ListChanges listId={list.id} />
        </>
      ) : (
        <MessageLine tone="warn" lead="This upload did not finish.">
          Discard it and upload the files again. Nothing has changed for doctors.
        </MessageLine>
      )}
      <Problem text={problem} />
      <div className="flex flex-wrap items-center justify-end gap-6">
        <WordAction
          busy={busy === 'discard'}
          disabled={busy !== null}
          onClick={() => void run('discard')}
        >
          Discard this upload
        </WordAction>
        {complete && (
          <FilledButton
            busy={busy === 'live'}
            busyLabel="Making it live"
            disabled={busy !== null}
            onClick={() => void run('live')}
          >
            Make this list live
          </FilledButton>
        )}
      </div>
    </Area>
  );
}

function UploadForm({ onDone }: { onDone: Done }) {
  const [release, setRelease] = useState('');
  const [read, setRead] = useState<CdciResult | null>(null);
  const [reading, setReading] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const choose = async (files: FileList | null) => {
    setRead(null);
    setProblem(null);
    if (!files || files.length === 0) return;
    setReading(true);
    try {
      const texts = await readAll(files);
      const result = readCdci(texts);
      if (result.brands.length === 0) setProblem('No medicine could be read from these files.');
      setRead(result);
    } catch (err) {
      setProblem(err instanceof CdciFormatError ? err.message : 'These files could not be read.');
    } finally {
      setReading(false);
    }
  };

  const upload = async (e: FormEvent) => {
    e.preventDefault();
    if (!read || read.brands.length === 0) return setProblem('Choose the files of the list first.');
    if (!release) return setProblem('Give the release date of the list.');
    setProblem(null);
    setSent(0);
    try {
      const list = { release, brands: read.brands, leftOut: read.leftOut.length };
      await uploadDrugList(list, setSent);
      onDone('The list is uploaded. Check it, then make it live.', false);
    } catch (err) {
      setProblem(problemOf(err));
      setSent(null);
    }
  };

  const saveLeftOut = (result: CdciResult) =>
    saveFile(
      'medicine-lines-left-out.csv',
      `\uFEFF${[
        csvLine(['file', 'line', 'name', 'why']),
        ...result.leftOut.map((l) => csvLine([l.file, l.line, l.name, l.reason])),
      ].join('\r\n')}\r\n`,
    );

  return (
    <Area>
      <form className="flex flex-col gap-4" onSubmit={(e) => void upload(e)}>
        <Heading>Upload a new list</Heading>
        <p className="text-soma-muted">
          Unzip the Common Drug Codes for India on this computer, then choose all its text files.
          Nothing changes for doctors until you make the list live.
        </p>
        <div className="flex flex-wrap items-end gap-6">
          <Field
            label="Text files of the list"
            type="file"
            multiple
            accept=".txt,.tsv"
            disabled={sent !== null}
            onChange={(e) => void choose(e.target.files)}
          />
          <Field
            label="Release date of the list"
            type="date"
            max={todayInIndia()}
            value={release}
            disabled={sent !== null}
            onChange={(e) => setRelease(e.target.value)}
          />
          <FilledButton type="submit" disabled={reading} busy={sent !== null} busyLabel="Uploading">
            Upload
          </FilledButton>
        </div>
        {reading && <p role="status">Reading the files.</p>}
        {read && (
          <div className="flex flex-col gap-2">
            <Facts
              label="What was read"
              items={[
                ['Brands read', number(read.brands.length)],
                ['Lines left out because they can’t be read safely', number(read.leftOut.length)],
              ]}
            />
            {read.leftOut.length > 0 && (
              <WordAction className="self-start" onClick={() => saveLeftOut(read)}>
                Save the lines left out, with the reason
              </WordAction>
            )}
          </div>
        )}
        {sent !== null && read && (
          <p role="status" className="tabular-nums">
            {number(sent)} of {number(read.brands.length)} brands uploaded. Keep this page open.
          </p>
        )}
        <Problem text={problem} />
      </form>
    </Area>
  );
}
