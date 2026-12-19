import type { Flight } from "./flights.js";

// Flight status emoji are per-airline, e.g. ":flighty-ua:". The colon-wrapped
// prefix also identifies statuses we own (so we only clear our own).
export const EMOJI_PREFIX = ":flighty-";

/** The custom emoji for an airline, e.g. "UA" -> ":flighty-ua:". */
export function flightEmoji(airline: string): string {
  return `${EMOJI_PREFIX}${airline.toLowerCase()}:`;
}

/** True if a status emoji is one we set (any airline). */
export function isFlightEmoji(emoji: string): boolean {
  return emoji.startsWith(EMOJI_PREFIX);
}

// Slack truncates status text at 100 characters.
const MAX_STATUS_TEXT = 100;

function truncate(text: string): string {
  return text.length <= MAX_STATUS_TEXT
    ? text
    : text.slice(0, MAX_STATUS_TEXT - 1) + "…";
}

type RichTextElement =
  | { type: "text"; text: string; style?: Record<string, boolean> }
  | { type: "link"; url: string; text: string; style?: Record<string, boolean> }
  | { type: "emoji"; name: string };

// Inline-markdown rules, tried in priority order against the remaining string.
// (`ooo_message` accepts rich_text blocks only — not Block Kit `markdown`
// blocks — so we translate a small subset of markdown into styled elements.)
const MD_RULES: Array<{ re: RegExp; make: (m: RegExpMatchArray) => RichTextElement }> = [
  { re: /^`([^`]+)`/, make: (m) => ({ type: "text", text: m[1], style: { code: true } }) },
  { re: /^\[([^\]]+)\]\(([^)\s]+)\)/, make: (m) => ({ type: "link", url: m[2], text: m[1] }) },
  // :emoji_name: -> a rich_text emoji element (needed for custom emoji).
  { re: /^:([a-z0-9_+-]+):/, make: (m) => ({ type: "emoji", name: m[1] }) },
  { re: /^\*\*\*([^*]+)\*\*\*/, make: (m) => ({ type: "text", text: m[1], style: { bold: true, italic: true } }) },
  { re: /^\*\*([^*]+)\*\*/, make: (m) => ({ type: "text", text: m[1], style: { bold: true } }) },
  { re: /^__([^_]+)__/, make: (m) => ({ type: "text", text: m[1], style: { bold: true } }) },
  { re: /^~~([^~]+)~~/, make: (m) => ({ type: "text", text: m[1], style: { strike: true } }) },
  { re: /^\*([^*]+)\*/, make: (m) => ({ type: "text", text: m[1], style: { italic: true } }) },
  { re: /^_([^_]+)_/, make: (m) => ({ type: "text", text: m[1], style: { italic: true } }) },
];

/**
 * Translate a small subset of inline markdown into Slack rich_text elements:
 * **bold**, *italic* / _italic_, ***bold italic***, ~~strike~~, `code`, and
 * [links](url). Nesting beyond bold+italic is not supported.
 */
export function parseInlineMarkdown(markdown: string): RichTextElement[] {
  const elements: RichTextElement[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer) {
      elements.push({ type: "text", text: buffer });
      buffer = "";
    }
  };

  let i = 0;
  outer: while (i < markdown.length) {
    const rest = markdown.slice(i);
    for (const rule of MD_RULES) {
      const m = rule.re.exec(rest);
      if (m) {
        flush();
        elements.push(rule.make(m));
        i += m[0].length;
        continue outer;
      }
    }
    buffer += markdown[i];
    i += 1;
  }
  flush();
  return elements;
}

/**
 * Slack's `ooo_message` field expects a JSON-encoded rich_text block. This
 * takes markdown source and produces that shape.
 */
export function oooRichText(markdown: string): string {
  return JSON.stringify([
    {
      type: "rich_text",
      block_id: "flighty",
      elements: [
        {
          type: "rich_text_section",
          elements: parseInlineMarkdown(markdown),
        },
      ],
    },
  ]);
}

// --- Progress bar (adapted from the code you provided) ---

/** Render uppercase letters as bold sans-serif "small caps" unicode. */
export function smallCaps(str: string): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const smallChars =
    "𝗔 𝗕 𝗖 𝗗 𝗘 𝗙 𝗚 𝗛 𝗜 𝗝 𝗞 𝗟 𝗠 𝗡 𝗢 𝗣 𝗤 𝗥 𝗦 𝗧 𝗨 𝗩 𝗪 𝗫 𝗬 𝗭".split(" ");
  const mapping: Record<string, string> = {};
  for (let i = 0; i < chars.length; i++) mapping[chars[i]] = smallChars[i];
  return str
    .toUpperCase()
    .split("")
    .map((c) => mapping[c] ?? c)
    .join("");
}

export type BarColor = "blue" | "green" | "yellow";

/**
 * The bar as a run of custom-emoji shortcodes, `:flight-{color}-{kind}-{ss}:`.
 *
 * A plane glyph slides along a route line and crosses cell boundaries, so each
 * cell's state depends on where the plane is relative to it: 00 = not reached,
 * 16 = passed, 01–15 = the plane is in or overlapping the cell. With n cells
 * the plane has 8n − 5 positions (0 = at the origin, 8n − 6 = at the
 * destination). "pre" (not departed) has no plane: every cell is 00.
 *
 * The shortcodes are joined with nothing between them — the plane is split
 * across two adjacent emoji at some positions, so any separator breaks it.
 */
export function flightBar(
  progress: number | "pre",
  color: BarColor = "blue",
  n = 5,
): string {
  const maxP = 8 * n - 6;
  const p =
    progress === "pre"
      ? null
      : Math.round(Math.min(1, Math.max(0, progress)) * maxP);
  let out = "";
  for (let i = 0; i < n; i++) {
    const kind = i === 0 ? "start" : i === n - 1 ? "end" : "mid";
    const state = p === null ? 0 : Math.max(0, Math.min(16, p - 8 * i + 7));
    out += `:flight-${color}-${kind}-${String(state).padStart(2, "0")}:`;
  }
  return out;
}

type ExitSide = "left" | "right" | null;

/** ORIGIN :tiles: DEST — with the exit-side bullet hugging the destination. */
function progressBar(
  originAirport: string,
  destinationAirport: string,
  progress: number | "pre",
  color: BarColor,
  exitSide: ExitSide,
  tiles: number,
): string {
  const dest = smallCaps(destinationAirport);
  const destLabel =
    exitSide === "left" ? `•${dest}` : exitSide === "right" ? `${dest}•` : dest;
  return `${smallCaps(originAirport)}  ${flightBar(progress, color, tiles)}  ${destLabel}`;
}

/** Format a duration in ms as a compact "3m" / "1h 20m" string. */
export function formatTimeRemaining(ms: number): string {
  const totalMin = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

const DEFAULT_TZ = "America/Los_Angeles";

/** Format a clock time like "10:05 PDT" in the given time zone. */
export function formatClockTime(date: Date, timeZone = DEFAULT_TZ): string {
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: false,
  }).format(date);
  const tz =
    new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" })
      .formatToParts(date)
      .find((p) => p.type === "timeZoneName")?.value ?? "";
  return `${time} ${tz}`.trim();
}

// --- Out-of-office message ---

export interface FlightOooParams {
  originAirport: string;
  destinationAirport: string;
  /** Fraction of the flight complete, 0..1. */
  progress: number;
  /** Pre-formatted time remaining, e.g. "3m". */
  timeRemaining: string;
  trackingLink: string;
  /** Which side the doors open on arrival; places a bullet by the destination. */
  exitSide?: ExitSide;
  /** Number of emoji tiles in the progress bar. */
  barLength?: number;
  /** Live status label, e.g. "On time" / "Delayed 25m". */
  statusLabel?: string;
  /** Pre-formatted "last updated" clock time, e.g. "10:05 PDT". */
  lastUpdated?: string;
  /** True once the flight has landed — shows "Arrived" instead of a countdown. */
  arrived?: boolean;
  /** True when past the estimated landing time but not yet marked arrived. */
  landingSoon?: boolean;
  /** True when live data says the flight hasn't left yet — bar has no plane. */
  notDeparted?: boolean;
  /** True when live data says the flight is running late — bar turns yellow. */
  delayed?: boolean;
  /** Departure terminal/gate, e.g. "Terminal B · Gate B32" (pre-departure only). */
  departureGate?: string;
}

const DEFAULT_TILES = 5;

/**
 * Shared second line: **status** • [Track](link) • Last updated 10:05 PDT.
 * Before departure the gate goes after the status, when known.
 */
function detailLine(p: FlightOooParams, withGate = false): string {
  const status = p.statusLabel ? `**${p.statusLabel}** • ` : "";
  const gate = withGate && p.departureGate ? `${p.departureGate} • ` : "";
  const updated = p.lastUpdated ? ` • Last updated ${p.lastUpdated}` : "";
  return `${status}${gate}[Track](${p.trackingLink})${updated}`;
}

/** In-flight OOO message as markdown: progress bar + countdown to landing. */
export function renderFlightOooMarkdown(p: FlightOooParams): string {
  // Arrived: green, plane parked at the destination. Otherwise yellow when
  // delayed, blue when not; no plane at all until the flight has departed.
  const color: BarColor = p.arrived ? "green" : p.delayed ? "yellow" : "blue";
  const progress = p.arrived ? 1 : p.notDeparted ? "pre" : p.progress;
  const bar = progressBar(
    p.originAirport,
    p.destinationAirport,
    progress,
    color,
    p.exitSide ?? null,
    p.barLength ?? DEFAULT_TILES,
  );
  const timing = p.arrived
    ? "Landed"
    : p.landingSoon
      ? "Landing soon"
      : `Lands in ${p.timeRemaining}`;
  return `${bar} • ${timing}\n\n${detailLine(p)}`;
}

/** Pre-flight OOO message as markdown: route + countdown to departure. */
export function renderPreflightOooMarkdown(
  p: FlightOooParams,
  departsIn: string,
): string {
  const route = `${smallCaps(p.originAirport)} ➞ ${smallCaps(p.destinationAirport)}`;
  return `${route} • Departs in ${departsIn}\n\n${detailLine(p, true)}`;
}

/**
 * Layover OOO message as markdown: where you're connecting, the onward flight
 * and a countdown to its departure. `p` describes the onward leg;
 * `layoverFallback` names the connecting city when live data has no airport.
 */
export function renderConnectingOooMarkdown(
  p: FlightOooParams,
  onward: Flight,
  departsIn: string,
  layoverFallback: string,
): string {
  const layover = p.originAirport ? smallCaps(p.originAirport) : layoverFallback;
  const flight = `${onward.airline} ${onward.number}`;
  return `Layover in ${layover} • ${flight} to ${smallCaps(p.destinationAirport)} departs in ${departsIn}\n\n${detailLine(p, true)}`;
}

/** The OOO message as the JSON string Slack's `ooo_message` field expects. */
export function renderFlightOoo(p: FlightOooParams): string {
  return oooRichText(renderFlightOooMarkdown(p));
}

export function renderPreflightOoo(p: FlightOooParams, departsIn: string): string {
  return oooRichText(renderPreflightOooMarkdown(p, departsIn));
}

export function renderConnectingOoo(
  p: FlightOooParams,
  onward: Flight,
  departsIn: string,
  layoverFallback: string,
): string {
  return oooRichText(renderConnectingOooMarkdown(p, onward, departsIn, layoverFallback));
}

// Slack only renders `ooo_message` when the canonical status is this value.
export const OOO_CANONICAL = "Out of office";

export interface FormattedStatus {
  text: string;
  emoji: string;
  /** status_text_canonical — must be OOO_CANONICAL to unlock the OOO message. */
  canonical: string;
  /** JSON-encoded rich_text for the out-of-office message. */
  oooMessage: string;
}

/**
 * Shape the Slack status for an in-flight leg. The pill is just the flight
 * number; the OOO shows the progress bar and countdown to landing.
 */
export function formatFlightStatus(
  flight: Flight,
  ooo: FlightOooParams,
): FormattedStatus {
  const text = `${flight.airline} ${flight.number}`;
  return {
    text: truncate(text),
    emoji: flightEmoji(flight.airline),
    canonical: OOO_CANONICAL,
    oooMessage: renderFlightOoo(ooo),
  };
}

/**
 * Shape the Slack status for the pre-flight window. The pill is just the flight
 * number; the OOO shows the route and countdown to departure.
 */
export function formatPreflightStatus(
  flight: Flight,
  ooo: FlightOooParams,
  departsIn: string,
): FormattedStatus {
  const text = `${flight.airline} ${flight.number}`;
  return {
    text: truncate(text),
    emoji: flightEmoji(flight.airline),
    canonical: OOO_CANONICAL,
    oooMessage: renderPreflightOoo(ooo, departsIn),
  };
}

/**
 * Shape the Slack status during a layover. The pill is the onward flight's
 * number (it's the flight you're waiting for); the OOO names the layover
 * airport and counts down to the onward departure.
 */
export function formatConnectingStatus(
  onward: Flight,
  inbound: Flight,
  ooo: FlightOooParams,
  departsIn: string,
): FormattedStatus {
  const text = `${onward.airline} ${onward.number}`;
  return {
    text: truncate(text),
    emoji: flightEmoji(onward.airline),
    canonical: OOO_CANONICAL,
    oooMessage: renderConnectingOoo(ooo, onward, departsIn, inbound.destination),
  };
}
