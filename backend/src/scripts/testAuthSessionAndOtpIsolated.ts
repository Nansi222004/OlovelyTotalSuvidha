/**
 * Login session renewal + duplicate-OTP protection. Fully isolated.
 *
 * NEVER reads MONGODB_URI/MONGO_URI (in-memory MongoDB) and NEVER contacts the SMS provider:
 * axios.get is stubbed and the SMS settings point at a fake .test host.
 *
 * Run: npm run test:auth-session-otp
 */
import mongoose from "mongoose";
import axios from "axios";
import jwt from "jsonwebtoken";
import { MongoMemoryReplSet } from "mongodb-memory-server";

delete process.env.MONGODB_URI;
delete process.env.MONGO_URI;
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "test-only-secret";
delete process.env.JWT_EXPIRES_IN;
delete process.env.JWT_APP_EXPIRES_IN;
delete process.env.JWT_RENEW_AFTER_HOURS;
delete process.env.OTP_RESEND_COOLDOWN_SECONDS;
process.env.USE_DEFAULT_OTP = "false";
process.env.SMS_INDIA_HUB_URL = "https://sms.invalid.test/pushsms";
process.env.SMS_INDIA_HUB_USERNAME = "test-user";
process.env.SMS_INDIA_HUB_PASSWORD = "test-pass";
process.env.SMS_INDIA_HUB_API_KEY = "test-key";
process.env.SMS_INDIA_HUB_SENDER_ID = "TESTID";
process.env.SMS_INDIA_HUB_POWERED_BY = "Test";

// Stub the SMS gateway: count sends, answer "Done" after a short delay (like a slow gateway)
let smsCalls = 0;
(axios as any).get = async () => {
  smsCalls++;
  await new Promise((r) => setTimeout(r, 150));
  return { status: 200, data: { ErrorCode: "000", ErrorMessage: "Done", JobId: `J${smsCalls}` } };
};

import Otp from "../models/Otp";
import Customer from "../models/Customer";
import Admin from "../models/Admin";
import { sendSmsOtp, sendOTP, verifySmsOtp } from "../services/otpService";
import { generateToken, shouldRenewToken, verifyToken } from "../services/jwtService";
import { authenticate, requireUserType, REFRESHED_TOKEN_HEADER } from "../middleware/auth";
import { otpRateLimiter } from "../middleware/rateLimiter";
import { shouldTerminatePartnerSession, shouldTerminateCustomerSession } from "../../../frontend/src/services/api/authSessionPolicy";

type Result = { name: string; pass: boolean; detail: string };
const results: Result[] = [];
async function check(name: string, fn: () => Promise<string | void>) {
  try {
    results.push({ name, pass: true, detail: (await fn()) || "" });
  } catch (e: any) {
    results.push({ name, pass: false, detail: (process.env.AUDIT_DEBUG ? e?.stack : e?.message) || String(e) });
  }
}
const expectTrue = (label: string, v: any) => {
  if (!v) throw new Error(label);
};
const expectEq = (label: string, a: any, b: any) => {
  if (a !== b) throw new Error(`${label}: expected ${b}, got ${a}`);
};

const mockRes = () => {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: null,
    setHeader(k: string, v: string) { this.headers[k.toLowerCase()] = v; },
    getHeader(k: string) { return this.headers[k.toLowerCase()]; },
    set(k: any, v?: any) { if (typeof k === "string") this.headers[k.toLowerCase()] = v; return this; },
    header(k: string, v: string) { this.headers[k.toLowerCase()] = v; return this; },
    append() { return this; },
    status(c: number) { this.statusCode = c; return this; },
    json(p: any) { this.body = p; return this; },
    send(p: any) { this.body = p; return this; },
    end() { return this; },
  };
  return res;
};
const runAuth = async (token: string) => {
  const req: any = { headers: { authorization: `Bearer ${token}` } };
  const res = mockRes();
  let nextCalled = false;
  await authenticate(req, res, () => { nextCalled = true; });
  return { res, nextCalled, req };
};
const oldToken = (payload: Record<string, any>, ageSeconds: number, ttlSeconds: number) => {
  const iat = Math.floor(Date.now() / 1000) - ageSeconds;
  return jwt.sign({ ...payload, iat, exp: iat + ttlSeconds }, process.env.JWT_SECRET!);
};

