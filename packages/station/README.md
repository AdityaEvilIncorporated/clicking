# @clinic-os/station

Station-side ports and adapters that docks and apps depend on. Each vendor lives behind one
interface, so a provider can be swapped without touching dock code (AGENTS A1.4, D-031).

| Export | What |
|---|---|
| `@clinic-os/station/storage` | `ObjectStorage` port: GCS asia-south1, Postgres (encrypted, patient DB), memory |
| `@clinic-os/station/realtime` | Upstash REST Redis client + memory (T-015) |
| `@clinic-os/station/ai` | AI provider factory, `AI_MODE` guard (T-019) |
| `@clinic-os/station/egress` | India-only egress allowlist for fetch (T-019) |
| `@clinic-os/station/server`, `/web` | Dock ports for Hono and React (T-006) |

## Object storage

```ts
interface ObjectStorage {
  kind: string;
  put(key, body, { contentType? }): Promise<ObjectMeta>;
  get(key): Promise<StoredObject | null>;
  head(key): Promise<ObjectMeta | null>;
  delete(key): Promise<void>; // missing key is not an error
  list(prefix): Promise<string[]>; // sorted
}
```

Keys are opaque ids and times, never names or phone numbers: `clinics/<clinicId>/rx/<uuid>.pdf`,
`scribe-audio/<clinicId>/<sessionId>/a-<ms>.bin` (T-020). Every adapter passes the same contract
suite (`src/storage/contract.ts`).

### Adapters

- **GCS** (`createGcsStorage`, `createGcsStorageFromEnv`, T-015): JSON API over fetch, refuses a
  bucket outside ASIA-SOUTH1.
- **Postgres** (`createPostgresStorage`, T-029, D-031): the no-Google fallback, and the default
  until a storage provider is configured. Objects live in the clinic's own patient DB (shared or
  BYO), patient migration `0010_object_storage.sql`.
  - **Encrypted at rest:** AES-256-GCM. The key is HKDF-SHA256 of `CLINIC_DB_ENCRYPTION_KEY` with
    context `storage` (info `clinic-os/storage/v1`), different from the URL, mirror and
    integrations keys. The additional data binds each ciphertext to its key (which holds the clinic
    id) and content type, so a copied or relabelled row fails to decrypt. The DB never sees a
    plaintext body or the key.
  - **RLS by clinic:** one adapter per clinic and request. `run` opens a transaction scoped to that
    clinic, and keys must be `<root>/<clinicId>/<rest>`:
    ```ts
    const storage = createPostgresStorage({
      clinicId,
      run: (fn) => router.withClinic({ userId, clinicId }, fn),
      encryptionKey: env.CLINIC_DB_ENCRYPTION_KEY,
    });
    ```
  - **Caps (plaintext bytes):** 5 MB per object (`maxObjectBytes`), except keys under
    `scribe-audio/`, which may be 16 MB so a full 60-minute session bundle fits (Opus ~24 kbps ×
    60 min ≈ 11 MB; `prefixMaxObjectBytes`, longest prefix wins). Per clinic: 100 MB of durable
    files (`maxClinicBytes`) and 128 MB of raw audio in flight (`maxClinicAudioBytes`), counted
    apart. The DB refuses anything over 25 MB. Supabase Free gives 500 MB per project, so keep
    PDFs small.
  - **Raw audio** (`isTransientKey`: `scribe-audio/…` and `clinics/<id>/audio/…`) goes to
    `storage_transient`. Backups dump that table's schema but never its rows, and the restore
    check fails if a backup holds any.
  - **Delete is a real `DELETE`:** no soft delete, tombstone or history.
  - **Errors** carry fixed messages and the SQLSTATE (`PostgresStorageError.sqlState`, `42501` =
    refused by RLS), never the key, parameters or the driver's message. `StorageLimitError` for
    caps, `StorageCryptoError` for a wrong key or tampering. Nothing is logged.
- **Audio sweeper** (`createPostgresAudioSweeper`): the 5-minute wipe's cron (T-020 `runSweep`
  over `scribe-audio/`) on a patient DB, across clinics, as the role `clinic_storage_sweeper`. It
  sees `storage_transient` only and has no SELECT on the ciphertext column: it can list, `head`,
  delete and write empty markers, never read audio. `list()` only accepts prefixes under
  `scribe-audio/` or one clinic's `clinics/<id>/audio/`. Give it a login per patient DB (shared + each
  BYO) and run it with `run: (fn) => sweeperDb.transaction(fn)`.
- **Memory** (`createMemoryStorage`): tests and local dev.

Tests: `pnpm test` (unit, contract on memory/GCS) and `pnpm test:db` (contract on Postgres in the
shared and a BYO patient DB, RLS, encryption at rest, real delete, sweeper, caps).
