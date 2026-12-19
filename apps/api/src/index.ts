import { createApiApp } from './auth-routes';

export { createApiApp, resolveRuntimeFromEnv, type ApiRuntime, type CreateApiAppOptions } from './auth-routes';

export const app = createApiApp();

export default app;
