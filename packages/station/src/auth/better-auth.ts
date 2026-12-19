import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { emailOTP, twoFactor } from 'better-auth/plugins';
import {
  accounts,
  sessions,
  twoFactors,
  users,
  verifications,
  type Db,
} from '@clinic-os/db';
import {
  UnconfiguredEmailOtpProvider,
  type EmailOtpProvider,
} from './providers';

export interface CreateClinicAuthOptions {
  /** Drizzle handle connected as the `clinic_auth` role (`AUTH_DATABASE_URL`). */
  authDb: Db;
  /** Secret from `BETTER_AUTH_SECRET`. */
  secret: string;
  /** Public base URL from `BETTER_AUTH_URL` (e.g. http://127.0.0.1:8787). */
  baseURL: string;
  basePath?: string;
  trustedOrigins?: string[];
  emailOtpProvider?: EmailOtpProvider;
  disableRateLimit?: boolean;
}

const DEFAULT_FALLBACK_NAME = 'Clinic User';

export function createClinicAuth(options: CreateClinicAuthOptions) {
  const emailProvider = options.emailOtpProvider ?? new UnconfiguredEmailOtpProvider();

  return betterAuth({
    appName: 'Clinic OS',
    secret: options.secret,
    baseURL: options.baseURL,
    basePath: options.basePath ?? '/api/auth',
    trustedOrigins: options.trustedOrigins,
    database: drizzleAdapter(options.authDb, {
      provider: 'pg',
      usePlural: true,
      schema: {
        users,
        sessions,
        accounts,
        verifications,
        two_factors: twoFactors,
      },
    }),
    advanced: {
      database: {
        generateId: 'uuid',
      },
    },
    rateLimit: options.disableRateLimit ? { enabled: false } : undefined,
    emailAndPassword: {
      enabled: true,
    },
    user: {
      modelName: 'users',
      fields: {
        name: 'full_name',
        emailVerified: 'email_verified',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    session: {
      modelName: 'sessions',
      fields: {
        userId: 'user_id',
        expiresAt: 'expires_at',
        ipAddress: 'ip_address',
        userAgent: 'user_agent',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    account: {
      modelName: 'accounts',
      fields: {
        userId: 'user_id',
        accountId: 'account_id',
        providerId: 'provider_id',
        accessToken: 'access_token',
        refreshToken: 'refresh_token',
        idToken: 'id_token',
        accessTokenExpiresAt: 'access_token_expires_at',
        refreshTokenExpiresAt: 'refresh_token_expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    verification: {
      modelName: 'verifications',
      fields: {
        expiresAt: 'expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            const trimmedName = typeof user.name === 'string' ? user.name.trim() : '';
            const email = user.email.trim().toLowerCase();
            const fallbackName = email.split('@')[0]?.trim() || DEFAULT_FALLBACK_NAME;
            return {
              data: {
                ...user,
                email,
                name: trimmedName.length > 0 ? trimmedName : fallbackName,
              },
            };
          },
        },
      },
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 300,
        allowedAttempts: 5,
        overrideDefaultEmailVerification: true,
        async sendVerificationOTP({ email, otp, type }) {
          await emailProvider.sendOtp({
            email: email.trim().toLowerCase(),
            otp,
            type,
          });
        },
      }),
      twoFactor({
        issuer: 'Clinic OS',
        allowPasswordless: true,
        twoFactorTable: 'two_factors',
        schema: {
          user: {
            fields: {
              twoFactorEnabled: 'two_factor_enabled',
            },
          },
          twoFactor: {
            modelName: 'two_factors',
            fields: {
              userId: 'user_id',
              backupCodes: 'backup_codes',
              failedVerificationCount: 'failed_verification_count',
              lockedUntil: 'locked_until',
            },
          },
        },
      }),
    ],
  });
}

export type ClinicAuth = ReturnType<typeof createClinicAuth>;
