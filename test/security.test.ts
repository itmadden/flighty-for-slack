import { test } from "node:test";
import assert from "node:assert/strict";
import { authorizeCron } from "../src/cron-auth.js";
import { checkCallback } from "../src/oauth-callback.js";
import { isTrustedEvent, parseFlights } from "../src/flights.js";

test("cron auth fails closed", () => {
  assert.equal(authorizeCron(undefined, undefined), "unconfigured");
  assert.equal(authorizeCron("", "Bearer "), "unconfigured");
  assert.equal(authorizeCron("   ", "Bearer    "), "unconfigured");
  assert.equal(authorizeCron(undefined, "Bearer undefined"), "unconfigured");

  assert.equal(authorizeCron("s3cret", undefined), "unauthorized");
  assert.equal(authorizeCron("s3cret", ""), "unauthorized");
  assert.equal(authorizeCron("s3cret", "s3cret"), "unauthorized");
  assert.equal(authorizeCron("s3cret", "Bearer s3cre"), "unauthorized");
  assert.equal(authorizeCron("s3cret", "Bearer s3cret "), "unauthorized");
  assert.equal(authorizeCron("s3cret", "bearer s3cret"), "unauthorized");
  assert.equal(authorizeCron("s3cret", ["Bearer s3cret"]), "unauthorized");

  assert.equal(authorizeCron("s3cret", "Bearer s3cret"), "ok");
});

const flight = (extra: object) => ({
  summary: "Flight to Chicago (UA 729)",
  status: "confirmed",
  start: { dateTime: "2026-12-11T00:25:00-08:00" },
  end: { dateTime: "2026-12-11T04:23:00-08:00" },
  ...extra,
});
const me = (responseStatus: string) => ({ email: "me@example.com", self: true, responseStatus });

test("only trusted calendar events become flights", () => {
  const allow = ["agent@example.com"];
  const cases: Array<[string, object, boolean]> = [
    ["Gmail-created, as it appears on the calendar", { eventType: "fromGmail", organizer: { email: "me@example.com", self: true }, attendees: [me("accepted")] }, true],
    ["Gmail-created, no guest list", { eventType: "fromGmail", organizer: { email: "unknownorganizer@calendar.google.com" } }, true],
    ["owner-created, no guests", { organizer: { email: "me@example.com", self: true } }, true],
    ["stranger's invite, pending", { organizer: { email: "evil@example.com" }, attendees: [me("needsAction")] }, false],
    ["stranger's invite, accepted", { organizer: { email: "evil@example.com" }, attendees: [me("accepted")] }, false],
    ["stranger's event with no guest list", { organizer: { email: "evil@example.com" } }, false],
    ["no organizer at all", {}, false],
    ["allowlisted, pending", { organizer: { email: "agent@example.com" }, attendees: [me("needsAction")] }, false],
    ["allowlisted, tentative", { organizer: { email: "agent@example.com" }, attendees: [me("tentative")] }, false],
    ["allowlisted, declined", { organizer: { email: "agent@example.com" }, attendees: [me("declined")] }, false],
    ["allowlisted, not a guest", { organizer: { email: "agent@example.com" } }, false],
    ["allowlisted, accepted", { organizer: { email: "Agent@Example.com" }, attendees: [me("accepted")] }, true],
    ["owner-organized but declined", { organizer: { self: true }, attendees: [me("declined")] }, false],
    ["Gmail-typed but not accepted", { eventType: "fromGmail", attendees: [me("needsAction")] }, false],
    ["cancelled", { status: "cancelled", organizer: { self: true } }, false],
  ];
  for (const [name, extra, expected] of cases) {
    const event = flight(extra);
    assert.equal(isTrustedEvent(event, allow), expected, name);
    assert.equal(parseFlights([event], allow).length, expected ? 1 : 0, name);
  }
  // With no allowlist, an accepted invite from the same organizer is not enough.
  assert.equal(isTrustedEvent(flight({ organizer: { email: "agent@example.com" }, attendees: [me("accepted")] }), []), false);
});

test("OAuth callback is bound to this run's state", () => {
  const redirect = new URL("http://localhost:53682/oauth2callback");
  const state = "expected-state-value";
  const check = (url: string | undefined) => checkCallback(url, redirect, state);

  assert.deepEqual(check(`/oauth2callback?code=abc&state=${state}`), { kind: "code", code: "abc" });
  assert.deepEqual(check(`/oauth2callback?error=access_denied&state=${state}`), { kind: "denied", error: "access_denied" });

  for (const url of [
    "/oauth2callback?code=attacker",
    "/oauth2callback?code=attacker&state=",
    "/oauth2callback?code=attacker&state=wrong",
    `/oauth2callback?code=attacker&state=${state}x`,
    "/oauth2callback?error=access_denied",
    `/oauth2callback?state=${state}`,
    `/oauth2callbackX?code=abc&state=${state}`,
    `/other?code=abc&state=${state}`,
    undefined,
  ]) {
    assert.equal(check(url).kind, "ignore", String(url));
  }
  // An empty expected state can never match.
  assert.equal(checkCallback("/oauth2callback?code=abc&state=", redirect, "").kind, "ignore");
});
