import { createHash, timingSafeEqual } from "node:crypto";

export type CronAuth = "ok" | "unconfigured" | "unauthorized";

const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * Decide whether a request may trigger the cron endpoint.
 *
 * Fails closed: with no CRON_SECRET configured nobody is allowed in, rather
 * than everybody. Otherwise the Authorization header must be exactly
 * `Bearer <secret>`; the comparison is constant-time.
 */
export function authorizeCron(
  secret: string | undefined,
  authorization: string | string[] | undefined,
): CronAuth {
  if (!secret || !secret.trim()) return "unconfigured";
  if (typeof authorization !== "string") return "unauthorized";
  return timingSafeEqual(digest(authorization), digest(`Bearer ${secret}`))
    ? "ok"
    : "unauthorized";
}
