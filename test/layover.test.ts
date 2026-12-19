import { test } from "node:test";
import assert from "node:assert/strict";
import { currentFlight, flightForStatus, isConnection, type Flight } from "../src/flights.js";
import { parseFlightInfo } from "../src/aerodatabox.js";
import { renderConnectingOooMarkdown, type FlightOooParams } from "../src/status.js";

const H = 3600_000;
const M = 60_000;

function flight(airline: string, number: string, destination: string, start: string, end: string): Flight {
  return {
    summary: `Flight to ${destination} (${airline} ${number})`,
    destination,
    airline,
    number,
    start: new Date(start),
    end: new Date(end),
    date: start.slice(0, 10),
  };
}

// SFO -> DEN lands 12:00Z, DEN -> BOS departs 13:30Z.
const leg1 = flight("UA", "100", "Denver", "2026-12-20T09:00:00Z", "2026-12-20T12:00:00Z");
const leg2 = flight("UA", "200", "Boston", "2026-12-20T13:30:00Z", "2026-12-20T17:30:00Z");
const trip = [leg1, leg2];
const at = (iso: string) => new Date(iso);
const pick = (flights: Flight[], iso: string) =>
  currentFlight(flights, at(iso), 3 * H, 15 * M, 6 * H);

test("connections are inferred from the gap between legs", () => {
  assert.ok(isConnection(leg1, leg2, 6 * H));
  assert.ok(!isConnection(leg1, leg2, 1 * H), "gap longer than the max layover");
  assert.ok(!isConnection(leg2, leg1, 6 * H), "next leg departs before arrival");
});

test("a connecting trip goes in-flight -> layover -> in-flight", () => {
  assert.equal(pick(trip, "2026-12-20T11:00:00Z")?.phase, "inflight");
  assert.equal(pick(trip, "2026-12-20T11:00:00Z")?.flight, leg1);

  // Right at landing the layover takes over (no "Landed" buffer for leg 1).
  const layover = pick(trip, "2026-12-20T12:05:00Z");
  assert.equal(layover?.phase, "connecting");
  assert.equal(layover?.flight, leg2);
  assert.equal(layover?.inbound, leg1);

  assert.equal(pick(trip, "2026-12-20T14:00:00Z")?.flight, leg2);
  assert.equal(pick(trip, "2026-12-20T14:00:00Z")?.phase, "inflight");
  // The final leg keeps its post-arrival buffer.
  assert.equal(pick(trip, "2026-12-20T17:40:00Z")?.phase, "inflight");
  assert.equal(pick(trip, "2026-12-20T17:50:00Z"), null);
});

test("a long layover covers the whole gap, beyond the pre-flight window", () => {
  const late = flight("UA", "300", "Boston", "2026-12-20T17:00:00Z", "2026-12-20T21:00:00Z");
  const r = pick([leg1, late], "2026-12-20T12:30:00Z"); // 4.5h before departure
  assert.equal(r?.phase, "connecting");
});

test("legs too far apart are separate trips", () => {
  const nextDay = flight("UA", "400", "Boston", "2026-12-21T09:00:00Z", "2026-12-21T13:00:00Z");
  assert.equal(pick([leg1, nextDay], "2026-12-20T12:05:00Z")?.phase, "inflight", "Landed buffer");
  assert.equal(pick([leg1, nextDay], "2026-12-20T13:00:00Z"), null);
  assert.equal(pick([leg1, nextDay], "2026-12-21T07:00:00Z")?.phase, "preflight");
});

test("the status text maps back to the flight that has departed", () => {
  const now = at("2026-12-20T12:30:00Z");
  assert.equal(flightForStatus(trip, "UA 100", now), leg1);
  assert.equal(flightForStatus(trip, "UA 200", now), null, "not departed yet");
  assert.equal(flightForStatus(trip, "DL 1", now), null);
});

test("departure gate is parsed from live data", () => {
  const info = parseFlightInfo([
    {
      status: "Expected",
      departure: { airport: { iata: "DEN" }, terminal: "B", gate: "B32", scheduledTime: { utc: "2026-12-20 13:30Z" } },
      arrival: { airport: { iata: "BOS" }, scheduledTime: { utc: "2026-12-20 17:30Z" } },
    },
  ]);
  assert.equal(info?.departureGate, "Terminal B · Gate B32");
  assert.equal(parseFlightInfo([{ status: "Expected", departure: {}, arrival: {} }])?.departureGate, "");
});

test("layover message names the airport, onward flight and gate", () => {
  const p: FlightOooParams = {
    originAirport: "DEN",
    destinationAirport: "BOS",
    progress: 0,
    timeRemaining: "5h",
    trackingLink: "https://example.com",
    statusLabel: "On time",
    departureGate: "Gate B32",
  };
  const md = renderConnectingOooMarkdown(p, leg2, "1h 15m", "Denver");
  assert.match(md, /^Layover in 𝗗𝗘𝗡 • UA 200 to 𝗕𝗢𝗦 departs in 1h 15m/);
  assert.match(md, /\*\*On time\*\* • Gate B32 • \[Track\]/);
  // Without live airports, fall back to the inbound leg's calendar city.
  assert.match(renderConnectingOooMarkdown({ ...p, originAirport: "" }, leg2, "1h", "Denver"), /^Layover in Denver/);
});
