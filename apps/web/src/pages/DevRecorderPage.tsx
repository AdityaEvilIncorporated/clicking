import { AlertTriangle, ArrowLeft, Download, FileJson, Mic, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { RxDraft } from '@clinic-os/schemas';
import { cn } from '@clinic-os/ui';

export interface RoleplayScenario {
  id: string;
  title: string;
  scriptHint: string;
  expected: RxDraft;
}

export const ROLEPLAY_SCENARIOS: readonly RoleplayScenario[] = [
  {
    id: 'c001',
    title: 'Viral fever with Dolo 650 (SOS) and unspoken Pan-D dose',
    scriptHint:
      'DOCTOR: Do din se bukhar hai? Patient: Haan ji. DOCTOR: Dolo 650 de raha hoon bukhar aane par lena, aur subah khaali pet Pan-D le lena paanch din. Paani khoob piyo, teen din baad dikhana.',
    expected: {
      chief_complaints: [
        { text: 'Fever for 2 days', source_quote: 'Do din se bukhar hai', confidence: null },
      ],
      diagnosis: [
        { text: 'Viral fever', certainty: 'provisional', source_quote: null, confidence: null },
      ],
      medications: [
        {
          brand: 'Dolo 650',
          generic_salt: null,
          dose: null,
          frequency: 'SOS',
          duration: null,
          route: null,
          instructions: null,
          source_quote: 'Dolo 650 de raha hoon bukhar aane par lena',
          confidence: null,
        },
        {
          brand: 'Pan-D',
          generic_salt: null,
          dose: null,
          frequency: 'OD',
          duration: { value: 5, unit: 'days' },
          route: null,
          instructions: 'before breakfast',
          source_quote: 'subah khaali pet Pan-D le lena paanch din',
          confidence: null,
        },
      ],
      investigations: [],
      advice: [{ text: 'Hydrate well', source_quote: 'Paani khoob piyo' }],
      follow_up: { after_days: 3, condition: null, source_quote: 'teen din baad dikhana' },
      prior_meds_mentioned_not_prescribed: [],
      audio_quality: 'ok',
    },
  },
  {
    id: 'c002',
    title: 'URI throat infection with Azithral 500 OD x 3 days',
    scriptHint:
      'DOCTOR: Gala kharab aur khansi hai. Azithral 500 ek goli roz raat ko khane ke baad teen din lena. Garam paani ke garare karna.',
    expected: {
      chief_complaints: [
        { text: 'Sore throat', source_quote: 'Gala kharab', confidence: null },
        { text: 'Cough', source_quote: 'khansi hai', confidence: null },
      ],
      diagnosis: [
        {
          text: 'Upper respiratory infection',
          certainty: 'provisional',
          source_quote: null,
          confidence: null,
        },
      ],
      medications: [
        {
          brand: 'Azithral 500',
          generic_salt: null,
          dose: '1 tablet',
          frequency: 'OD',
          duration: { value: 3, unit: 'days' },
          route: 'oral',
          instructions: 'after food',
          source_quote: 'Azithral 500 ek goli roz raat ko khane ke baad teen din',
          confidence: null,
        },
      ],
      investigations: [],
      advice: [{ text: 'Warm saline gargles', source_quote: 'Garam paani ke garare karna' }],
      follow_up: null,
      prior_meds_mentioned_not_prescribed: [],
      audio_quality: 'ok',
    },
  },
  {
    id: 'c003',
    title: 'Type 2 DM review with prior Metformin & Glycomet GP2 BD',
    scriptHint:
      'PATIENT: Pehle se Metformin 500 le raha hoon. DOCTOR: Theek hai, Glycomet GP 2 ek goli subah-shaam nashte aur raat ke khane ke baad chalu rakho, aur HbA1c karwana hai.',
    expected: {
      chief_complaints: [{ text: 'Diabetes follow-up', source_quote: null, confidence: null }],
      diagnosis: [
        {
          text: 'Type 2 diabetes mellitus',
          certainty: 'confirmed',
          source_quote: null,
          confidence: null,
        },
      ],
      medications: [
        {
          brand: 'Glycomet GP 2',
          generic_salt: null,
          dose: '1 tablet',
          frequency: 'BD',
          duration: 'CONTINUE',
          route: 'oral',
          instructions: 'after food',
          source_quote:
            'Glycomet GP 2 ek goli subah-shaam nashte aur raat ke khane ke baad chalu rakho',
          confidence: null,
        },
      ],
      investigations: [{ name: 'HbA1c', source_quote: 'HbA1c karwana hai' }],
      advice: [],
      follow_up: null,
      prior_meds_mentioned_not_prescribed: [
        { name: 'Metformin 500', source_quote: 'Pehle se Metformin 500 le raha hoon' },
      ],
      audio_quality: 'ok',
    },
  },
  {
    id: 'c004',
    title: 'Penicillin allergy + Augmentin avoidance -> Taxim-O 200 BD x 5 days',
    scriptHint:
      'PATIENT: Doctor saab mujhe Penicillin se allergy hai. DOCTOR: Achha bataya, Augmentin nahi denge. Taxim-O 200 ek goli subah-shaam paanch din lena.',
    expected: {
      chief_complaints: [{ text: 'Bacterial infection', source_quote: null, confidence: null }],
      diagnosis: [],
      medications: [
        {
          brand: 'Taxim-O 200',
          generic_salt: null,
          dose: '1 tablet',
          frequency: 'BD',
          duration: { value: 5, unit: 'days' },
          route: 'oral',
          instructions: null,
          source_quote: 'Taxim-O 200 ek goli subah-shaam paanch din lena',
          confidence: null,
        },
      ],
      investigations: [],
      advice: [],
      follow_up: null,
      prior_meds_mentioned_not_prescribed: [],
      audio_quality: 'ok',
    },
  },
  {
    id: 'c005',
    title: 'Gastritis with Pantocid-D + Sucrafil syrup TDS',
    scriptHint:
      'DOCTOR: Pet mein jalan aur gas hai. Pantocid-D ek goli roz subah khaali pet das din, aur Sucrafil syrup do chammach teen baar khane se pehle lena.',
    expected: {
      chief_complaints: [
        { text: 'Epigastric burning', source_quote: 'Pet mein jalan', confidence: null },
        { text: 'Gas', source_quote: 'gas hai', confidence: null },
      ],
      diagnosis: [
        { text: 'Acute gastritis', certainty: 'provisional', source_quote: null, confidence: null },
      ],
      medications: [
        {
          brand: 'Pantocid-D',
          generic_salt: null,
          dose: '1 tablet',
          frequency: 'OD',
          duration: { value: 10, unit: 'days' },
          route: 'oral',
          instructions: 'before breakfast',
          source_quote: 'Pantocid-D ek goli roz subah khaali pet das din',
          confidence: null,
        },
        {
          brand: 'Sucrafil',
          generic_salt: null,
          dose: '2 tsp',
          frequency: 'TDS',
          duration: null,
          route: 'oral',
          instructions: 'before food',
          source_quote: 'Sucrafil syrup do chammach teen baar khane se pehle',
          confidence: null,
        },
      ],
      investigations: [],
      advice: [{ text: 'Avoid spicy and oily food', source_quote: null }],
      follow_up: null,
      prior_meds_mentioned_not_prescribed: [],
      audio_quality: 'ok',
    },
  },
  {
    id: 'c006',
    title: 'Allergic rhinitis with Montair LC at night (HS)',
    scriptHint:
      'DOCTOR: Subah-subah chheenk aati hai aur naak behti hai. Montair LC ek goli roz raat ko sone se pehle bees din lena.',
    expected: {
      chief_complaints: [
        { text: 'Sneezing', source_quote: 'chheenk aati hai', confidence: null },
        { text: 'Rhinorrhea', source_quote: 'naak behti hai', confidence: null },
      ],
      diagnosis: [
        {
          text: 'Allergic rhinitis',
          certainty: 'provisional',
          source_quote: null,
          confidence: null,
        },
      ],
      medications: [
        {
          brand: 'Montair LC',
          generic_salt: null,
          dose: '1 tablet',
          frequency: 'HS',
          duration: { value: 20, unit: 'days' },
          route: 'oral',
          instructions: 'at bedtime',
          source_quote: 'Montair LC ek goli roz raat ko sone se pehle bees din',
          confidence: null,
        },
      ],
      investigations: [],
      advice: [],
      follow_up: null,
      prior_meds_mentioned_not_prescribed: [],
      audio_quality: 'ok',
    },
  },
  {
    id: 'c007',
    title: 'Hypertension check with Telma 40 OD + lipid profile',
    scriptHint:
      'DOCTOR: BP thoda high hai 150/94. Telma 40 ek goli roz subah lena aur ek mahine baad BP check karana. Fasting lipid profile karwa lena.',
    expected: {
      chief_complaints: [
        { text: 'Elevated blood pressure', source_quote: 'BP thoda high hai', confidence: null },
      ],
      diagnosis: [
        { text: 'Hypertension', certainty: 'provisional', source_quote: null, confidence: null },
      ],
      medications: [
        {
          brand: 'Telma 40',
          generic_salt: null,
          dose: '1 tablet',
          frequency: 'OD',
          duration: { value: 30, unit: 'days' },
          route: 'oral',
          instructions: null,
          source_quote: 'Telma 40 ek goli roz subah lena',
          confidence: null,
        },
      ],
      investigations: [
        { name: 'Fasting lipid profile', source_quote: 'Fasting lipid profile karwa lena' },
      ],
      advice: [{ text: 'Low salt diet', source_quote: null }],
      follow_up: {
        after_days: 30,
        condition: 'BP check',
        source_quote: 'ek mahine baad BP check karana',
      },
      prior_meds_mentioned_not_prescribed: [],
      audio_quality: 'ok',
    },
  },
  {
    id: 'c008',
    title: 'Back sprain with Zerodol-SP BD + unspoken duration',
    scriptHint:
      'DOCTOR: Kamar mein moch aur dard hai. Zerodol-SP ek goli subah-shaam khane ke baad lena jab tak dard kam ho. Garam sek karna.',
    expected: {
      chief_complaints: [
        { text: 'Low back pain', source_quote: 'Kamar mein moch aur dard hai', confidence: null },
      ],
      diagnosis: [
        { text: 'Muscular sprain', certainty: 'provisional', source_quote: null, confidence: null },
      ],
      medications: [
        {
          brand: 'Zerodol-SP',
          generic_salt: null,
          dose: '1 tablet',
          frequency: 'BD',
          duration: null,
          route: 'oral',
          instructions: 'after food',
          source_quote: 'Zerodol-SP ek goli subah-shaam khane ke baad lena',
          confidence: null,
        },
      ],
      investigations: [],
      advice: [{ text: 'Warm compress', source_quote: 'Garam sek karna' }],
      follow_up: null,
      prior_meds_mentioned_not_prescribed: [],
      audio_quality: 'ok',
    },
  },
  {
    id: 'c009',
    title: 'Pediatric cough & fever with unspoken weight/dose check',
    scriptHint:
      'DOCTOR: Bachche ko bukhar hai, wazan pandrah kilo hai. Calpol 250 syrup dard ya bukhar ho tab dena, doctor se pooch ke dose fix karenge.',
    expected: {
      chief_complaints: [
        { text: 'Pediatric fever', source_quote: 'Bachche ko bukhar hai', confidence: null },
      ],
      diagnosis: [],
      medications: [
        {
          brand: 'Calpol 250',
          generic_salt: null,
          dose: null,
          frequency: 'SOS',
          duration: null,
          route: 'oral',
          instructions: null,
          source_quote: 'Calpol 250 syrup dard ya bukhar ho tab dena',
          confidence: null,
        },
      ],
      investigations: [],
      advice: [],
      follow_up: null,
      prior_meds_mentioned_not_prescribed: [],
      audio_quality: 'ok',
    },
  },
  {
    id: 'c010',
    title: 'Iron deficiency anemia with Orofer XT OD x 30 days + CBC',
    scriptHint:
      'DOCTOR: Kamzori aur chakkar aa rahe hain, hemoglobin kam lag raha hai. Orofer XT ek goli roz dopahar khane ke baad tees din lena aur CBC report le aana saat din baad.',
    expected: {
      chief_complaints: [
        { text: 'Weakness', source_quote: 'Kamzori', confidence: null },
        { text: 'Dizziness', source_quote: 'chakkar aa rahe hain', confidence: null },
      ],
      diagnosis: [
        {
          text: 'Suspected anemia',
          certainty: 'provisional',
          source_quote: null,
          confidence: null,
        },
      ],
      medications: [
        {
          brand: 'Orofer XT',
          generic_salt: null,
          dose: '1 tablet',
          frequency: 'OD',
          duration: { value: 30, unit: 'days' },
          route: 'oral',
          instructions: 'after lunch',
          source_quote: 'Orofer XT ek goli roz dopahar khane ke baad tees din',
          confidence: null,
        },
      ],
      investigations: [{ name: 'CBC', source_quote: 'CBC report le aana' }],
      advice: [],
      follow_up: { after_days: 7, condition: 'with CBC report', source_quote: 'saat din baad' },
      prior_meds_mentioned_not_prescribed: [],
      audio_quality: 'ok',
    },
  },
];

function formatSeconds(sec: number): string {
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(Math.floor(sec % 60)).padStart(2, '0');
  return `${m}:${s}`;
}

export interface DevRecorderPageProps {
  onNavigate?: (path: string) => void;
}

export function DevRecorderPage({ onNavigate }: DevRecorderPageProps) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const fallbackScenario = ROLEPLAY_SCENARIOS[0];
  if (!fallbackScenario) {
    throw new Error('ROLEPLAY_SCENARIOS must not be empty');
  }
  const scenario = ROLEPLAY_SCENARIOS[selectedIdx] ?? fallbackScenario;
  const [caseId, setCaseId] = useState(scenario.id);
  const [title, setTitle] = useState(scenario.title);
  const [recording, setRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [status, setStatus] = useState('Idle · Ready to record 24 kbps Opus locally.');
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const selectScenario = (idx: number) => {
    const next = ROLEPLAY_SCENARIOS[idx];
    if (!next) return;
    setSelectedIdx(idx);
    setCaseId(next.id);
    setTitle(next.title);
    setAudioBlob(null);
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
    }
    setDurationSec(0);
    setElapsedSec(0);
    setStatus(`Selected ${next.id} · Ready to record.`);
  };

  const startRecording = async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setStatus('Microphone API unavailable in this browser context.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      const mimeType =
        typeof MediaRecorder !== 'undefined' &&
        MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : 'audio/webm';
      const rec = new MediaRecorder(stream, {
        mimeType,
        audioBitsPerSecond: 24_000,
      });
      chunksRef.current = [];
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timerRef.current) clearInterval(timerRef.current);
        const totalSec = Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000));
        const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
        setDurationSec(totalSec);
        setAudioBlob(blob);
        setPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return URL.createObjectURL(blob);
        });
        setRecording(false);
        const kb = (blob.size / 1024).toFixed(1);
        setStatus(
          `Recorded ${totalSec}s (${kb} KB, 24 kbps Opus). Save both files into ~/ClinicOS-clips/.`,
        );
      };

      startedAtRef.current = Date.now();
      setElapsedSec(0);
      setAudioBlob(null);
      recorderRef.current = rec;
      rec.start();
      setRecording(true);
      setStatus('Listening · recording locally at 24 kbps Opus...');
      timerRef.current = setInterval(() => {
        setElapsedSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
      }, 250);
    } catch (err) {
      setStatus(`Microphone error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
  };

  const triggerDownload = (blob: Blob, filename: string) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const downloadAudio = () => {
    if (!audioBlob) return;
    const cleanId = caseId.trim() || 'c001';
    triggerDownload(audioBlob, `${cleanId}.webm`);
  };

  const downloadManifest = () => {
    const cleanId = caseId.trim() || 'c001';
    const manifest = {
      id: cleanId,
      synthetic: true,
      title: title.trim() || scenario.title,
      audioFile: `${cleanId}.webm`,
      mimeType: 'audio/webm',
      durationSeconds: Math.max(1, durationSec),
      expected: scenario.expected,
    };
    const jsonBlob = new Blob([`${JSON.stringify(manifest, null, 2)}\n`], {
      type: 'application/json',
    });
    triggerDownload(jsonBlob, `${cleanId}.json`);
  };

  return (
    <main className="min-h-screen bg-light-background text-light-on-background p-gutter-xl">
      <div className="max-w-3xl mx-auto flex flex-col gap-gutter-md">
        <div className="flex items-center justify-between gap-gutter-sm">
          <button
            type="button"
            onClick={() => onNavigate?.('/')}
            className="inline-flex items-center gap-1.5 text-label-sm font-label text-light-on-surface-variant hover:text-light-on-surface"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Clinic OS
          </button>
          <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-light-surface-container text-label-sm font-mono tabular-nums text-light-on-surface-variant">
            DEV ONLY · T-012 / T-030
          </span>
        </div>

        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950 text-body-sm"
        >
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-700" />
          <span>
            <strong>DEV-ONLY · SYNTHETIC / ROLE-PLAY CLIPS ONLY (D-004).</strong> Never record real
            patients. Zero network uploads — download <code>.webm</code> + <code>.json</code>{' '}
            locally into <code>~/ClinicOS-clips/</code>.
          </span>
        </div>

        <section className="rounded-2xl border border-light-outline-variant bg-light-surface p-6 flex flex-col gap-4 shadow-sm">
          <div>
            <h1 className="font-headline text-headline-md text-light-on-surface">
              T-012 Hinglish Role-Play Recorder (24 kbps Opus)
            </h1>
            <p className="font-body text-body-sm text-light-on-surface-variant mt-1">
              Record ~10 consented owner role-plays locally via <code>MediaRecorder</code> and
              export T-007 gold JSON manifests for <code>evals/bakeoff</code>.
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5" aria-label="Role-play scenarios">
            {ROLEPLAY_SCENARIOS.map((sc, idx) => (
              <button
                key={sc.id}
                type="button"
                onClick={() => selectScenario(idx)}
                className={cn(
                  'px-2.5 py-1.5 rounded-lg border text-label-sm font-mono tabular-nums transition-colors duration-state-change',
                  idx === selectedIdx
                    ? 'bg-clinical-teal text-light-on-primary border-clinical-teal'
                    : 'bg-light-surface-container text-light-on-surface border-light-outline-variant hover:bg-light-surface',
                )}
              >
                {sc.id}
              </button>
            ))}
          </div>

          <div className="rounded-xl bg-light-surface-container p-3.5 border border-light-outline-variant">
            <div className="text-label-sm font-label text-light-on-surface-variant mb-1">
              Role-play script cue ({scenario.id})
            </div>
            <p className="text-body-sm text-light-on-surface">{scenario.scriptHint}</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[140px_1fr] gap-3">
            <label className="flex flex-col gap-1 text-label-sm font-label text-light-on-surface">
              Case ID
              <input
                aria-label="Case ID"
                value={caseId}
                onChange={(e) => setCaseId(e.target.value)}
                pattern="^c\d{3}$"
                className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface font-mono tabular-nums text-body-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-label-sm font-label text-light-on-surface">
              Synthetic Title
              <input
                aria-label="Synthetic Title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="h-10 px-3 rounded-lg border border-light-outline-variant bg-light-surface text-body-sm"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={recording}
              onClick={() => void startRecording()}
              className="inline-flex items-center gap-2 min-h-[40px] px-4 rounded-lg bg-ai-indigo text-white font-label text-label-sm disabled:opacity-45"
            >
              <Mic className="w-4 h-4" />
              Start Recording (24 kbps Opus)
            </button>
            <button
              type="button"
              disabled={!recording}
              onClick={stopRecording}
              className="inline-flex items-center gap-2 min-h-[40px] px-4 rounded-lg border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-sm disabled:opacity-45"
            >
              <Square className="w-4 h-4" />
              Finish
            </button>
            <span
              data-testid="recorder-timer"
              className="px-3 py-1.5 rounded-full bg-light-surface-container font-mono tabular-nums text-label-sm text-light-on-surface"
            >
              {formatSeconds(elapsedSec)}
            </span>
          </div>

          <p data-testid="recorder-status" className="text-body-sm text-light-on-surface-variant">
            {status}
          </p>

          {previewUrl && <audio controls src={previewUrl} className="w-full" />}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              disabled={!audioBlob}
              onClick={downloadAudio}
              className="inline-flex items-center gap-2 min-h-[40px] px-4 rounded-lg bg-clinical-teal text-light-on-primary font-label text-label-sm disabled:opacity-45"
            >
              <Download className="w-4 h-4" />
              Download {caseId.trim() || 'c001'}.webm
            </button>
            <button
              type="button"
              disabled={!audioBlob}
              onClick={downloadManifest}
              className="inline-flex items-center gap-2 min-h-[40px] px-4 rounded-lg border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-sm disabled:opacity-45"
            >
              <FileJson className="w-4 h-4" />
              Download {caseId.trim() || 'c001'}.json
            </button>
          </div>
        </section>

        <section className="rounded-xl border border-light-outline-variant bg-light-surface p-4 text-body-xs text-light-on-surface-variant">
          <div className="font-label text-light-on-surface mb-1">
            Run bake-off &amp; record gate report after saving to ~/ClinicOS-clips:
          </div>
          <pre className="overflow-x-auto font-mono text-xs bg-light-surface-container p-2.5 rounded-lg">
            {`AI_MODE=vertex_mumbai pnpm --filter @clinic-os/evals bakeoff \\
  --clips ~/ClinicOS-clips \\
  --dataset owner_clips \\
  --candidates vertex-audio,azure-asr-bedrock-llm \\
  --json /tmp/bakeoff-owner.json \\
  --out docs/benchmarks/asr-llm-bakeoff.md`}
          </pre>
        </section>
      </div>
    </main>
  );
}
