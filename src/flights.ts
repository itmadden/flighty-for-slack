import type { calendar_v3 } from "googleapis";
import { config } from "./config.js";

export interface Flight {
  /** Full display summary, e.g. "Flight to Orange County (UA 5440)". */
  summary: string;
  /** Destination as written, e.g. "Orange County". */
  destination: string;
  /** Airline / carrier code, e.g. "UA". */
  airline: string;
  /** Flight number digits, e.g. "5440". */
  number: string;
  start: Date;
  end: Date;
  /** Local departure date as YYYY-MM-DD (for flight-data API lookups). */
  date: string;
}

/**
 * Matches Google Calendar flight event titles such as:
 *   "Flight to Orange County (UA 5440)"
 *   "Flight to San Francisco (AS123)"
 * The carrier code is 1-3 alphanumerics, optionally followed by a space, then
 * the flight number.
 */
// The carrier code is lazy (2-3 alphanumerics) so that when there is no space
// (e.g. "AS123") the trailing digits still go to the flight number, while a
// 3-char code ("UAL123") is handled by backtracking when a digit is required.
const FLIGHT_TITLE =
  /^flight to\s+(?<destination>.+?)\s*\((?<airline>[A-Z0-9]{2,3}?)\s*(?<number>\d{1,4})\)\s*$/i;

/**
 * Whether an event is allowed to drive the Slack status.
 *
 * Anyone can drop an invitation onto a calendar, so a matching title is not
 * enough. The event must come from a source the owner controls — organized on
 * this calendar, created by Gmail from a booking email, or organized by an
 * explicitly allowlisted address — and if the owner is listed as a guest they
 * must have accepted it. Cancelled events never count.
 */
export function isTrustedEvent(
  event: calendar_v3.Schema$Event,
  trustedOrganizers: string[] = [],
): boolean {
  if (event.status === "cancelled") return false;

  const self = event.attendees?.find((a) => a.self);
  if (self && self.responseStatus !== "accepted") return false;

  if (event.organizer?.self === true) return true;
  if (event.eventType === "fromGmail") return true;

  const organizer = event.organizer?.email?.trim().toLowerCase();
  if (!organizer || !trustedOrganizers.includes(organizer)) return false;
  // Someone else's event: only once the owner has explicitly accepted it.
  return self?.responseStatus === "accepted";
}

/**
 * Parse a single calendar event into a Flight, or null if it isn't one (or
 * isn't from a trusted source — see isTrustedEvent).
 */
export function parseFlight(
  event: calendar_v3.Schema$Event,
  trustedOrganizers: string[] = config.google.trustedOrganizers,
): Flight | null {
  if (!isTrustedEvent(event, trustedOrganizers)) return null;

  const title = event.summary?.trim();
  if (!title) return null;

  const match = FLIGHT_TITLE.exec(title);
  if (!match?.groups) return null;

  // Flights are timed events; skip all-day entries (which only have `date`).
  const startIso = event.start?.dateTime;
  const endIso = event.end?.dateTime;
  if (!startIso || !endIso) return null;

  const start = new Date(startIso);
  const end = new Date(endIso);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;

  return {
    summary: title,
    destination: match.groups.destination.trim(),
    airline: match.groups.airline.toUpperCase(),
    number: match.groups.number,
    start,
    end,
    // Take the date from the local dateTime string so evening flights keep the
    // correct local departure date regardless of UTC offset.
    date: startIso.slice(0, 10),
  };
}

/** Parse every flight out of a list of calendar events. */
export function parseFlights(
  events: calendar_v3.Schema$Event[],
  trustedOrganizers: string[] = config.google.trustedOrganizers,
): Flight[] {
  return events
    .map((event) => parseFlight(event, trustedOrganizers))
    .filter((f): f is Flight => f !== null)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

export type FlightPhase = "preflight" | "inflight" | "connecting";

export interface CurrentFlight {
  flight: Flight;
  phase: FlightPhase;
  /** For "connecting": the inbound leg you just got off. */
  inbound?: Flight;
}

/**
 * Whether `next` is a connection out of `prev`: it departs after `prev`'s
 * scheduled arrival, with no more than `maxLayoverMs` in between. Gmail
 * creates one calendar event per leg, so connections have to be inferred from
 * the timing.
 */
export function isConnection(prev: Flight, next: Flight, maxLayoverMs: number): boolean {
  const gap = next.start.getTime() - prev.end.getTime();
  return gap >= 0 && gap <= maxLayoverMs;
}

/**
 * Return the flight we should show a status for at `now`, and which phase it's
 * in:
 *   - "inflight"   — from scheduled departure until arrival + `postBufferMs`
 *                    (the buffer keeps the "Arrived" status up after landing).
 *                    A leg with an onward connection gets no buffer: the
 *                    layover status takes over as soon as it lands.
 *   - "connecting" — between a leg's arrival and the departure of its
 *                    connection (see isConnection), however long that is.
 *   - "preflight"  — within `preflightWindowMs` before departure.
 * Flights are checked in departure order, so an earlier leg wins.
 */
export function currentFlight(
  flights: Flight[],
  now: Date,
  preflightWindowMs: number,
  postBufferMs = 0,
  maxLayoverMs = 0,
): CurrentFlight | null {
  const t = now.getTime();
  for (let i = 0; i < flights.length; i++) {
    const flight = flights[i];
    const start = flight.start.getTime();
    const end = flight.end.getTime();
    const prev = flights[i - 1];
    const next = flights[i + 1];
    const connectsOnward = next !== undefined && isConnection(flight, next, maxLayoverMs);
    const buffer = connectsOnward ? 0 : postBufferMs;

    if (t >= start && t < end + buffer) return { flight, phase: "inflight" };
    if (t < start && prev && isConnection(prev, flight, maxLayoverMs) && t >= prev.end.getTime()) {
      return { flight, phase: "connecting", inbound: prev };
    }
    if (t >= start - preflightWindowMs && t < start) {
      return { flight, phase: "preflight" };
    }
  }
  return null;
}

/**
 * The flight a status we set belongs to: the latest one that has already
 * departed (per the calendar) whose number matches the status text, e.g.
 * "UA 5440". Used to keep a delayed flight live past its calendar arrival.
 */
export function flightForStatus(
  flights: Flight[],
  statusText: string,
  now: Date,
): Flight | null {
  let match: Flight | null = null;
  for (const f of flights) {
    if (f.start.getTime() > now.getTime()) break;
    if (`${f.airline} ${f.number}` === statusText) match = f;
  }
  return match;
}
