import jwt from 'jsonwebtoken';
import { UserType } from '../models/Otp';

export interface TokenPayload {
  userId: string;
  userType: UserType;
  role?: string;
  tokenVersion?: number;
  /** Issued-at (seconds), set by jsonwebtoken. */
  iat?: number;
  exp?: number;
}

const getJwtSecret = (): string => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET environment variable is not defined in backend configuration');
  }
  return secret;
};
/**
 * Token lifetime. Customer, seller and delivery apps keep the user signed in like a normal
 * mobile app: a long-lived token (JWT_APP_EXPIRES_IN, default 30 days) that is renewed while the
 * app is in use (see shouldRenewToken / auth middleware), so an active user is never asked for
 * an OTP again. Admin keeps the shorter JWT_EXPIRES_IN (default 7 days).
 */
const getExpiresIn = (userType?: UserType) =>
  userType && userType !== 'Admin'
    ? process.env.JWT_APP_EXPIRES_IN || '365d'
    : process.env.JWT_EXPIRES_IN || '7d';

/** Renew an app token once it is older than this (JWT_RENEW_AFTER_HOURS, default 24 h). */
const renewAfterSeconds = () => {
  const h = Number(process.env.JWT_RENEW_AFTER_HOURS);
  return (Number.isFinite(h) && h > 0 ? h : 24) * 3600;
};

/**
 * Sliding session: true when a valid customer / seller / delivery token is old enough to be
 * swapped for a fresh one. Admin tokens are never renewed this way.
 */
export function shouldRenewToken(decoded: TokenPayload, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  if (!decoded?.userId || !decoded.userType || decoded.userType === 'Admin') return false;
  if (!decoded.iat) return true; // very old tokens without iat
  return nowSeconds - decoded.iat >= renewAfterSeconds();
}

/**
 * Generate JWT token for authenticated user
 */
export function generateToken(
  userId: string,
  userType: UserType,
  role?: string,
  tokenVersion?: number
): string {
  const payload: TokenPayload = {
    userId,
    userType,
    ...(role && { role }),
    ...(typeof tokenVersion === 'number' && { tokenVersion }),
  };

  return jwt.sign(payload, getJwtSecret(), {
    expiresIn: getExpiresIn(userType),
  } as jwt.SignOptions);
}

/**
 * Verify and decode JWT token
 */
export function verifyToken(token: string): TokenPayload {
  try {
    const decoded = jwt.verify(token, getJwtSecret()) as TokenPayload;
    return decoded;
  } catch (error: any) {
    console.error('JWT verify error:', error.message);
    if (error.name === 'TokenExpiredError') {
      throw new Error('Token has expired');
    }
    if (error.name === 'JsonWebTokenError') {
      throw new Error('Invalid token');
    }
    throw new Error(`Token verification failed: ${error.message}`);
  }
}


