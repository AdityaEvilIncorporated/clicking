import {
  AS_OF_HEADER,
  anyComputer,
  computerId,
  forgetComputer,
  forgetDay,
  installConnection,
  installKeptAnswers,
  isOffline,
  keepAnswer,
  keptPaths,
  onComputerChanged,
  personConfirmed,
  readAnswer,
  setTodaysIds,
  type Person,
} from '@clinic-os/offline';
import { startWorker, stopWorker } from './app-files';
import type { MeResponseDto } from './auth-client';
import type { PatientDetailDto, PatientSummary } from './clinic-api';

/*
 * What an approved computer keeps, and when (T-170, docs/OFFLINE.md). It asks the routes the
 * screens use, so nobody's computer holds more than they are shown.
 */

const RECEPTION = '/api/d/reception-queue/state';
const CONSULT_QUEUE = '/api/consult/queue';
const PATIENTS = '/api/patients';
const UUID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
const PATIENT = new RegExp(`^/api/patients/${UUID}$`);

const EVERY_MS = 10 * 60_000;
const AT_MOST_MS = 60_000;

/** The parts of an answer this file reads. */
interface Visit {
  encounter_id: string;
  patient_id?: string;
  status?: string;
  queue_position?: unknown;
  patient?: { id: string };
}
interface ReceptionState {
  front_desk?: boolean;
  in_cabin?: Visit[];
  waiting?: Visit[];
}

export function installOffline(): void {
  installConnection();
  installKeptAnswers({
    always: [
      /^\/api\/(me|docks|clinic\/bootstrap)$/,
      /^\/api\/d\/reception-queue\/state$/,
      /^\/api\/consult\/(queue|active)$/,
    ],
    ofToday: [new RegExp(`^/api/consult/${UUID}$`), PATIENT],
    shortened: [/^\/api\/patients$/],
  });
  onComputerChanged(() => {
    lastAt = 0;
    SAID.clear();
    refreshDay();
  });
}

/** What the server says about this computer now. null: it did not say. */
async function computerState(id: string): Promise<'approved' | 'requested' | 'gone' | null> {
  try {
    const res = await fetch(`/api/d/offline-use/computers/${id}`, { credentials: 'include' });
    const body = (await res.json().catch(() => null)) as {
      error?: string;
      computer?: { status?: string };
    } | null;
    if (res.ok) {
      const status = body?.computer?.status;
      return status === 'approved' || status === 'requested' ? status : 'gone';
    }
    // The feature is off, another clinic's computer, or a role that may not: our own server's words.
    if ((res.status === 403 || res.status === 404) && typeof body?.error === 'string') {
      return 'gone';
    }
    return null;
  } catch {
    return null;
  }
}

/** The clinic does not let this computer keep anything any more. */
export async function stopKeeping(clinicId: string): Promise<void> {
  forgetComputer(clinicId);
  await forgetDay();
  if (!anyComputer()) await stopWorker();
}

const SAID = new Map<string, string>();
let busy = false;
let lastAt = 0;
let later: ReturnType<typeof setTimeout> | undefined;
let who: Person | null = null;

/** Called with every answer to "who is signed in?". `null`: nobody. */
export function personAnswered(me: MeResponseDto | null): void {
  if (isOffline()) return;
  const next = me?.activeClinicId ? { clinicId: me.activeClinicId, userId: me.user.id } : null;
  const same = who && next && who.clinicId === next.clinicId && who.userId === next.userId;
  who = next;
  if (!anyComputer()) return;
  if (!next || !computerId(next.clinicId)) return void forgetDay();
  if (!same) {
    SAID.clear();
    lastAt = 0;
  }
  refreshDay();
}

/** Keeps the day again: soon, but not more than once a minute. */
export function refreshDay(): void {
  if (!who || !anyComputer()) return;
  clearTimeout(later);
  const wait = Math.max(0, lastAt + AT_MOST_MS - Date.now());
  later = setTimeout(() => void keepDay(), wait);
}

export function forgetThisDay(): Promise<void> {
  who = null;
  SAID.clear();
  clearTimeout(later);
  return anyComputer() ? forgetDay() : Promise.resolve();
}

