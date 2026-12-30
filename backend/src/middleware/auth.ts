import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { verifyToken, TokenPayload, shouldRenewToken, generateToken } from '../services/jwtService';

/** Response header carrying a renewed token (sliding session); the frontend stores it. */
export const REFRESHED_TOKEN_HEADER = 'X-Refreshed-Token';

export type AuthUserType = 'Admin' | 'Seller' | 'Customer' | 'Delivery';

// Extend Express Request to include user info
declare global {
  namespace Express {
    interface Request {
      user?: TokenPayload;
    }
  }
}

/**
 * Authenticate user by verifying JWT token
 */
export const authenticate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({
        success: false,
        code: 'TOKEN_MISSING',
        message: 'No token provided. Authorization header must be in format: Bearer <token>',
      });
      return;
    }

    const token = authHeader.substring(7); // Remove 'Bearer ' prefix

    try {
      const decoded = verifyToken(token);
      req.user = decoded;
      let resolvedTokenVersion: number | undefined;

      // Customer session validation:
      // If an authenticated customer token is presented, verify the customer record still exists in DB.
      // If deleted by Admin from the database, reject immediately with CUSTOMER_DELETED so the client
      // can gracefully clear session and redirect to Login instead of leaving a phantom session active.
      if (decoded.userType === 'Customer' && decoded.userId) {
        if (!mongoose.Types.ObjectId.isValid(decoded.userId)) {
          res.status(401).json({
            success: false,
            code: 'CUSTOMER_DELETED',
            message: 'Customer account is no longer available. Please log in again.',
          });
          return;
        }

        const Customer = (await import('../models/Customer')).default;
        const customer = await Customer.findById(decoded.userId).select('status tokenVersion').lean();
        if (!customer) {
          res.status(401).json({
            success: false,
            code: 'CUSTOMER_DELETED',
            message: 'Customer account is no longer available. Please log in again.',
          });
          return;
        }
        if (customer.status === 'Inactive') {
          res.status(403).json({
            success: false,
            code: 'CUSTOMER_INACTIVE',
            message: 'Your account has been deactivated. Please contact support.',
          });
          return;
        }
        resolvedTokenVersion = Number((customer as any).tokenVersion ?? 0);
        if (
          (typeof decoded.tokenVersion === 'number' && decoded.tokenVersion !== resolvedTokenVersion) ||
          (typeof decoded.tokenVersion !== 'number' && resolvedTokenVersion > 0)
        ) {
          res.status(401).json({
            success: false,
            code: 'TOKEN_INVALID',
            message: 'Session has been logged out. Please log in again.',
          });
          return;
        }
      }

      // Delivery partner session validation:
      // If an authenticated delivery partner token is presented, verify the delivery partner record still exists in DB.
      // If deleted by Admin from the database, reject immediately with DELIVERY_PARTNER_DELETED so the client
      // can gracefully clear session and redirect to Login instead of leaving a phantom session active.
      if (decoded.userType === 'Delivery' && decoded.userId) {
        if (!mongoose.Types.ObjectId.isValid(decoded.userId)) {
          res.status(401).json({
            success: false,
            code: 'DELIVERY_PARTNER_DELETED',
            message: 'Delivery partner account is no longer available. Please log in again.',
          });
          return;
        }

        const Delivery = (await import('../models/Delivery')).default;
        const delivery = await Delivery.findById(decoded.userId).select('tokenVersion').lean();
        if (!delivery) {
          res.status(401).json({
            success: false,
            code: 'DELIVERY_PARTNER_DELETED',
            message: 'Delivery partner account is no longer available. Please log in again.',
          });
          return;
        }
        resolvedTokenVersion = Number((delivery as any).tokenVersion ?? 0);
        if (typeof decoded.tokenVersion === 'number' && decoded.tokenVersion !== resolvedTokenVersion) {
          res.status(401).json({
            success: false,
            code: 'TOKEN_INVALID',
            message: 'Session has been logged out. Please log in again.',
          });
          return;
        }
      }

      // Seller session validation:
      // If an authenticated seller token is presented, verify the seller record still exists in DB.
      // If deleted by Admin or self-deleted, reject immediately with SELLER_DELETED so the client
      // can gracefully clear session and redirect to Login instead of leaving a phantom session active.
      if (decoded.userType === 'Seller' && decoded.userId) {
        if (!mongoose.Types.ObjectId.isValid(decoded.userId)) {
          res.status(401).json({
            success: false,
            code: 'SELLER_DELETED',
            message: 'Seller account is no longer available. Please log in again.',
          });
          return;
        }

        const Seller = (await import('../models/Seller')).default;
        const seller = await Seller.findById(decoded.userId).select('tokenVersion').lean();
        if (!seller) {
          res.status(401).json({
            success: false,
            code: 'SELLER_DELETED',
            message: 'Seller account is no longer available. Please log in again.',
          });
          return;
        }
        resolvedTokenVersion = Number((seller as any).tokenVersion ?? 0);
        if (typeof decoded.tokenVersion === 'number' && decoded.tokenVersion !== resolvedTokenVersion) {
          res.status(401).json({
            success: false,
            code: 'TOKEN_INVALID',
            message: 'Session has been logged out. Please log in again.',
          });
          return;
        }
      }

      // Admin session validation:
      if (decoded.userType === 'Admin' && decoded.userId) {
        if (!mongoose.Types.ObjectId.isValid(decoded.userId)) {
          res.status(401).json({
            success: false,
            code: 'ADMIN_DELETED',
            message: 'Admin account is no longer available. Please log in again.',
          });
          return;
        }

        const Admin = (await import('../models/Admin')).default;
        const admin = await Admin.findById(decoded.userId).select('role tokenVersion').lean();
        if (!admin) {
          res.status(401).json({
            success: false,
            code: 'ADMIN_DELETED',
            message: 'Admin account is no longer available. Please log in again.',
          });
          return;
        }
        resolvedTokenVersion = Number((admin as any).tokenVersion ?? 0);
        if (
          (typeof decoded.tokenVersion === 'number' && decoded.tokenVersion !== resolvedTokenVersion) ||
          (decoded.role && admin.role !== decoded.role)
        ) {
          res.status(401).json({
            success: false,
            code: 'TOKEN_INVALID',
            message: 'Session is no longer valid. Please log in again.',
          });
          return;
        }
      }

      // Sliding session for the customer / seller / delivery apps: a valid token older than a day
      // is replaced by a fresh one, so people who use the app are not logged out after a few days.
      if (shouldRenewToken(decoded)) {
        try {
          res.setHeader(
            REFRESHED_TOKEN_HEADER,
            generateToken(decoded.userId, decoded.userType, decoded.role, resolvedTokenVersion)
          );
        } catch (renewError: any) {
          console.error('Token renewal failed (request continues with the current token):', renewError?.message);
        }
      }

      next();
    } catch (error: any) {
      const errorMessage = error.message || 'Invalid or expired token';
      const normalizedMessage = errorMessage.toLowerCase();
      const code = normalizedMessage.includes('expired')
        ? 'TOKEN_EXPIRED'
        : 'TOKEN_INVALID';
      res.status(401).json({
        success: false,
        code,
        message: errorMessage,
      });
      return;
    }
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Authentication error',
      error: error.message,
    });
    return;
  }
};

