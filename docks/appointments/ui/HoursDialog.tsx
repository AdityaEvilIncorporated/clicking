import { Dialog, FilledButton, SelectField, SkeletonRows, WordAction } from '@clinic-os/ui';
import { useEffect, useState } from 'react';
import {
  fetchDoctorHours,
  saveDoctorHours,
  type DoctorHours,
  type HoursWindow,
} from './api-client';
import { fromWindows, NO_DAY, toWindows, WEEK, type DayTimes, type Week } from './hours';

const LENGTHS = [5, 10, 15, 20, 30, 45, 60];

const timeBox =
  'min-h-[44px] w-[6.6rem] border-0 border-b border-soma-field bg-transparent tabular-nums focus:border-soma-pen focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-soma-pen md:min-h-[40px]';

/** The owner sets the days and times one doctor takes appointments: two sittings a day at most. */
export function HoursDialog({
  initialDoctorId,
  onClose,
  onSaved,
}: {
  initialDoctorId: string;
  onClose: () => void;
  onSaved: (name: string) => void;
}) {
  const [doctors, setDoctors] = useState<DoctorHours[] | null>(null);
  const [doctorId, setDoctorId] = useState(initialDoctorId);
  const [week, setWeek] = useState<Week>({});
  const [slotMins, setSlotMins] = useState(15);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = (all: readonly DoctorHours[], id: string) => {
    const doctor = all.find((d) => d.id === id) ?? all[0];
    if (!doctor) return;
    setDoctorId(doctor.id);
    setWeek(fromWindows(doctor.windows));
    setSlotMins(doctor.slotMins ?? 15);
    setError(null);
  };

  useEffect(() => {
    let open = true;
    fetchDoctorHours().then(
      (all) => {
        if (!open) return;
        setDoctors(all);
        choose(all, initialDoctorId);
      },
      () => open && setError('Could not load the hours. Close this and try again.'),
    );
    return () => {
      open = false;
    };
  }, [initialDoctorId]);

  const setTime = (day: number, key: keyof DayTimes, value: string) => {
    setError(null);
    setWeek((w) => ({ ...w, [day]: { ...NO_DAY, ...w[day], [key]: value } }));
  };

  const copyMonday = () =>
    setWeek((w) => ({
      ...w,
      ...Object.fromEntries([2, 3, 4, 5, 6].map((day) => [day, w[1] ?? NO_DAY])),
    }));

  const save = async () => {
    const doctor = doctors?.find((d) => d.id === doctorId);
    if (!doctor) return;
    let windows: HoursWindow[];
    try {
      windows = toWindows(week, slotMins);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check the times.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await saveDoctorHours(doctor.id, { slotMins, windows });
      onSaved(doctor.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The hours were not saved. Try again.');
      setSaving(false);
    }
  };

  const time = (day: number, dayName: string, key: keyof DayTimes, label: string) => (
    <input
      type="time"
      aria-label={`${dayName}, ${label}`}
      value={week[day]?.[key] ?? ''}
      onChange={(e) => setTime(day, key, e.target.value)}
      className={timeBox}
    />
  );

  return (
    <Dialog
      open
      title="Appointment hours"
      onClose={onClose}
      className="!w-[min(47rem,calc(100vw-1.5rem))]"
      actions={
        <>
          <WordAction disabled={saving} onClick={onClose}>
            Close
          </WordAction>
          <FilledButton
            busy={saving}
            busyLabel="Saving"
            disabled={!doctors?.length}
            onClick={() => void save()}
          >
            Save hours
          </FilledButton>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {doctors === null && !error && <SkeletonRows rows={4} label="Loading the hours" />}
        {doctors && (
          <>
            <div className="flex flex-wrap gap-5">
              <SelectField
                label="Doctor"
                value={doctorId}
                onChange={(e) => choose(doctors, e.target.value)}
                className="flex-[2]"
              >
                {doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </SelectField>
              <SelectField
                label="Each appointment"
                value={String(slotMins)}
                onChange={(e) => setSlotMins(Number(e.target.value))}
                className="flex-1"
              >
                {[...new Set([...LENGTHS, slotMins])]
                  .sort((a, b) => a - b)
                  .map((m) => (
                    <option key={m} value={m}>
                      {`${m} minutes`}
                    </option>
                  ))}
              </SelectField>
            </div>
            <p className="text-soma-sm text-soma-muted">
              Leave a day empty when the doctor does not sit. The second pair is for an evening
              sitting.
            </p>
            {WEEK.map(({ day, name }) => (
              <div
                key={day}
                role="group"
                aria-label={name}
                className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-soma-row pb-1"
              >
                <span className="w-24 font-semibold">{name}</span>
                <span className="flex items-center gap-2">
                  {time(day, name, 'from1', 'from')} to {time(day, name, 'to1', 'to')}
                </span>
                <span className="flex items-center gap-2">
                  {time(day, name, 'from2', 'second sitting from')} to{' '}
                  {time(day, name, 'to2', 'second sitting to')}
                </span>
              </div>
            ))}
            <WordAction className="self-start" onClick={copyMonday}>
              Copy Monday to Saturday
            </WordAction>
          </>
        )}
        {error && (
          <p role="alert" className="font-semibold text-soma-red">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
