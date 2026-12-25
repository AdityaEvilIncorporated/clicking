// packages/station/storage: object storage port + adapters (T-015, D-018; Postgres T-029, D-031).
export * from './types';
export { createMemoryStorage } from './memory';
export {
  createGcsStorage,
  createGcsStorageFromEnv,
  GcsError,
  GCS_REQUIRED_LOCATION,
  type GcsEnv,
  type GcsStorageOptions,
} from './gcs';
export {
  parseServiceAccountKey,
  serviceAccountTokenProvider,
  GCS_READ_WRITE_SCOPE,
  type AccessTokenProvider,
  type FetchLike,
  type ServiceAccountKey,
} from './gcs-auth';
export {
  createPostgresAudioSweeper,
  createPostgresStorage,
  isTransientKey,
  PostgresStorageError,
  readSharedRxPdf,
  POSTGRES_SWEEPER_MAX_OBJECT_BYTES,
  StorageLimitError,
  POSTGRES_STORAGE_DEFAULT_MAX_CLINIC_AUDIO_BYTES,
  POSTGRES_STORAGE_DEFAULT_MAX_CLINIC_BYTES,
  POSTGRES_STORAGE_DEFAULT_PREFIX_MAX_OBJECT_BYTES,
  POSTGRES_STORAGE_DEFAULT_MAX_OBJECT_BYTES,
  POSTGRES_STORAGE_HARD_MAX_OBJECT_BYTES,
  type PostgresAudioSweeperOptions,
  type PostgresStorageOptions,
  type StorageLimitCode,
} from './postgres';
export {
  decryptObject,
  deriveStorageKey,
  encryptObject,
  generateStorageKey,
  StorageCryptoError,
  type StorageKey,
} from './postgres-crypto';
