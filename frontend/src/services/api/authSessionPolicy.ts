const TERMINAL_CUSTOMER_AUTH_CODES = new Set([
  "CUSTOMER_DELETED",
  "TOKEN_EXPIRED",
  "TOKEN_INVALID",
]);

/** Only backend-authenticated terminal failures are allowed to destroy a session. */
export const shouldTerminateCustomerSession = (
  status: number | undefined,
  code: string | undefined
): boolean => status === 401 && !!code && TERMINAL_CUSTOMER_AUTH_CODES.has(code);

const TERMINAL_APP_AUTH_CODES = new Set([
  "TOKEN_EXPIRED",
  "TOKEN_INVALID",
  "SELLER_DELETED",
  "DELIVERY_PARTNER_DELETED",
]);

/**
 * Seller / delivery apps: same rule as the customer app. Only an expired/invalid token or a
 * deleted account ends the session; any other 401 (a background or optional request) must not
 * log the partner out and send them back to the OTP screen.
 */
export const shouldTerminatePartnerSession = (
  status: number | undefined,
  code: string | undefined
): boolean => status === 401 && !!code && TERMINAL_APP_AUTH_CODES.has(code);

