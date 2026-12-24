import worker, { type Env } from './index';
import { withDatabaseBindings, type HyperdriveLike } from './env';

export {
  app,
  createApp,
  withRequestDb,
  withRequestDbs,
  type ApiEnv,
  type CreateAppOptions,
} from './index';
export { ClinicRealtimeHub } from './realtime-hub';
export type { Env, HyperdriveLike };

/** The deployed Worker: the API with its database addresses taken from Hyperdrive when bound. */
export default withDatabaseBindings<ExecutionContext>(worker);
