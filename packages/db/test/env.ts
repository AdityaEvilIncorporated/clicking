import { DEV_DATABASE_URL } from '../src/index';
import { DB_ROLES } from '../src/roles';
import { devRoleUrl } from '../src/dev';

/** Owner (migration) URL of the throwaway test database. Loopback only (see global-setup). */
export const TEST_DB_NAME = 'clinic_os_test';

const base = new URL(DEV_DATABASE_URL);
/** URL of the maintenance database used to drop/create the test database. */
export const ADMIN_URL = base.toString();

const owner = new URL(base);
owner.pathname = `/${TEST_DB_NAME}`;
export const OWNER_URL = owner.toString();
export const APP_URL = devRoleUrl(OWNER_URL, DB_ROLES.app);
export const AUTH_URL = devRoleUrl(OWNER_URL, DB_ROLES.auth);
export const OUTBOX_URL = devRoleUrl(OWNER_URL, DB_ROLES.outbox);
