/**
 * Isolated verification for Step 6 (Cloudflare Worker SMS relay config & error handling).
 * Stubs Otp Mongoose methods and axios.get so no DB or real SMS is touched.
 */
import assert from "node:assert/strict";
import axios from "axios";
import Otp from "../models/Otp";
import { sendSmsOtp, OTP_SMS_UNAVAILABLE_MESSAGE } from "../services/otpService";

process.env.NODE_ENV = "test";
process.env.USE_DEFAULT_OTP = "false";
process.env.OTP_RESEND_COOLDOWN_SECONDS = "0";
process.env.SMS_INDIA_HUB_USERNAME = "test-user";
process.env.SMS_INDIA_HUB_PASSWORD = "test-pass";
process.env.SMS_INDIA_HUB_API_KEY = "test-key";
process.env.SMS_INDIA_HUB_SENDER_ID = "TESTID";
process.env.SMS_INDIA_HUB_POWERED_BY = "Test";

// Stub Otp persistence
(Otp as any).deleteMany = async () => ({ deletedCount: 0 });
(Otp as any).create = async (doc: any) => doc;
(Otp as any).findOne = () => ({
  sort: () => ({
    select: () => ({
      lean: async () => null,
    }),
  }),
});

type CapturedCall = { url: string; config: any };
let calls: CapturedCall[] = [];
let nextHandler: (url: string, config: any) => Promise<any>;

(axios as any).get = async (url: string, config: any) => {
  calls.push({ url, config });
  return nextHandler(url, config);
};

async function run() {
  // 1. Configured Worker URL + 10-digit number starting with 91
  process.env.SMS_INDIA_HUB_URL = "https://sms-relay.client-name.workers.dev";
  calls = [];
  nextHandler = async () => ({
    status: 200,
    data: { ErrorCode: "000", ErrorMessage: "Done" },
  });
  const r1 = await sendSmsOtp("9123456789", "Customer");
  assert.equal(r1.success, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://sms-relay.client-name.workers.dev/vendorsms/pushsms.aspx");
  assert.equal(calls[0].config.params.msisdn, "919123456789");
  assert.ok(calls[0].config.timeout >= 15000, "timeout must be >= 15000ms");

  // 2. Missing SMS_INDIA_HUB_URL falls back to https://cloud.smsindiahub.in + +91 number
  delete process.env.SMS_INDIA_HUB_URL;
  calls = [];
  const r2 = await sendSmsOtp("+919123456789", "Customer");
  assert.equal(r2.success, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://cloud.smsindiahub.in/vendorsms/pushsms.aspx");
  assert.equal(calls[0].config.params.msisdn, "919123456789");

  // 3. ErrorCode 006 fails
  calls = [];
  nextHandler = async () => ({ status: 200, data: { ErrorCode: "006", ErrorMessage: "Invalid template" } });
  await assert.rejects(() => sendSmsOtp("9876543210", "Customer"), { message: OTP_SMS_UNAVAILABLE_MESSAGE });
  assert.equal(calls.length, 1);

  // 4. ErrorMessage "Done" without ErrorCode "000" fails
  calls = [];
  nextHandler = async () => ({ status: 200, data: { ErrorMessage: "Done", JobId: "123" } });
  await assert.rejects(() => sendSmsOtp("9876543210", "Customer"), { message: OTP_SMS_UNAVAILABLE_MESSAGE });
  assert.equal(calls.length, 1);

  // 5. Plain text Failed# fails
  calls = [];
  nextHandler = async () => ({ status: 200, data: "Failed#Parameter Missing" });
  await assert.rejects(() => sendSmsOtp("9876543210", "Customer"), { message: OTP_SMS_UNAVAILABLE_MESSAGE });

  // 6. HTTP 403 Forbidden fails without retry
  calls = [];
  nextHandler = async () => ({ status: 403, data: "Forbidden: 1.2.3.4" });
  await assert.rejects(() => sendSmsOtp("9876543210", "Customer"), { message: OTP_SMS_UNAVAILABLE_MESSAGE });
  assert.equal(calls.length, 1);

  // 7. HTTP 502 fails without retry
  calls = [];
  nextHandler = async () => ({ status: 502, data: "Relay could not reach SMS India Hub" });
  await assert.rejects(() => sendSmsOtp("9876543210", "Customer"), { message: OTP_SMS_UNAVAILABLE_MESSAGE });
  assert.equal(calls.length, 1);

  // 8. Timeout fails without retry
  calls = [];
  nextHandler = async () => {
    const err: any = new Error("timeout of 30000ms exceeded");
    err.code = "ECONNABORTED";
    throw err;
  };
  await assert.rejects(() => sendSmsOtp("9876543210", "Customer"), { message: OTP_SMS_UNAVAILABLE_MESSAGE });
  assert.equal(calls.length, 1);

  console.log("PASS  All 8 Step 6 SMS relay & error-handling checks passed.");
}

run().catch((err) => {
  console.error("FAIL", err);
  process.exit(1);
});
