import { timingSafeEqual } from "node:crypto";

export type CallbackResult =
  /** Not a callback for this authorization attempt — keep waiting. */
  | { kind: "ignore"; status: number; message: string }
  /** Google reported an error for our own attempt (e.g. access denied). */
  | { kind: "denied"; error: string }
  /** A code for our own attempt, safe to exchange. */
  | { kind: "code"; code: string };

function sameString(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Validate a request to the OAuth loopback listener. Only a request on the
 * redirect path that carries the `state` generated for this run is accepted;
 * anything else (including a well-formed code for some other authorization)
 * is ignored without being redeemed.
 */
export function checkCallback(
  requestUrl: string | undefined,
  redirect: URL,
  expectedState: string,
): CallbackResult {
  let url: URL;
  try {
    url = new URL(requestUrl ?? "", redirect.origin);
  } catch {
    return { kind: "ignore", status: 400, message: "Bad request." };
  }
  if (url.pathname !== redirect.pathname) {
    return { kind: "ignore", status: 404, message: "Not found." };
  }
  const state = url.searchParams.get("state");
  if (!expectedState || !state || !sameString(state, expectedState)) {
    return {
      kind: "ignore",
      status: 400,
      message: "This callback does not belong to the current authorization attempt.",
    };
  }
  const error = url.searchParams.get("error");
  if (error) return { kind: "denied", error };
  const code = url.searchParams.get("code");
  if (!code) return { kind: "ignore", status: 400, message: "Missing authorization code." };
  return { kind: "code", code };
}
