import { publicSiteOrigin } from '@clinic-os/dock-sdk/server';

/** The address the desk QR code holds, on the public site. */
export function checkinBaseUrl(publicOrigin: string | undefined): string | null {
  const site = publicSiteOrigin(publicOrigin);
  return site && `${site}/p/checkin`;
}
