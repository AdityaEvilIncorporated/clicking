export interface TvDeviceItem {
  id: string;
  deviceCode: string;
  /** On the public site, which opens without signing in. Null when its address is not set up. */
  publicUrl: string | null;
  label: string;
  cabinLabel: string;
  clinicName: string;
  clinicSlug: string | null;
  doctorDisplay: string | null;
  doctorId?: string | null;
  showPatientName: boolean;
  showQrFooter: boolean;
  lastSeenAt: string | null;
  createdAt: string;
}

export interface ClinicDisplaySummary {
  name: string;
  slug: string | null;
  doctorDisplay: string | null;
}

export async function fetchClinicDisplaySummary(): Promise<ClinicDisplaySummary | null> {
  try {
    const res = await fetch('/api/settings', { credentials: 'include' });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      clinic?: { name?: string; slug?: string | null };
      doctor?: { full_name?: string | null };
      settings?: { owner_doctor_profile?: { name?: string | null } | null };
    };
    if (!body.clinic?.name) return null;
    return {
      name: body.clinic.name,
      slug: body.clinic.slug ?? null,
      doctorDisplay: body.doctor?.full_name ?? body.settings?.owner_doctor_profile?.name ?? null,
    };
  } catch {
    return null;
  }
}

/** What the form for a new screen starts with: the clinic's own settings. */
export interface NewScreenDefaults {
  cabinLabel: string;
  showPatientName: boolean;
  showQrFooter: boolean;
}

export interface TvDoctorOption {
  id: string;
  name: string;
  cabin: string | null;
}

export async function fetchTvDevices(): Promise<{
  devices: TvDeviceItem[];
  doctors: TvDoctorOption[];
  newScreen: NewScreenDefaults | null;
}> {
  const res = await fetch('/api/d/tv-board/devices', { credentials: 'include' });
  if (!res.ok) throw new Error('Failed to load paired TV screens');
  const body = (await res.json()) as {
    devices?: TvDeviceItem[];
    doctors?: TvDoctorOption[];
    newScreen?: NewScreenDefaults;
  };
  return {
    devices: body.devices ?? [],
    doctors: body.doctors ?? [],
    newScreen: body.newScreen ?? null,
  };
}

export async function createTvDevice(input: {
  label: string;
  cabinLabel: string;
  clinicName?: string;
  clinicSlug?: string | null;
  doctorDisplay?: string | null;
  doctorId?: string | null;
  showPatientName: boolean;
  showQrFooter: boolean;
}): Promise<TvDeviceItem> {
  const res = await fetch('/api/d/tv-board/devices', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error('Failed to pair TV screen');
  const body = (await res.json()) as { device: TvDeviceItem };
  return body.device;
}

export async function updateTvDevice(
  id: string,
  patch: Partial<{
    label: string;
    cabinLabel: string;
    doctorId: string | null;
    doctorDisplay: string | null;
    showPatientName: boolean;
    showQrFooter: boolean;
  }>,
): Promise<TvDeviceItem> {
  const res = await fetch(`/api/d/tv-board/devices/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error('Failed to update TV screen settings');
  const body = (await res.json()) as { device: TvDeviceItem };
  return body.device;
}

export async function revokeTvDevice(id: string): Promise<void> {
  const res = await fetch(`/api/d/tv-board/devices/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  if (!res.ok) throw new Error('Failed to revoke TV screen');
}
