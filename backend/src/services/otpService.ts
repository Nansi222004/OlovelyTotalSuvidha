import axios from "axios";
import { randomInt } from "crypto";
import Otp from "../models/Otp";

const API_TIMEOUT = 30000;
const DEFAULT_TEST_OTP = "9999";

const DEFAULT_OTP_ACCOUNTS: Record<string, Set<string>> = {
  Seller: new Set(["6261583108"]),
  Customer: new Set(["8817469588"]),
  Delivery: new Set(["6260936629"]),
};

function isDefaultOtpMode(): boolean {
  return (
    process.env.NODE_ENV !== "production" &&
    String(process.env.USE_DEFAULT_OTP).trim().toLowerCase() === "true"
  );
}

function isAccountDefaultOtpEnabled(mobile?: string, userType?: UserType): boolean {
  if (process.env.NODE_ENV === "production") return false;
  if (isDefaultOtpMode()) return true;
  if (!mobile || !userType) return false;
  const mobile10 = normalizeMobileTo10(mobile);
  return Boolean(DEFAULT_OTP_ACCOUNTS[userType]?.has(mobile10));
}

function isSmsDebugEnabled(): boolean {
  return process.env.DEBUG_SMS === "true";
}

function getSmsApiUrl(): string | undefined {
  return process.env.SMS_INDIA_HUB_URL?.trim();
}

function sanitizeDebugData(
  data: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [
      key,
      /otp|msg|message|mobile|msisdn|password|api.?key|token|raw/i.test(key)
        ? "[REDACTED]"
        : value,
    ]),
  );
}

function debugLog(label: string, data: Record<string, unknown>): void {
  if (isSmsDebugEnabled()) {
    console.log(
      `[SMS DEBUG] ${label}`,
      JSON.stringify(sanitizeDebugData(data), null, 2),
    );
  }
}

function getSmsApiKey(): string | undefined {
  return process.env.SMS_INDIA_HUB_API_KEY?.trim();
}

/**
 * SMS India HUB `password` param:
 * - Prefer panel password when set (this account rejects API key as password)
 * - Else fall back to API key
 * Override with SMS_INDIA_HUB_AUTH=api_key to force API key as password.
 */
function getSmsAuthPassword(): string | undefined {
  if (process.env.SMS_INDIA_HUB_AUTH === "api_key") {
    return getSmsApiKey() || process.env.SMS_INDIA_HUB_PASSWORD?.trim();
  }
  return process.env.SMS_INDIA_HUB_PASSWORD?.trim() || getSmsApiKey();
}

function getSmsSenderId(): string | undefined {
  return process.env.SMS_INDIA_HUB_SENDER_ID?.trim();
}

function getSmsDltTemplateId(): string | undefined {
  return process.env.SMS_INDIA_HUB_DLT_TEMPLATE_ID?.trim();
}

function getSmsUsername(): string {
  return (
    process.env.SMS_INDIA_HUB_USERNAME?.trim() ||
    process.env.APP_NAME?.trim() ||
    "OLOVELY"
  );
}

function getDltTemplateText(): string | undefined {
  return (
    process.env.SMS_INDIA_HUB_DLT_TEMPLATE_TEXT?.trim() ||
    process.env.SMS_INDIA_HUB_TEMPLATE_TEXT?.trim() ||
    process.env.SMS_INDIA_HUB_OTP_TEMPLATE?.trim()
  );
}

function getOtpExpiryMinutes(): number {
  const configured = Number(process.env.OTP_EXPIRY_MINUTES);
  return Number.isInteger(configured) && configured > 0 ? configured : 10;
}

/**
 * Interface for OTP Response
 */
interface OtpResponse {
  success: boolean;
  sessionId?: string;
  message: string;
  /** Seconds before another OTP can be requested for this mobile (client shows a countdown). */
  retryAfterSeconds?: number;
  /** True when a recent OTP is still valid, so no new SMS was sent. */
  alreadySent?: boolean;
}

