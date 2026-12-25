import { CONSENT_NOTICES } from '@clinic-os/schemas';
import { Area, Choice, FilledButton, loadDevanagariFont } from '@clinic-os/ui';
import { useState } from 'react';
import { SectionTitle } from './SectionTitle';

export function ConsentSection({ clinicName }: { clinicName: string }) {
  const [lang, setLang] = useState<'en' | 'hi'>('en');

  const choose = (next: 'en' | 'hi') => {
    setLang(next);
    if (next === 'hi') void loadDevanagariFont().catch(() => undefined);
  };

  return (
    <section id="set-consent" className="flex max-w-2xl flex-col gap-4">
      <div className="print:hidden">
        <SectionTitle>Consent card</SectionTitle>
        <p className="text-soma-muted">
          Print it for your reception desk, as the DPDP 2023 notice.
        </p>
      </div>
      <Area tone="side" className="print:bg-white">
        {lang === 'en' ? (
          <div className="flex flex-col gap-3">
            <h2 className="text-soma-h2 font-semibold">
              Patient Privacy &amp; Consultation Notice · {clinicName}
            </h2>
            <p>
              Your doctor may use a clinical documentation assistant during consultation so they can
              focus on you instead of typing.
            </p>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              <li>
                {CONSENT_NOTICES.en.ambient_recording} {CONSENT_NOTICES.en.without_recording}
              </li>
              <li>{CONSENT_NOTICES.en.whatsapp_rx}</li>
              <li>Your medical records are stored in Mumbai, India.</li>
              <li>Only your doctor approves and signs every prescription.</li>
              <li>You may request export or erasure of your records at reception anytime.</li>
            </ul>
          </div>
        ) : (
          <div lang="hi" className="flex flex-col gap-3 font-devanagari">
            <h2 className="text-soma-h2 font-semibold">
              रोगी गोपनीयता एवं परामर्श सूचना · {clinicName}
            </h2>
            <p>
              आपके डॉक्टर परामर्श के समय टाइप करने के बजाय आप पर ध्यान देने के लिए क्लिनिकल सहायक का उपयोग कर
              सकते हैं।
            </p>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              <li>
                {CONSENT_NOTICES.hi.ambient_recording} {CONSENT_NOTICES.hi.without_recording}
              </li>
              <li>{CONSENT_NOTICES.hi.whatsapp_rx}</li>
              <li>आपके स्वास्थ्य रिकॉर्ड मुंबई, भारत में रखे जाते हैं।</li>
              <li>हर पर्चे को केवल आपके डॉक्टर ही जांचकर स्वीकृत करते हैं।</li>
              <li>आप कभी भी रिसेप्शन से अपने रिकॉर्ड की प्रति या हटाने का अनुरोध कर सकते हैं।</li>
            </ul>
          </div>
        )}
      </Area>
      <div className="flex flex-wrap items-end gap-6 print:hidden">
        <Choice
          label="Card language"
          options={[
            { value: 'en', label: 'English' },
            { value: 'hi', label: 'हिन्दी' },
          ]}
          value={lang}
          onChange={choose}
        />
        <FilledButton onClick={() => window.print()}>Print card</FilledButton>
      </div>
    </section>
  );
}
