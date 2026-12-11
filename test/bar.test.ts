import { test } from "node:test";
import assert from "node:assert/strict";
import { flightBar, renderFlightOooMarkdown, type BarColor } from "../src/status.js";

const COLORS: BarColor[] = ["blue", "green", "yellow"];

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

// The states that exist as uploaded emoji, per kind.
const VALID_STATES: Record<string, Set<number>> = {
  start: new Set([0, ...range(7, 16)]),
  mid: new Set(range(0, 16)),
  end: new Set([...range(0, 9), 16]),
};

const VALID = new Set<string>();
for (const color of COLORS) {
  for (const [kind, states] of Object.entries(VALID_STATES)) {
    for (const s of states) {
      VALID.add(`flight-${color}-${kind}-${String(s).padStart(2, "0")}`);
    }
  }
}

/** Split a bar into emoji names, insisting there is nothing between them. */
function names(bar: string): string[] {
  assert.match(bar, /^(:[a-z0-9-]+:)+$/, `separator or stray text in ${bar}`);
  return bar.slice(1, -1).split("::");
}

test("every emoji the bar can produce exists", () => {
  const inputs: Array<number | "pre"> = ["pre", ...range(0, 100).map((i) => i / 100)];
  for (const color of COLORS) {
    for (const progress of inputs) {
      const bar = flightBar(progress, color);
      const cells = names(bar);
      assert.equal(cells.length, 5, `${bar} is not 5 emoji wide`);
      for (const name of cells) {
        assert.ok(VALID.has(name), `${name} (progress ${progress}, ${color}) is not an uploaded emoji`);
      }
      assert.match(cells[0], new RegExp(`^flight-${color}-start-`));
      assert.match(cells[4], new RegExp(`^flight-${color}-end-`));
      for (const mid of cells.slice(1, 4)) assert.match(mid, new RegExp(`^flight-${color}-mid-`));
    }
  }
});

test("expected outputs", () => {
  assert.equal(
    flightBar("pre"),
    ":flight-blue-start-00::flight-blue-mid-00::flight-blue-mid-00::flight-blue-mid-00::flight-blue-end-00:",
  );
  assert.equal(
    flightBar(0.5),
    ":flight-blue-start-16::flight-blue-mid-16::flight-blue-mid-08::flight-blue-mid-00::flight-blue-end-00:",
  );
  assert.equal(
    flightBar(1, "green"),
    ":flight-green-start-16::flight-green-mid-16::flight-green-mid-16::flight-green-mid-16::flight-green-end-09:",
  );
});

test("status picks the colour and state", () => {
  const base = {
    originAirport: "SFO",
    destinationAirport: "SNA",
    progress: 0.5,
    timeRemaining: "36m",
    trackingLink: "https://example.com",
  };
  const bar = (extra: object) =>
    renderFlightOooMarkdown({ ...base, ...extra }).match(/(:[a-z0-9-]+:)+/)![0];

  assert.equal(bar({}), flightBar(0.5, "blue"));
  assert.equal(bar({ delayed: true }), flightBar(0.5, "yellow"));
  assert.equal(bar({ notDeparted: true }), flightBar("pre", "blue"));
  assert.equal(bar({ notDeparted: true, delayed: true }), flightBar("pre", "yellow"));
  assert.equal(bar({ arrived: true }), flightBar(1, "green"));
  assert.equal(bar({ arrived: true, delayed: true }), flightBar(1, "green"));
});