/**
 * Minimum gap between two OTP SMS to the same mobile and user type. A request inside the gap
 * gets the earlier (still valid) OTP's session back without a new SMS, so double taps, repeated
 * "Continue" and impatient "Resend" can no longer send 2–3 different codes.
 */
export function getOtpResendCooldownSeconds(): number {
  const configured = Number(process.env.OTP_RESEND_COOLDOWN_SECONDS);
  return Number.isFinite(configured) && configured >= 0 ? Math.floor(configured) : 30;
}

/** Sends in progress, per mobile + user type: concurrent requests share one send (one SMS). */
const inFlightOtpSends = new Map<string, Promise<OtpResponse>>();

/**
 * Wrap an OTP send with (1) in-flight de-duplication and (2) a per-mobile resend cooldown read
 * from the stored OTP. Default/test OTP mode sends no SMS, so it skips the cooldown.
 * Production runs one backend process (PM2 fork mode); the stored-OTP cooldown also covers
 * requests that arrive after the first send finished.
 */
async function guardOtpSend(
  mobile: string,
  userType: UserType,
  sessionIdFor: (mobile10: string) => string | undefined,
  send: () => Promise<OtpResponse>,
): Promise<OtpResponse> {
  const mobile10 = normalizeMobileTo10(mobile);
  const key = `${userType}:${mobile10}`;
  const pending = inFlightOtpSends.get(key);
  if (pending) return pending;

  const run = (async (): Promise<OtpResponse> => {
    const cooldown = getOtpResendCooldownSeconds();
    if (!isAccountDefaultOtpEnabled(mobile10, userType) && cooldown > 0 && mobile10.length === 10) {
      const recent: any = await Otp.findOne({ mobile: mobile10, userType, expiresAt: { $gt: new Date() } })
        .sort({ createdAt: -1 })
        .select("createdAt")
        .lean();
      const ageSeconds = recent?.createdAt ? (Date.now() - new Date(recent.createdAt).getTime()) / 1000 : Infinity;
      if (ageSeconds < cooldown) {
        const retryAfterSeconds = Math.max(1, Math.ceil(cooldown - ageSeconds));
        return {
          success: true,
          alreadySent: true,
          retryAfterSeconds,
          sessionId: sessionIdFor(mobile10),
          message: `OTP already sent. You can request a new one in ${retryAfterSeconds} seconds.`,
        };
      }
    }
    const result = await send();
    return { ...result, retryAfterSeconds: cooldown };
  })();

  inFlightOtpSends.set(key, run);
  try {
    return await run;
  } finally {
    inFlightOtpSends.delete(key);
  }
}

/**
 * SMS India HUB API Response Interface
 */
interface SmsIndiaHubResponse {
  ErrorCode?: string;
  ErrorMessage?: string;
  JobId?: string;
  MessageId?: string;
  MessageData?: Array<{
    Number: string;
    MessageId: string;
    Message: string;
  }>;
}

type UserType = "Customer" | "Delivery" | "Seller" | "Admin";

/**
 * Generate numeric OTP
 */
function generateOTP(length: number = 4): string {
  let otp = "";
  for (let i = 0; i < length; i++) {
    otp += randomInt(0, 10).toString();
  }
  return otp;
}

/**
 * Normalize mobile to 10 digits for DB storage (schema allows only 10 digits).
 * Strips non-digits and removes leading 91 if present.
 */
function normalizeMobileTo10(mobile: string): string {
  const digits = mobile.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) {
    return digits.slice(2);
  }
  if (digits.length === 10) {
    return digits;
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return digits.slice(1);
  }
  return digits;
}

/**
 * Normalize mobile number for SMS API per official docs:
 * "msisdn: Single mobile number or multiple... (10 digits or +91)"
 * Examples use 919898xxxxxx (91 + 10 digits, no plus sign). No spaces.
 */