async function keepDay(): Promise<void> {
  const person = who;
  if (!person || busy) return;
  busy = true;
  lastAt = Date.now();
  try {
    if (isOffline()) return;
    const computer = computerId(person.clinicId);
    if (!computer) return;
    const state = await computerState(computer);
    if (person !== who || state === null) return;
    if (state === 'gone') return await stopKeeping(person.clinicId);
    if (state === 'requested') return await forgetDay();
    await personConfirmed(person);
    void startWorker();
    await keepAnswers(person);
  } finally {
    busy = false;
    clearTimeout(later);
    if (who) later = setTimeout(() => void keepDay(), EVERY_MS);
  }
}

/** The answer as it is now, and kept. null: not allowed, or not there. */
async function answer<T>(path: string): Promise<T | null> {
  const res = await fetch(path, { credentials: 'include' });
  // The answer may have come from this computer.
  if (isOffline() || res.headers.has(AS_OF_HEADER)) throw new Error('offline');
  if (!res.ok) return null;
  const text = await res.text();
  await keepAnswer(path, text);
  return JSON.parse(text) as T;
}

async function keepAnswers(person: Person): Promise<void> {
  try {
    const { enabled = [], role } =
      (await answer<{ enabled?: string[]; role?: string }>('/api/docks')) ?? {};
    await answer('/api/me');
    await answer('/api/clinic/bootstrap');
    const desk = enabled.includes('reception-queue')
      ? await answer<ReceptionState>(RECEPTION)
      : null;
    const consults = role !== 'receptionist';
    const queue = consults ? await answer<{ items?: Visit[] }>(CONSULT_QUEUE) : null;
    if (consults) await answer('/api/consult/active');

    const visits = [...(desk?.in_cabin ?? []), ...(desk?.waiting ?? []), ...(queue?.items ?? [])];
    const patientOf = (v: Visit) => v.patient_id ?? v.patient?.id;
    const kept = await keptPaths(person);
    // Someone seen earlier today stays: their record is still open on the doctor's desk.
    const before = [...kept.keys()].flatMap((path) => new RegExp(UUID).exec(path)?.[1] ?? []);
    setTodaysIds([
      ...before,
      ...visits.flatMap((v) => [v.encounter_id, patientOf(v) ?? v.encounter_id]),
    ]);

    // Only what is new or has changed is asked for again.
    const said = new Map<string, string>();
    /** The prescription of these is being written, which no queue shows. */
    const open = new Set<string>();
    for (const { queue_position: _place, ...visit } of visits) {
      const paths = [
        ...(consults ? [`/api/consult/${visit.encounter_id}`] : []),
        `/api/patients/${patientOf(visit)}`,
      ];
      for (const path of paths) said.set(path, (said.get(path) ?? '') + JSON.stringify(visit));
      if (visit.status === 'in_consult') open.add(`/api/consult/${visit.encounter_id}`);
    }
    for (const [path, words] of said) {
      if (SAID.get(path) === words && kept.has(path) && !open.has(path)) continue;
      if (await answer(path)) SAID.set(path, words);
    }
    await keepPatientList(person, desk?.front_desk ?? role !== 'doctor');
  } catch {
    // The internet went away in between. What is kept stays, with its own time.
  }
}

/** The Patients page's first page, with today's patients only. */
async function keepPatientList(person: Person, frontDesk: boolean): Promise<void> {
  const patients: PatientSummary[] = [];
  for (const path of (await keptPaths(person)).keys()) {
    const kept = PATIENT.test(path) ? await readAnswer(person, path) : null;
    if (!kept) continue;
    const { patient, familyMembers, encounters } = JSON.parse(kept.text) as PatientDetailDto;
    patients.push({
      ...patient,
      family_count: familyMembers.length + 1,
      last_visit_at: encounters[0]?.created_at ?? null,
    });
  }
  patients.sort((a, b) => (b.last_visit_at ?? '').localeCompare(a.last_visit_at ?? ''));
  const page = { ok: true, patients, next_cursor: null, front_desk: frontDesk };
  await keepAnswer(PATIENTS, JSON.stringify(page));
}
