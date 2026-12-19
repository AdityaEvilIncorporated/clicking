export { createClinicAuth, type ClinicAuth, type CreateClinicAuthOptions } from './better-auth';
export {
  InMemoryTestOtpInbox,
  StubWhatsAppOtpProvider,
  TestEmailOtpProvider,
  UnconfiguredEmailOtpProvider,
  generateNumericOtp,
  type CapturedOtpEntry,
  type EmailOtpPayload,
  type EmailOtpProvider,
  type EmailOtpPurpose,
  type WhatsAppOtpPayload,
  type WhatsAppOtpProvider,
  type WhatsAppOtpResult,
} from './providers';
export {
  CompleteOnboardingSchema,
  LetterheadConfigSchema,
  OnboardingDoctorInputSchema,
  buildClinicSlug,
  completeClinicOnboarding,
  normalizeIndianPhone,
  type CompleteOnboardingInput,
  type LetterheadConfig,
  type OnboardingResult,
} from './onboarding';
export {
  AuthError,
  assertClinicRole,
  assertSuperAdmin,
  extractCookieValue,
  getAuthenticatedContext,
  getClinicBootstrapState,
  type AuthenticatedContext,
  type WorkspaceMembership,
} from './session';