/**
 * Authorize user by checking role (for Admin users)
 */
export const authorize = (...roles: string[]) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: 'Authentication required',
      });
      return;
    }

    if (!req.user.role || !roles.includes(req.user.role)) {
      res.status(403).json({
        success: false,
        message: 'Insufficient permissions. Required role: ' + roles.join(' or '),
      });
      return;
    }

    next();
  };
};

/**
 * Require specific user type(s)
 */
export const requireUserType = (...userTypes: AuthUserType[]) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: 'Authentication required',
      });
      return;
    }

    if (!userTypes.includes(req.user.userType)) {
      res.status(403).json({
        success: false,
        message: 'Access denied. Required user type: ' + userTypes.join(' or '),
      });
      return;
    }

    next();
  };
};

/**
 * Require approved/active user for operational routes.
 * Checks the LIVE database status (never trusting stale JWT payload).
 * 
 * - For Seller: requires status === 'Approved'
 * - For Delivery: requires status === 'Active'
 * - For Admin / Customer: allowed through
 */
export const requireApprovedUser = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: 'Authentication required',
      });
      return;
    }

    const { userId, userType } = req.user;

    if (userType === 'Seller') {
      const Seller = (await import('../models/Seller')).default;
      const seller = await Seller.findById(userId).select('status');

      if (!seller) {
        res.status(404).json({
          success: false,
          message: 'Seller account not found',
        });
        return;
      }

      if (seller.status === 'Pending') {
        res.status(403).json({
          success: false,
          code: 'ACCOUNT_PENDING_APPROVAL',
          message: 'Your seller account is pending admin approval.',
        });
        return;
      }

      if (seller.status === 'Rejected') {
        res.status(403).json({
          success: false,
          code: 'ACCOUNT_REJECTED',
          message: 'Your seller application has been rejected by the administrator.',
        });
        return;
      }

      if (seller.status !== 'Approved') {
        res.status(403).json({
          success: false,
          code: 'ACCOUNT_NOT_APPROVED',
          message: 'Your seller account is not approved for operations.',
        });
        return;
      }
    } else if (userType === 'Delivery') {
      const Delivery = (await import('../models/Delivery')).default;
      const delivery = await Delivery.findById(userId).select('status');

      if (!delivery) {
        res.status(401).json({
          success: false,
          code: 'DELIVERY_PARTNER_DELETED',
          message: 'Delivery partner account is no longer available. Please log in again.',
        });
        return;
      }

      if (delivery.status === 'Inactive') {
        res.status(403).json({
          success: false,
          code: 'ACCOUNT_PENDING_APPROVAL',
          message: 'Your delivery partner account is pending admin approval.',
        });
        return;
      }

      if (delivery.status !== 'Active') {
        res.status(403).json({
          success: false,
          code: 'ACCOUNT_NOT_APPROVED',
          message: 'Your delivery partner account is not active for operations.',
        });
        return;
      }
    }

    next();
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Error verifying account approval status',
      error: error.message,
    });
  }
};

