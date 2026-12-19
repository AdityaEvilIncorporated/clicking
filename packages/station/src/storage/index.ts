// packages/station/storage: object storage port + adapters (T-015, D-018).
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
