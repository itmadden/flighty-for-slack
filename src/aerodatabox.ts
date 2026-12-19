import { config } from "./config.js";

const HOST = "https://aerodatabox.p.rapidapi.com";

/** Parsed subset of an AeroDataBox flight record. */
export interface FlightInfo {
  originAirport: string; // IATA, e.g. "SFO"
  destinationAirport: string; // IATA, e.g. "SNA"
  departureUtc: Date | null; // best estimate of wheels-up
  arrivalUtc: Date | null; // best estimate of touchdown
  arrivalScheduledUtc: Date | null;
  rawStatus: string; // API status, e.g. "Expected", "EnRoute"
  statusLabel: string; // human label: "On time", "Delayed 25m", …
  delayed: boolean; // arrival estimate is DELAY_THRESHOLD_MINUTES+ behind schedule
  departureGate: string; // e.g. "Terminal B · Gate B32", "Gate 12", or ""
}

/**
 * Fetch a flight by number and date. `flightNumber` like "UA5440" (spaces are
 * stripped), `date` as "YYYY-MM-DD". Returns the raw API array, or null on any
 * failure (missing key, network error, bad JSON).
 */
export async function fetchFlight(
  flightNumber: string,
  date: string,
): Promise<unknown[] | null> {
  const key = config.aerodatabox.rapidApiKey;
  if (!key) return null;
  const number = flightNumber.replace(/\s+/g, "");
  try {
    const res = await fetch(`${HOST}/flights/number/${number}/${date}`, {
      headers: { "x-rapidapi-key": key },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

/** AeroDataBox times look like "2026-07-30 20:39Z"; normalize to a Date. */
function toDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const d = new Date(value.replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Prefer the most-actual available time for an endpoint. */
function bestTime(endpoint: any): Date | null {
  return (
    toDate(endpoint?.runwayTime?.utc) ??
    toDate(endpoint?.revisedTime?.utc) ??
    toDate(endpoint?.predictedTime?.utc) ??
    toDate(endpoint?.scheduledTime?.utc)
  );
}

function formatDelay(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/** Arrival delay (minutes behind schedule) at which a flight counts as delayed. */
const DELAY_THRESHOLD_MINUTES = 10;

/** Derive a short human status label from the raw status and arrival delay. */
function deriveStatusLabel(rawStatus: string, delayMinutes: number): string {
  const s = rawStatus.toLowerCase();
  if (s.includes("cancel")) return "Cancelled";
  if (s === "diverted") return "Diverted";
  if (s === "arrived") return "Arrived";
  if (s === "enroute") return "In flight";
  if (delayMinutes >= DELAY_THRESHOLD_MINUTES) return `Delayed ${formatDelay(delayMinutes)}`;
  return "On time";
}

/**
 * When a flight number operates multiple legs in one day the API returns all
 * of them.  Pick the leg whose scheduled departure is closest to the calendar
 * departure time so we don't accidentally show the wrong city pair.
 */
function pickLeg(raw: unknown[], departureHint?: Date): unknown {
  if (raw.length === 1 || !departureHint) return raw[0];
  let best = raw[0];
  let bestDelta = Infinity;
  for (const r of raw) {
    const dep = toDate((r as any).departure?.scheduledTime?.utc);
    if (dep) {
      const delta = Math.abs(dep.getTime() - departureHint.getTime());
      if (delta < bestDelta) {
        bestDelta = delta;
        best = r;
      }
    }
  }
  return best;
}

/** "Terminal B · Gate B32" from whichever of terminal/gate the API has. */
function gateLabel(endpoint: any): string {
  const parts: string[] = [];
  if (typeof endpoint?.terminal === "string" && endpoint.terminal) {
    parts.push(`Terminal ${endpoint.terminal}`);
  }
  if (typeof endpoint?.gate === "string" && endpoint.gate) {
    parts.push(`Gate ${endpoint.gate}`);
  }
  return parts.join(" · ");
}

/** Parse the best-matching record of an AeroDataBox response into FlightInfo. */
export function parseFlightInfo(
  raw: unknown[] | null,
  departureHint?: Date,
): FlightInfo | null {
  if (!raw || raw.length === 0) return null;
  const f = pickLeg(raw, departureHint) as any;

  const arrivalUtc = bestTime(f.arrival);
  const arrivalScheduledUtc = toDate(f.arrival?.scheduledTime?.utc);
  const delayMinutes =
    arrivalUtc && arrivalScheduledUtc
      ? Math.round((arrivalUtc.getTime() - arrivalScheduledUtc.getTime()) / 60_000)
      : 0;
  const rawStatus = typeof f.status === "string" ? f.status : "";

  return {
    originAirport: f.departure?.airport?.iata ?? "",
    destinationAirport: f.arrival?.airport?.iata ?? "",
    departureUtc: bestTime(f.departure),
    arrivalUtc,
    arrivalScheduledUtc,
    rawStatus,
    statusLabel: deriveStatusLabel(rawStatus, delayMinutes),
    delayed: delayMinutes >= DELAY_THRESHOLD_MINUTES,
    departureGate: gateLabel(f.departure),
  };
}

/** Convenience: fetch and parse in one call. */
export async function getFlightInfo(
  flightNumber: string,
  date: string,
  departureHint?: Date,
): Promise<FlightInfo | null> {
  return parseFlightInfo(await fetchFlight(flightNumber, date), departureHint);
}
