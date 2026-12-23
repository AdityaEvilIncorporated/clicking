// packages/station/observability: the safe logger and the API's error boundary (T-080).
export { isRouteTemplate, safeFields, safeLog, type LogLevel, type SafeLogFields } from './logger';
export {
  classifyError,
  createSupportRef,
  handleUnexpectedError,
  safeErrors,
  SUPPORT_REF_HEADER,
} from './errors';
