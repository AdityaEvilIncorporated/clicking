import { describe, expect, it } from 'vitest';
import { DB_PACKAGE, DEV_DATABASE_URL, POSTGRES_MAJOR } from './index';

describe('@clinic-os/db placeholder', () => {
  it('names the package and pins Postgres 16', () => {
    expect(DB_PACKAGE).toBe('@clinic-os/db');
    expect(POSTGRES_MAJOR).toBe(16);
  });

  it('dev URL points at loopback only', () => {
    expect(DEV_DATABASE_URL).toMatch(/@127\.0\.0\.1:5432\//);
  });
});
