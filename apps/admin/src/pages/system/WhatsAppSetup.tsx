import { useState } from 'react';
import { Dialog, FilledButton, MessageLine, WordAction } from '@clinic-os/ui';
import { CopyText, SetupList, type SetupLine } from '../../components/SetupList';
import { Loaded } from '../../components/SomaPage';
import {
  getWhatsAppSetup,
  sendWhatsAppTest,
  setWhatsAppLive,
  tickWhatsAppSetup,
  type AdminWhatsAppSetup,
  type WhatsAppSetupStep,
  type WhatsAppText,
} from '../../lib/admin-api';
import { useLoad } from '../../lib/use-load';
import { BLOCKER_WORDS, blanksWords, missingSteps, testWords } from './whatsapp-setup-words';

const LANGUAGES = { en: 'English', hi: 'Hindi' } as const;

/** The words to type in at Meta, field by field. */
function Texts({ texts }: { texts: readonly WhatsAppText[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <span className="block">
        <WordAction aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide the texts' : 'Show the texts'}
        </WordAction>
      </span>
      {open &&
        texts.map(({ name, blanks, button_url, text }) => (
          <span key={name} className="block border-t border-soma-row py-2">
            <CopyText field="Name" text={name} label={`the name ${name}`} />
            <span className="block text-soma-sm text-soma-muted">
              Category: Utility. {blanksWords(blanks)}
            </span>
            {(['en', 'hi'] as const).map((language) => {
              const { body, footer, button } = text[language];
              const of = `${LANGUAGES[language]}, ${name}`;
              return (
                <span key={language} lang={language} className="block pt-2">
                  <span lang="en" className="block font-semibold">
                    {LANGUAGES[language]}
                  </span>
                  <CopyText field="Body" text={body} label={`the message, ${of}`} />
                  <CopyText field="Footer" text={footer} label={`the footer, ${of}`} />
                  {button && <CopyText field="Button" text={button} label={`the button, ${of}`} />}
                </span>
              );
            })}
            {button_url && (
              <CopyText
                field="Button address"
                text={button_url}
                label={`the button’s address, ${name}`}
              />
            )}
          </span>
        ))}
    </>
  );
}

function linesOf(data: AdminWhatsAppSetup): SetupLine<WhatsAppSetupStep>[] {
  const { connected, real_data, real_messages, blockers, setup, texts, test } = data;
  const locked = !connected;
  const waits = locked ? 'Tick it once the keys are saved, so that Soma knows the number.' : null;
  return [
    { title: 'Business verified by Meta', done: setup.business, step: 'business' },
    {
      title: 'AnAtom’s number added at Meta, with storage in India',
      done: setup.storage,
      step: 'storage',
      locked,
      ...(waits ? { note: waits } : {}),
    },
    {
      title: 'Keys saved',
      done: connected && setup.replies && setup.test_number,
      note: data.server_keys
        ? 'Keys in the server’s own settings are used instead. They never send real messages.'
        : !connected
          ? 'Choose WhatsApp Business (Meta) under WhatsApp Delivery and enter them.'
          : !setup.replies
            ? 'The app secret and the verify token are missing. Without them STOP can’t reach Soma.'
            : !setup.test_number
              ? 'Your own number is missing under Test numbers.'
              : 'Saving other keys means a new yes for real messages.',
    },
    {
      title: 'Callback address entered at Meta',
      done: setup.webhook !== null,
      note:
        setup.webhook === 'seen'
          ? 'Meta has called it. Choose the field “messages” there too.'
          : 'Enter it with the verify token, and choose the field “messages”.',
      ...(setup.webhook === 'seen' ? {} : { step: 'webhook' as const, locked }),
      more: <CopyText text={setup.webhook_url} label="the callback address" />,
    },
    {
      title: 'Message texts entered and approved by Meta',
      done: setup.texts,
      step: 'texts',
      locked,
      note: `${texts.length} texts, each in English and Hindi.`,
      more: <Texts texts={texts} />,
    },
    {
      title: 'Test message arrived on your own number',
      done: setup.arrived !== null,
      note:
        testWords(test) ?? 'It goes to the first saved test number only, and costs about ₹0.12.',
      ...(setup.arrived === 'seen' ? {} : { step: 'arrived' as const, locked }),
    },
    {
      title: 'Real messages allowed',
      done: real_messages,
      note: real_messages
        ? real_data
          ? 'Clinics that are switched on send to patients who agreed.'
          : 'Soma holds test data, so only test numbers get a message.'
        : blockers.length > 0
          ? `Not possible yet: ${blockers.map((b) => BLOCKER_WORDS[b]).join('; ')}.`
          : 'The last step. Then switch on each clinic on its own page.',
    },
  ];
}

/** What must be done, in order, before Soma sends WhatsApp messages by itself (T-133). */
export function WhatsAppSetup() {
  const { data: answer, failed, reload } = useLoad(getWhatsAppSetup);
  // The rest of this page must keep working when the server is older than this screen.
  const data = answer?.setup ? answer : null;
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<'test' | 'other' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async (work: () => Promise<unknown>, what: 'test' | 'other' = 'other') => {
    setBusy(what);
    setProblem(null);
    try {
      await work();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Nothing was changed');
    } finally {
      setAsking(false);
      setBusy(null);
      void reload();
    }
  };
  const missing = data ? missingSteps(data) : [];

  return (
    <section aria-label="Automatic WhatsApp set-up" className="flex flex-col gap-3 lg:col-span-2">
      <h3 className="text-soma-h2 font-semibold">Automatic WhatsApp</h3>
      {problem && (
        <MessageLine tone="danger" lead="Did not work.">
          {problem}
        </MessageLine>
      )}
      <Loaded
        label="Loading the WhatsApp set-up"
        data={data}
        failed={failed || (answer !== null && !data)}
        onRetry={() => void reload()}
      >
        {(loaded) => (
          <>
            <SetupList
              label="WhatsApp set-up"
              lines={linesOf(loaded)}
              busy={busy !== null}
              onTick={(step, done) => void save(() => tickWhatsAppSetup(step, done))}
            />
            <div className="flex flex-wrap gap-x-6">
              <WordAction
                disabled={busy !== null || !loaded.connected || !loaded.setup.test_number}
                busy={busy === 'test'}
                busyLabel="Sending"
                onClick={() => void save(sendWhatsAppTest, 'test')}
              >
                Send a test message
              </WordAction>
              {loaded.test && (
                <WordAction disabled={busy !== null} onClick={() => void reload()}>
                  Check again
                </WordAction>
              )}
              {loaded.real_messages ? (
                <WordAction
                  disabled={busy !== null}
                  onClick={() => void save(() => setWhatsAppLive(false))}
                >
                  Stop real messages
                </WordAction>
              ) : (
                <WordAction
                  disabled={busy !== null || loaded.blockers.length > 0}
                  onClick={() => setAsking(true)}
                >
                  Allow real messages
                </WordAction>
              )}
            </div>
          </>
        )}
      </Loaded>
      {asking && (
        <Dialog
          open
          title="Allow real messages"
          onClose={() => setAsking(false)}
          actions={
            <>
              <WordAction onClick={() => setAsking(false)}>Cancel</WordAction>
              <FilledButton
                busy={busy !== null}
                busyLabel="Allowing"
                onClick={() => void save(() => setWhatsAppLive(true))}
              >
                Allow real messages
              </FilledButton>
            </>
          }
        >
          <p>
            With real data, clinics that are switched on then send messages to patients who agreed.
            Meta bills AnAtom for each one. Saving other keys turns this off again.
          </p>
          {missing.length > 0 && (
            <p className="text-soma-amber">Not done yet: {missing.join(', ')}.</p>
          )}
        </Dialog>
      )}
    </section>
  );
}