function normalizeMobileNumber(mobile: string): string {
  const digitsOnly = String(mobile).replace(/\D/g, "");
  if (digitsOnly.length < 10) {
    throw new Error(
      `Invalid mobile number. Use 10-digit Indian number (e.g. 9755620716). Got: ${mobile}`,
    );
  }
  const last10 = digitsOnly.slice(-10);
  if (last10.startsWith("0")) {
    throw new Error(
      `Invalid mobile number. Use 10-digit Indian number (e.g. 9755620716). Got: ${mobile}`,
    );
  }
  return `91${last10}`;
}

/**
 * Build DLT-compliant message. Must match approved template exactly.
 * Template: Welcome to the ##var## powered by Appzeto.Your OTP for registration is ##var##.BGADEC
 */
function buildOtpMessage(otp: string, customTemplate?: string): string {
  const appName = (
    process.env.SMS_INDIA_HUB_OTP_APP_NAME?.trim() ||
    process.env.APP_NAME?.trim() ||
    getSmsUsername() ||
    "Olovely Total Suvidha"
  ).trim();
  const poweredBy = process.env.SMS_INDIA_HUB_POWERED_BY?.trim();
  if (!poweredBy) {
    throw new Error(
      "SMS India HUB configuration missing. Set SMS_INDIA_HUB_POWERED_BY for the approved DLT template.",
    );
  }
  const otpTrimmed = String(otp).trim().replace(/\s/g, "");
  const template =
    customTemplate ||
    getDltTemplateText() ||
    "Welcome to the {APP_NAME} powered by Appzeto. Your OTP for registration is {OTP}.";

  const dltValues = [appName, poweredBy, otpTrimmed];
  let dltValueIndex = 0;
  const rendered = template
    .replace(/##var##/gi, () => dltValues[dltValueIndex++] || "")
    .replace(/\{APP_NAME\}/g, appName)
    .replace(/\{POWERED_BY\}/g, poweredBy)
    .replace(/\{OTP\}/g, otpTrimmed)
    .trim();

  if (/##var##|\{APP_NAME\}|\{POWERED_BY\}|\{OTP\}/i.test(rendered)) {
    throw new Error("SMS India HUB template contains unresolved placeholders.");
  }

  return rendered;
}

/**
 * Parse and handle SMS India HUB API response.
 */
function handleSmsResponse(
  responseData: SmsIndiaHubResponse | string | null | undefined,
  httpStatus: number = 200,
): void {
  if (httpStatus < 200 || httpStatus >= 300) {
    const parsed =
      typeof responseData === "object" && responseData !== null
        ? responseData
        : null;
    const code = parsed?.ErrorCode ? String(parsed.ErrorCode) : "none";
    throw new Error(`SMS not accepted: HTTP ${httpStatus}, code ${code}`);
  }

  if (responseData == null) {
    throw new Error("Invalid SMS gateway response: empty body");
  }

  let parsedData: SmsIndiaHubResponse | string = responseData;
  if (typeof parsedData === "string") {
    const trimmed = parsedData.trim();
    try {
      const json = JSON.parse(trimmed);
      if (json && typeof json === "object") {
        parsedData = json as SmsIndiaHubResponse;
      }
    } catch {
      /* plain text means an error */
    }
  }

  if (typeof parsedData === "string") {
    const s = parsedData.trim();
    const failedMatch = s.match(/^Failed#\s*(.*)$/i);
    if (failedMatch) {
      const reason = (failedMatch[1] || s).trim();
      const reasonLower = reason.toLowerCase();
      if (reasonLower.includes("invalid login")) {
        throw new Error(
          "SMS India HUB: Invalid login. Use SMS_INDIA_HUB_API_KEY as API password (default), or set SMS_INDIA_HUB_AUTH=panel_password with SMS_INDIA_HUB_PASSWORD.",
        );
      }
      if (reasonLower.includes("sender")) {
        throw new Error(
          `SMS India HUB: Sender ID not valid (${reason}). Check SMS_INDIA_HUB_SENDER_ID.`,
        );
      }
      throw new Error(`SMS India HUB: ${reason}`);
    }
    if (s.toLowerCase().includes("invalid login")) {
      throw new Error(
        "SMS India HUB: Invalid login. Check SMS_INDIA_HUB_API_KEY / password.",
      );
    }
    throw new Error(
      `SMS India HUB: Unexpected response: ${s.substring(0, 120)}`,
    );
  }

  const errorCode = String(parsedData.ErrorCode || "");
  const errorMsg = parsedData.ErrorMessage || "";

  if (errorCode === "000") {
    return;
  }

  switch (errorCode) {
    case "001":
      throw new Error("SMS India HUB: Account details cannot be blank.");
    case "006":
      throw new Error(
        `SMS India HUB: Invalid DLT template (006): ${errorMsg || "template mismatch"}. Message must match approved template exactly.`,
      );
    case "007":
      throw new Error("SMS India HUB: Invalid username or password/API key.");
    case "015":
      throw new Error("SMS India HUB: Invalid Sender ID.");
    case "021":
      throw new Error("SMS India HUB: Insufficient credits.");
    case "024":
      throw new Error(
        `SMS India HUB: Invalid template or template mismatch (024): ${errorMsg}`,
      );
    default:
      throw new Error(
        `SMS not accepted: HTTP ${httpStatus}, code ${errorCode || "none"}${errorMsg ? ` (${errorMsg})` : ""}`,
      );
  }
}

/**
 * Send SMS via SMS India HUB — official pushsms.aspx:
 * user + password + msisdn + sid + msg + fl=0 + gwid=2 + DLT_TE_ID + EntityId
 */
async function sendSmsViaApi(mobile: string, message: string): Promise<void> {
  const username = getSmsUsername();
  const password = getSmsAuthPassword();
  const senderId = getSmsSenderId();
  const apiKey = getSmsApiKey();
  const baseUrl = getSmsApiUrl() || "https://cloud.smsindiahub.in";
  if (!username || !password || !senderId) {
    throw new Error(
      "SMS India HUB configuration missing. Set SMS_INDIA_HUB_USERNAME, SMS_INDIA_HUB_PASSWORD (or API_KEY), and SMS_INDIA_HUB_SENDER_ID.",
    );
  }

  const apiUrl = new URL("/vendorsms/pushsms.aspx", baseUrl).toString();
  const msisdn = normalizeMobileNumber(mobile);
  const last4 = msisdn.slice(-4);

  const buildParams = (auth: "password" | "APIKey"): Record<string, string> => {
    const params: Record<string, string> = {
      user: username,
      msisdn,
      sid: senderId,
      msg: message,
      fl: "0",
      gwid: process.env.SMS_INDIA_HUB_GWID?.trim() || "2",
    };
    if (auth === "APIKey") {
      params.APIKey = apiKey || password;
    } else {
      params.password = password;
    }

    const dltId = getSmsDltTemplateId();
    if (dltId && process.env.SMS_INDIA_HUB_SKIP_DLT_TE_ID !== "true") {
      params.templateid = dltId;
      params.DLT_TE_ID = dltId;
    }
    const entityId = process.env.SMS_INDIA_HUB_ENTITY_ID?.trim();
    if (entityId) {
      params.EntityId = entityId;
      params.entityid = entityId;
    }
    return params;
  };

  const doRequest = (params: Record<string, string>) =>
    axios.get<SmsIndiaHubResponse | string>(apiUrl, {
      params,
      timeout: API_TIMEOUT,
      validateStatus: () => true,
    });

  const preferApiKey =
    process.env.SMS_INDIA_HUB_USE_APIKEY === "true" ||
    process.env.SMS_INDIA_HUB_AUTH === "api_key";
  const initialAuth: "password" | "APIKey" =
    preferApiKey && apiKey ? "APIKey" : "password";

  let params = buildParams(initialAuth);

  debugLog("SMS India HUB request", {
    url: apiUrl,
    user: username,
    sid: senderId,
    msisdn,
    DLT_TE_ID: params.DLT_TE_ID || "(not set)",
    EntityId: params.EntityId || "(not set)",
    msg: message,
    auth: initialAuth,
  });

  let response = await doRequest(params);
  let data = response.data;

  const isHttpOk = response.status >= 200 && response.status < 300;
  const isInvalidLogin =
    isHttpOk &&
    ((typeof data === "string" &&
      (data.toLowerCase().includes("invalid login") ||
        data.startsWith("Failed#"))) ||
      (typeof data === "object" &&
        data &&
        String((data as SmsIndiaHubResponse).ErrorCode) === "007"));

  // Fallback to alternate auth method if invalid login
  if (isInvalidLogin) {
    const fallbackAuth = initialAuth === "APIKey" ? "password" : "APIKey";
    debugLog(`SMS India HUB retry with ${fallbackAuth}`, {});
    params = buildParams(fallbackAuth);
    response = await doRequest(params);
    data = response.data;
  }

  debugLog("SMS India HUB response", {
    status: response.status,
    raw: data,
  });

  // An HTML page (404 / 403 / maintenance) means the provider endpoint is down or has moved.
  if (typeof data === "string" && /^\s*<(!doctype|html)/i.test(data)) {
    console.error("[OTP] SMS provider returned HTML", {
      status: response.status,
      errorCode: "html",
      last4,
    });
    throw new Error(
      `SMS India HUB endpoint returned an HTML page (HTTP ${response.status}) instead of an API response.`,
    );
  }

  try {
    handleSmsResponse(data, response.status);
  } catch (err: any) {
    const errorCode =
      typeof data === "object" && data !== null && "ErrorCode" in data
        ? String((data as SmsIndiaHubResponse).ErrorCode || "none")
        : "none";
    console.error("[OTP] SMS provider rejected request", {
      status: response.status,
      errorCode,
      last4,
    });
    throw err;
  }
}

/** Shown to customers / sellers / riders when the SMS provider fails. Never expose provider details. */
export const OTP_SMS_UNAVAILABLE_MESSAGE =
  "We couldn't send the OTP right now. Our SMS service is temporarily unavailable — please try again in a few minutes.";

async function deliverOtp(mobile: string, otp: string): Promise<void> {
  const primaryMessage = buildOtpMessage(otp);
  debugLog("deliverOtp provider", {
    provider: "SMS_INDIA_HUB",
    msgPreview: primaryMessage.slice(0, 80),
  });

  try {
    await sendSmsViaApi(mobile, primaryMessage);
  } catch (err: any) {
    // Log only safe summary (status/code/last4 already logged in sendSmsViaApi; avoid dumping AxiosError config/URL).
    console.error("[OTP] SMS provider failed:", err?.message || "Unknown error");
    const friendly: any = new Error(OTP_SMS_UNAVAILABLE_MESSAGE);
    friendly.code = "OTP_SMS_UNAVAILABLE";
    friendly.cause = err;
    throw friendly;
  }
}

/**
 * Save OTP to database (mobile must be normalized to 10 digits for schema)
 */
async function saveOtpToDb(
  mobile: string,
  otp: string,
  userType: UserType,
): Promise<void> {
  const normalizedMobile = normalizeMobileTo10(mobile);
  if (normalizedMobile.length !== 10) {
    throw new Error(
      `Invalid mobile for DB: expected 10 digits, got ${normalizedMobile.length}`,
    );
  }

  await Otp.deleteMany({ mobile: normalizedMobile, userType });
  await Otp.create({
    mobile: normalizedMobile,
    otp: otp.trim(),
    userType,
    expiresAt: new Date(Date.now() + getOtpExpiryMinutes() * 60 * 1000),
  });
}

/**
 * Verify OTP from database
 */
async function verifyOtpFromDb(
  mobile: string,
  otp: string,
  userType: UserType,
): Promise<boolean> {
  const normalizedMobile = normalizeMobileTo10(mobile);

  const record = await Otp.findOne({
    mobile: normalizedMobile,
    userType,
    otp: otp.trim(),
  });

  if (!record) {
    const count = await Otp.countDocuments({
      mobile: normalizedMobile,
      userType,
    });
    console.error("OTP verification failed - record not found:", {
      mobile: normalizedMobile,
      userType,
      existingRecordsCount: count,
    });
    return false;
  }

  if (record.expiresAt < new Date()) {
    await Otp.deleteOne({ _id: record._id });
    console.error("OTP verification failed - expired:", {
      mobile: normalizedMobile,
      expiresAt: record.expiresAt,
      now: new Date(),
    });
    return false;
  }

  await Otp.deleteOne({ _id: record._id });
  return true;
}

function isDefaultOtpBypass(otp: string, mobile?: string, userType?: UserType): boolean {
  return (
    isAccountDefaultOtpEnabled(mobile, userType) &&
    String(otp).trim() === DEFAULT_TEST_OTP
  );
}

// ==========================================
// SMS OTP (Customer / Delivery)
// ==========================================

export async function sendSmsOtp(
  mobile: string,
  userType: "Customer" | "Delivery" = "Delivery",
): Promise<OtpResponse> {
  const mobileStr = String(mobile ?? "").trim();
  debugLog("sendSmsOtp called", {
    mobile: mobileStr,
    mobileLength: mobileStr.length,
    userType,
    isDefaultOtpMode: isDefaultOtpMode(),
  });

  return guardOtpSend(
    mobileStr,
    userType,
    (m10) => (isAccountDefaultOtpEnabled(m10, userType) ? "DEFAULT_OTP_SESSION_" + mobileStr : "OTP_SESSION_" + m10),
    () => sendSmsOtpNow(mobileStr, userType),
  );
}

async function sendSmsOtpNow(mobileStr: string, userType: "Customer" | "Delivery"): Promise<OtpResponse> {
  try {
    const defaultMode = isAccountDefaultOtpEnabled(mobileStr, userType);
    const otp = defaultMode ? DEFAULT_TEST_OTP : generateOTP(4);

    if (defaultMode) {
      await saveOtpToDb(mobileStr, otp, userType);
      return {
        success: true,
        sessionId: "DEFAULT_OTP_SESSION_" + mobileStr,
        message: "OTP sent successfully",
      };
    }

    // Real mode - deliver via configured provider; rollback saved OTP if send fails
    const normalizedMobile10 = normalizeMobileTo10(mobileStr);
    await saveOtpToDb(mobileStr, otp, userType);
    debugLog("Real OTP generated", { mobile: mobileStr, otp });
    try {
      await deliverOtp(mobileStr, otp);
    } catch (sendErr) {
      await Otp.deleteMany({ mobile: normalizedMobile10, userType });
      throw sendErr;
    }

    return {
      success: true,
      sessionId: "OTP_SESSION_" + normalizedMobile10,
      message: "OTP sent successfully",
    };
  } catch (error: any) {
    const errorMessage =
      error.message || "Failed to send OTP. Please try again.";
    console.error("SMS OTP Error (sendSmsOtp):", {
      error: errorMessage,
      mobile: "[REDACTED]",
      userType,
    });
    throw new Error(errorMessage);
  }
}

export async function verifySmsOtp(
  sessionId: string,
  otpInput: string,
  mobile?: string,
  userType: "Customer" | "Delivery" = "Delivery",
): Promise<boolean> {
  let targetMobile = mobile;
  if (!targetMobile && sessionId) {
    if (sessionId.startsWith("DB_VERIFIED_")) {
      targetMobile = sessionId.replace("DB_VERIFIED_", "");
    } else if (sessionId.startsWith("DEFAULT_OTP_SESSION_")) {
      targetMobile = sessionId.replace("DEFAULT_OTP_SESSION_", "");
    } else if (sessionId.startsWith("OTP_SESSION_")) {
      targetMobile = sessionId.replace("OTP_SESSION_", "");
    }
  }

  if (isDefaultOtpBypass(otpInput, targetMobile, userType)) {
    return true;
  }

  // Normalize OTP input (remove spaces, ensure it's a string)
  const normalizedOtp = String(otpInput).trim().replace(/\s/g, "");

  if (!normalizedOtp || normalizedOtp.length !== 4) {
    console.error("OTP verification failed - invalid OTP format:", {
      otpInput: "[REDACTED]",
      normalizedOtp: "[REDACTED]",
      length: normalizedOtp.length,
    });
    return false;
  }

  if (!targetMobile) {
    console.error("OTP verification failed - no mobile number:", {
      sessionId,
      mobile: "[REDACTED]",
      userType,
    });
    return false;
  }

  const normalizedMobile = normalizeMobileTo10(targetMobile);

  if (normalizedMobile.length !== 10) {
    console.error("OTP verification failed - invalid mobile format:", {
      original: targetMobile,
      normalized: normalizedMobile,
      length: normalizedMobile.length,
    });
    return false;
  }

  return verifyOtpFromDb(normalizedMobile, normalizedOtp, userType);
}

// ==========================================
// SMS OTP (Seller / Admin)
// ==========================================

export async function sendOTP(
  mobile: string,
  userType: "Seller" | "Admin" | "Customer" | "Delivery",
  _isLogin: boolean = true,
): Promise<OtpResponse> {
  return guardOtpSend(mobile, userType, () => undefined, () => sendOtpNow(mobile, userType));
}

async function sendOtpNow(mobile: string, userType: "Seller" | "Admin" | "Customer" | "Delivery"): Promise<OtpResponse> {
  try {
    const defaultMode = isAccountDefaultOtpEnabled(mobile, userType);
    const otp = defaultMode ? DEFAULT_TEST_OTP : generateOTP(4);

    if (defaultMode) {
      await saveOtpToDb(mobile, otp, userType);
      return {
        success: true,
        message: "OTP sent successfully",
      };
    }

    // Real mode - deliver via configured provider; rollback saved OTP if send fails
    const normalizedMobile10 = normalizeMobileTo10(mobile);
    await saveOtpToDb(mobile, otp, userType);
    try {
      await deliverOtp(mobile, otp);
    } catch (sendErr) {
      await Otp.deleteMany({ mobile: normalizedMobile10, userType });
      throw sendErr;
    }

    return {
      success: true,
      message: "OTP sent successfully",
    };
  } catch (error: any) {
    const errorMessage =
      error.message || "Failed to send OTP. Please try again.";
    console.error("SMS OTP Error (sendOTP):", {
      error: errorMessage,
      mobile: "[REDACTED]",
      userType,
    });
    throw new Error(errorMessage);
  }
}

export async function verifyOTP(
  mobile: string,
  otpInput: string,
  userType: "Seller" | "Admin" | "Customer" | "Delivery",
): Promise<boolean> {
  if (isDefaultOtpBypass(otpInput, mobile, userType)) {
    return true;
  }

  // Normalize OTP input (remove spaces, ensure it's a string)
  const normalizedOtp = String(otpInput).trim().replace(/\s/g, "");

  if (!normalizedOtp || normalizedOtp.length !== 4) {
    console.error("OTP verification failed - invalid OTP format:", {
      otpInput: "[REDACTED]",
      normalizedOtp: "[REDACTED]",
      length: normalizedOtp.length,
    });
    return false;
  }

  const normalizedMobile = normalizeMobileTo10(mobile);

  if (normalizedMobile.length !== 10) {
    console.error("OTP verification failed - invalid mobile format:", {
      original: mobile,
      normalized: normalizedMobile,
      length: normalizedMobile.length,
    });
    return false;
  }

  return verifyOtpFromDb(normalizedMobile, normalizedOtp, userType);
}
