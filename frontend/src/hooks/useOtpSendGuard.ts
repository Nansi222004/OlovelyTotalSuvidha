import { useCallback, useEffect, useRef, useState } from "react";

const DEFAULT_COOLDOWN_SECONDS = 30;

/**
 * Guards "Send OTP" / "Resend OTP" buttons (customer, seller and delivery login & sign-up):
 *  - a synchronous lock, so a double tap cannot fire two requests before React re-renders;
 *  - a resend countdown after every successful send, synced with the backend's cooldown
 *    (`retryAfterSeconds` in the send-OTP response, or in a 429 rate-limit error).
 *
 * `send(fn)` runs fn only when no send is in flight and the countdown is over; it returns fn's
 * result, or undefined when the call was blocked. Errors from fn are re-thrown to the caller.
 */
export function useOtpSendGuard(defaultCooldownSeconds = DEFAULT_COOLDOWN_SECONDS) {
  const inFlight = useRef(false);
  const [sending, setSending] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const secondsLeft = Math.max(0, Math.ceil((resendAt - now) / 1000));

  useEffect(() => {
    if (resendAt <= Date.now()) return;
    const timer = window.setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t >= resendAt) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendAt]);

  const startCooldown = useCallback(
    (seconds?: number) => {
      const s = Number.isFinite(Number(seconds)) && Number(seconds) > 0 ? Number(seconds) : defaultCooldownSeconds;
      const t = Date.now();
      setNow(t);
      setResendAt(t + s * 1000);
    },
    [defaultCooldownSeconds],
  );

  const send = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
      if (inFlight.current || resendAt > Date.now()) return undefined;
      inFlight.current = true;
      setSending(true);
      try {
        const result: any = await fn();
        if (result?.success !== false) startCooldown(result?.retryAfterSeconds);
        return result;
      } catch (err: any) {
        const retry = err?.response?.data?.retryAfterSeconds;
        if (err?.response?.status === 429 && retry) startCooldown(retry);
        throw err;
      } finally {
        inFlight.current = false;
        setSending(false);
      }
    },
    [resendAt, startCooldown],
  );

  /** Clear the countdown (e.g. the user changed the mobile number). */
  const reset = useCallback(() => setResendAt(0), []);

  return { send, sending, secondsLeft, canResend: !sending && secondsLeft === 0, reset };
}