/**
 * Composite middlewares for Seller and Delivery
 */
export const requireApprovedSeller = [authenticate, requireUserType('Seller'), requireApprovedUser];
export const requireApprovedDelivery = [authenticate, requireUserType('Delivery'), requireApprovedUser];

/**
 * Optional authentication: Attaches req.user if a valid Bearer token is present,
 * but allows the request to continue unauthenticated if no token or an invalid token is provided.
 */
export const optionalAuthenticate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.substring(7);
      try {
        const decoded = verifyToken(token);
        let isValidSession = true;
        let resolvedTokenVersion = decoded.tokenVersion;

        if (!decoded.userId || !mongoose.Types.ObjectId.isValid(decoded.userId)) {
          isValidSession = false;
        } else if (decoded.userType === 'Customer') {
          const Customer = (await import('../models/Customer')).default;
          const customer = await Customer.findById(decoded.userId).select('status tokenVersion').lean();
          resolvedTokenVersion = customer ? Number((customer as any).tokenVersion ?? 0) : undefined;
          if (
            !customer ||
            customer.status === 'Inactive' ||
            (typeof decoded.tokenVersion === 'number' && decoded.tokenVersion !== resolvedTokenVersion)
          ) {
            isValidSession = false;
          }
        } else if (decoded.userType === 'Delivery') {
          const Delivery = (await import('../models/Delivery')).default;
          const delivery = await Delivery.findById(decoded.userId).select('status tokenVersion').lean();
          resolvedTokenVersion = delivery ? Number((delivery as any).tokenVersion ?? 0) : undefined;
          if (
            !delivery ||
            (typeof decoded.tokenVersion === 'number' && decoded.tokenVersion !== resolvedTokenVersion)
          ) {
            isValidSession = false;
          }
        } else if (decoded.userType === 'Seller') {
          const Seller = (await import('../models/Seller')).default;
          const seller = await Seller.findById(decoded.userId).select('status tokenVersion').lean();
          resolvedTokenVersion = seller ? Number((seller as any).tokenVersion ?? 0) : undefined;
          if (
            !seller ||
            (typeof decoded.tokenVersion === 'number' && decoded.tokenVersion !== resolvedTokenVersion)
          ) {
            isValidSession = false;
          }
        } else if (decoded.userType === 'Admin') {
          const Admin = (await import('../models/Admin')).default;
          const admin = await Admin.findById(decoded.userId).select('role tokenVersion').lean();
          resolvedTokenVersion = admin ? Number((admin as any).tokenVersion ?? 0) : undefined;
          if (
            !admin ||
            (typeof decoded.tokenVersion === 'number' && decoded.tokenVersion !== resolvedTokenVersion) ||
            (decoded.role && admin.role !== decoded.role)
          ) {
            isValidSession = false;
          }
        }

        if (isValidSession) {
          req.user = decoded;
          if (shouldRenewToken(decoded)) {
            try {
              res.setHeader(
                REFRESHED_TOKEN_HEADER,
                generateToken(decoded.userId, decoded.userType, decoded.role, resolvedTokenVersion)
              );
            } catch {
              // keep the current token
            }
          }
        }
      } catch {
        // Ignore token errors for optional auth so legitimate guest requests continue
      }
    }
    next();
  } catch {
    next();
  }
};


