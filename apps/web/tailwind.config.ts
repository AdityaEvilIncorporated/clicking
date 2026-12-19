import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClinicOsTailwindConfig } from '@clinic-os/ui/tailwind';

const appDir = dirname(fileURLToPath(import.meta.url));

export default createClinicOsTailwindConfig([
  resolve(appDir, 'index.html'),
  resolve(appDir, 'src/**/*.{ts,tsx}'),
  resolve(appDir, '../../packages/ui/src/**/*.{ts,tsx}'),
  resolve(appDir, '../../packages/station/src/**/*.{ts,tsx}'),
  resolve(appDir, '../../docks/*/ui/**/*.{ts,tsx}'),
]);
