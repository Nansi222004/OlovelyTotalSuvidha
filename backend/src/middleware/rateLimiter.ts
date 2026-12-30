import rateLimit from 'express-rate-limit';
import { Request, Response, NextFunction, RequestHandler } from 'express';

/**
 * OTP / login abuse limits, keyed by MOBILE NUMBER (or admin email), never by IP:
 * behind the reverse proxy every request can share one IP, and Indian mobile networks put many
 * customers behind the same carrier IP, so an IP limit would lock out unrelated users.
 * Requests without a mobile/email are not limited here (the controllers reject them anyway).
 *
 * The everyday "OTP sent 2–3 times" case is handled by the per-mobile resend cooldown in
 * otpService (no new SMS inside the cooldown); these limits are only a safety net against abuse
 * and SMS-cost attacks. Limits can be tuned with env vars without a code change.
 */
const WINDOW_MS = 15 * 60 * 1000;

const envInt = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v > 0 ? v : fallback;
};

const identityOf = (req: Request): string => {
  const body: any = req.body || {};
  const mobile = String(body.mobile ?? body.phone ?? '').replace(/\D/g, '').slice(-10);
  if (mobile.length === 10) return `m:${mobile}`;
  const email = String(body.email ?? '').trim().toLowerCase();
  return email ? `e:${email}` : '';
};

const buildLimiter = (kind: 'otp' | 'login', max: number, message: string): RequestHandler =>
  rateLimit({
    windowMs: WINDOW_MS,
    limit: max,
    standardHeaders: true,
    legacyHeaders: false,
    // Keyed by mobile/email only (see above), so the IP / X-Forwarded-For checks do not apply.
    validate: false,
    skip: (req) => req.method === 'OPTIONS' || process.env.NODE_ENV === 'test' || !identityOf(req),
    // Separate buckets per route and user type (customer / seller / delivery / admin).
    keyGenerator: (req) => `${kind}:${req.baseUrl}${req.path}:${identityOf(req)}`,
    handler: (_req: Request, res: Response, _next: NextFunction, options: any) => {
      const retryAfterSeconds = Math.ceil((options?.windowMs || WINDOW_MS) / 1000);
      res.status(429).json({
        success: false,
        code: kind === 'otp' ? 'OTP_RATE_LIMITED' : 'LOGIN_RATE_LIMITED',
        message,
        retryAfterSeconds,
      });
    },
  });

/** Send-OTP: at most OTP_RATE_LIMIT_MAX (default 8) requests per mobile per 15 minutes. */
export const otpRateLimiter = buildLimiter(
  'otp',
  envInt('OTP_RATE_LIMIT_MAX', 8),
  'Too many OTP requests for this number. Please try again after 15 minutes.',
);

/** Verify-OTP / login: at most LOGIN_RATE_LIMIT_MAX (default 10) attempts per mobile per 15 minutes. */
export const loginRateLimiter = buildLimiter(
  'login',
  envInt('LOGIN_RATE_LIMIT_MAX', 10),
  'Too many login attempts for this number. Please try again after 15 minutes.',
);

/** General API safety-net limiter (300 req/min/IP; skips webhooks and health checks). */
export const apiRateLimiter: RequestHandler = rateLimit({
  windowMs: 60 * 1000,
  limit: envInt('API_RATE_LIMIT_MAX', 300),
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) =>
    req.method === 'OPTIONS' ||
    process.env.NODE_ENV === 'test' ||
    req.originalUrl.includes('/webhook') ||
    req.path === '/health',
  handler: (_req: Request, res: Response) => {
    res.status(429).json({
      success: false,
      code: 'RATE_LIMITED',
      message: 'Too many requests. Please slow down and try again shortly.',
    });
  },
});