async function main() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replSet.getUri());
  try {
    await Otp.createCollection();

    // ── Duplicate OTP protection ─────────────────────────────────────────────
    await check("3 simultaneous taps on Continue (customer) → exactly 1 SMS, same session", async () => {
      smsCalls = 0;
      const rs = await Promise.all([1, 2, 3].map(() => sendSmsOtp("9876500001", "Customer")));
      expectEq("SMS sent", smsCalls, 1);
      expectTrue("all succeed", rs.every((r) => r.success));
      expectTrue("same session id", new Set(rs.map((r) => r.sessionId)).size === 1);
      expectEq("stored OTPs", await Otp.countDocuments({ mobile: "9876500001", userType: "Customer" }), 1);
      expectEq("cooldown returned", rs[0].retryAfterSeconds, 30);
    });

    await check("Resend within 30 s → no new SMS, earlier OTP still works", async () => {
      smsCalls = 0;
      const stored: any = await Otp.findOne({ mobile: "9876500001", userType: "Customer" }).lean();
      const r = await sendSmsOtp("9876500001", "Customer");
      expectEq("SMS sent", smsCalls, 0);
      expectTrue("alreadySent", r.alreadySent === true);
      expectTrue(`retryAfterSeconds 1..30 (${r.retryAfterSeconds})`, r.retryAfterSeconds! >= 1 && r.retryAfterSeconds! <= 30);
      expectTrue("session id kept", r.sessionId === "OTP_SESSION_9876500001");
      expectTrue("first OTP verifies", await verifySmsOtp(r.sessionId!, stored.otp, "9876500001", "Customer"));
    });

    await check("Resend after the cooldown → a new SMS with a new code", async () => {
      smsCalls = 0;
      await sendSmsOtp("9876500002", "Delivery");
      // createdAt is immutable through Mongoose: backdate it directly (simulates 31 s passing)
      await Otp.collection.updateMany({ mobile: "9876500002" }, { $set: { createdAt: new Date(Date.now() - 31_000) } });
      const r = await sendSmsOtp("9876500002", "Delivery");
      expectEq("SMS sent (first + resend)", smsCalls, 2);
      expectTrue("not alreadySent", !r.alreadySent);
      expectEq("one stored OTP", await Otp.countDocuments({ mobile: "9876500002", userType: "Delivery" }), 1);
    });

    await check("Seller OTP: double tap → 1 SMS; other numbers / apps are independent", async () => {
      smsCalls = 0;
      await Promise.all([sendOTP("9876500003", "Seller"), sendOTP("9876500003", "Seller")]);
      expectEq("seller SMS", smsCalls, 1);
      await sendSmsOtp("9876500003", "Customer"); // same number, customer app
      await sendOTP("9876500004", "Seller");
      expectEq("SMS for other app / number", smsCalls, 3);
    });

    await check("Failed SMS send → no cooldown, retry sends again", async () => {
      smsCalls = 0;
      const realGet = (axios as any).get;
      (axios as any).get = async () => { smsCalls++; return { status: 200, data: "Failed# Insufficient credits" }; };
      let failed = false;
      try { await sendSmsOtp("9876500005", "Customer"); } catch { failed = true; }
      (axios as any).get = realGet;
      expectTrue("first send fails", failed);
      const r = await sendSmsOtp("9876500005", "Customer");
      expectTrue("retry succeeds with a new SMS", r.success && !r.alreadySent);
      // Failed# makes the gateway client retry once with the other auth method (2 calls), then 1 for the retry
      expectEq("SMS attempts", smsCalls, 3);
    });

    await check("Test (default OTP) mode → no cooldown and no SMS", async () => {
      smsCalls = 0;
      process.env.USE_DEFAULT_OTP = "true";
      const a = await sendSmsOtp("9876500006", "Customer");
      const b = await sendSmsOtp("9876500006", "Customer");
      process.env.USE_DEFAULT_OTP = "false";
      expectTrue("both plain successes", a.success && b.success && !b.alreadySent);
      expectEq("SMS", smsCalls, 0);
    });

    await check("Rate limit safety net: 9th send-OTP for one number in 15 min → 429; other number OK", async () => {
      process.env.NODE_ENV = "development"; // limiter is skipped in test mode
      const hit = async (mobile: string) => {
        const req: any = { method: "POST", body: { mobile }, baseUrl: "/api/v1/auth/customer", path: "/send-sms-otp", headers: {}, ip: "10.0.0.1", app: { get: () => false } };
        const res = mockRes();
        let passed = false;
        await new Promise<void>((resolve) => {
          const done = () => resolve();
          const origJson = res.json.bind(res);
          res.json = (p: any) => { origJson(p); done(); return res; };
          (otpRateLimiter as any)(req, res, () => { passed = true; done(); });
        });
        return { passed, res };
      };
      for (let i = 0; i < 8; i++) expectTrue(`request ${i + 1} allowed`, (await hit("9876500007")).passed);
      const ninth = await hit("9876500007");
      process.env.NODE_ENV = "test";
      expectTrue("9th blocked", !ninth.passed);
      expectEq("status", ninth.res.statusCode, 429);
      expectEq("code", ninth.res.body?.code, "OTP_RATE_LIMITED");
      process.env.NODE_ENV = "development";
      const other = await hit("9876500008");
      process.env.NODE_ENV = "test";
      expectTrue("other number allowed", other.passed);
    });

    // ── Sessions ─────────────────────────────────────────────────────────────
    await check("Token lifetime: customer / seller / delivery 365 days, admin 7 days", async () => {
      const days = (t: string) => {
        const d: any = jwt.decode(t);
        return Math.round((d.exp - d.iat) / 86400);
      };
      const id = new mongoose.Types.ObjectId().toString();
      expectEq("customer", days(generateToken(id, "Customer")), 365);
      expectEq("seller", days(generateToken(id, "Seller")), 365);
      expectEq("delivery", days(generateToken(id, "Delivery")), 365);
      expectEq("admin", days(generateToken(id, "Admin", "Admin")), 7);
    });

    await check("Renewal rule: app tokens older than 24 h renew, fresh ones and admin never", async () => {
      const now = Math.floor(Date.now() / 1000);
      expectTrue("25 h old customer", shouldRenewToken({ userId: "x", userType: "Customer", iat: now - 25 * 3600 }, now));
      expectTrue("1 h old customer", !shouldRenewToken({ userId: "x", userType: "Customer", iat: now - 3600 }, now));
      expectTrue("old admin", !shouldRenewToken({ userId: "x", userType: "Admin", iat: now - 9 * 86400 }, now));
    });

    await check("Customer using the app on day 6 of an old 7-day token gets a fresh 30-day token", async () => {
      const cust = await Customer.create({ name: "C", email: `c${Date.now()}@t.test`, phone: "9876500010", walletAmount: 0 });
      const token = oldToken({ userId: String(cust._id), userType: "Customer" }, 6 * 86400, 7 * 86400);
      const { res, nextCalled } = await runAuth(token);
      expectTrue("request allowed", nextCalled);
      const renewed = res.headers[REFRESHED_TOKEN_HEADER.toLowerCase()];
      expectTrue("renewed token sent", typeof renewed === "string" && renewed !== token);
      const d: any = verifyToken(renewed);
      expectEq("same user", d.userId, String(cust._id));
      expectEq("same type", d.userType, "Customer");
      expectTrue("expires in ~365 days", Math.round((d.exp! - d.iat!) / 86400) === 365);
    });

    await check("Fresh token → no renewal header; admin token → never renewed", async () => {
      const cust = await Customer.create({ name: "C2", email: `c2${Date.now()}@t.test`, phone: "9876500011", walletAmount: 0 });
      const fresh = await runAuth(generateToken(String(cust._id), "Customer"));
      expectTrue("fresh allowed", fresh.nextCalled);
      expectTrue("no header for fresh token", !fresh.res.headers[REFRESHED_TOKEN_HEADER.toLowerCase()]);
      const adm = await Admin.create({
        firstName: "A",
        lastName: "One",
        mobile: "9876500099",
        email: `a${Date.now()}@t.test`,
        role: "Admin",
        password: "Password123!",
      });
      const admin = await runAuth(oldToken({ userId: String(adm._id), userType: "Admin", role: "Admin" }, 3 * 86400, 7 * 86400));
      expectTrue("admin allowed", admin.nextCalled);
      expectTrue("no header for admin", !admin.res.headers[REFRESHED_TOKEN_HEADER.toLowerCase()]);

      // Deleted admin must be rejected
      await Admin.deleteOne({ _id: adm._id });
      const deletedAdmin = await runAuth(oldToken({ userId: String(adm._id), userType: "Admin", role: "Admin" }, 3 * 86400, 7 * 86400));
      expectTrue("deleted admin blocked", !deletedAdmin.nextCalled);
      expectEq("deleted admin status", deletedAdmin.res.statusCode, 401);

      // Inactive customer must be rejected
      await Customer.updateOne({ _id: cust._id }, { $set: { status: "Inactive" } });
      const inactiveCust = await runAuth(generateToken(String(cust._id), "Customer"));
      expectTrue("inactive customer blocked", !inactiveCust.nextCalled);
      expectEq("inactive customer status", inactiveCust.res.statusCode, 403);

      // Token version revocation: incrementing tokenVersion invalidates previously issued JWT
      const activeCust = await Customer.create({ name: "TV", email: `tv${Date.now()}@t.test`, phone: "9876500022", walletAmount: 0, tokenVersion: 0 });
      const tvToken = generateToken(String(activeCust._id), "Customer", undefined, 0);
      const beforeLogout = await runAuth(tvToken);
      expectTrue("valid before logout", beforeLogout.nextCalled);
      await Customer.updateOne({ _id: activeCust._id }, { $inc: { tokenVersion: 1 } });
      const afterLogout = await runAuth(tvToken);
      expectTrue("revoked after logout tokenVersion bump", !afterLogout.nextCalled && afterLogout.res.statusCode === 401);

      // Cross-role guard: Seller token rejected by requireUserType('Customer') & requireUserType('Delivery')
      const sellerReq: any = { user: { userId: "s1", userType: "Seller" } };
      let custGuardStatus = 0;
      let custGuardNext = false;
      requireUserType("Customer")(sellerReq, { status: (c: number) => { custGuardStatus = c; return { json: () => {} }; } } as any, () => { custGuardNext = true; });
      expectTrue("seller blocked on Customer route", !custGuardNext && custGuardStatus === 403);

      let delivGuardStatus = 0;
      let delivGuardNext = false;
      requireUserType("Delivery")(sellerReq, { status: (c: number) => { delivGuardStatus = c; return { json: () => {} }; } } as any, () => { delivGuardNext = true; });
      expectTrue("seller blocked on Delivery route", !delivGuardNext && delivGuardStatus === 403);
    });

    await check("Expired token still rejected with TOKEN_EXPIRED (no renewal of dead sessions)", async () => {
      const expired = oldToken({ userId: new mongoose.Types.ObjectId().toString(), userType: "Customer" }, 31 * 86400, 30 * 86400);
      const { res, nextCalled } = await runAuth(expired);
      expectTrue("blocked", !nextCalled);
      expectEq("status", res.statusCode, 401);
      expectEq("code", res.body?.code, "TOKEN_EXPIRED");
      expectTrue("no renewal", !res.headers[REFRESHED_TOKEN_HEADER.toLowerCase()]);
    });

    await check("Seller / delivery apps log out only on expired/invalid token or deleted account", async () => {
      expectTrue("expired → logout", shouldTerminatePartnerSession(401, "TOKEN_EXPIRED"));
      expectTrue("invalid → logout", shouldTerminatePartnerSession(401, "TOKEN_INVALID"));
      expectTrue("deleted seller → logout", shouldTerminatePartnerSession(401, "SELLER_DELETED"));
      expectTrue("401 without code → keep session", !shouldTerminatePartnerSession(401, undefined));
      expectTrue("403 → keep session", !shouldTerminatePartnerSession(403, "TOKEN_EXPIRED"));
      expectTrue("customer rule unchanged", shouldTerminateCustomerSession(401, "TOKEN_EXPIRED") && !shouldTerminateCustomerSession(401, undefined));
    });
  } finally {
    await mongoose.disconnect();
    await replSet.stop();
  }

  const failed = results.filter((r) => !r.pass);
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `\n      ${r.detail}` : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
