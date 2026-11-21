import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// Runs scripts/verify-commentary.mjs as the publisher does (a child process,
// slug argument) against fixture page + scan CSV files in a temp dir.
const SCRIPT = join(__dirname, "..", "..", "scripts", "verify-commentary.mjs");
const SLUG = "w47-2026";

// Scan ground truth: NWE, WBD, BRK.B and ZZZ are absent (not scanned).
const CSV = [
  "ticker,sector,signalLevel,acColor,pricePercentile",
  "SO,XLU,S1,green,4",
  "GIS,XLP,S2D,red,10",
  "DUK,XLU,none,red,40",
].join("\n");

const SECTORS = "Sectors covered: XLU, XLI, XLP, XLE, XLF, XLV, XLB, XLY, XLK, XLC, XLRE, IBB, XBI";
const count = (missing: number) => `**366 tickers in universe · ${366 - missing} scanned · 13 sectors**`;

// The Universe block as williams-entry-radar's renderUniverse emits it:
// the count line (366 in universe, 366 - missing scanned), then the
// not-scanned line (or none), then any extra lines, then "Sectors covered".
const universe = (notScanned: string | null, missing: number, extra: string[] = []) =>
  [
    "## The Universe",
    "",
    count(missing),
    ...(notScanned === null ? [] : [notScanned]),
    ...extra,
    SECTORS,
    "Market reference: SPY",
    "",
    "**Active signals by type:**",
    "",
    "- S1 active: 1",
    "- S2 degraded: 1",
    "- S2 pure: 0",
  ].join("\n");

const COMMENTARY = "\n\n> 🟡 ANALYST COMMENTARY — Editorial interpretation. Not model output.\n\n";

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "verify-commentary-"));
  mkdirSync(join(root, "pages"));
  mkdirSync(join(root, "results"));
  writeFileSync(join(root, "results", "radar_2026-W47.csv"), CSV);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function verify(body: string) {
  writeFileSync(join(root, "pages", `${SLUG}.md`), `---\ntitle: W47\n---\n\n${body}\n`);
  const r = spawnSync("node", [SCRIPT, SLUG], {
    encoding: "utf-8",
    env: {
      ...process.env,
      JOURNAL_CONTENT_DIR: join(root, "pages"),
      RADAR_RESULTS_DIR: join(root, "results"),
    },
  });
  return { status: r.status, out: r.stdout };
}

const fabricated = (t: string) => `[HARD] fabricated/unknown ticker "${t}"`;
const preRadar = (t: string) => `[HARD] signal/pre-radar contradiction: "${t}"`;
const acDir = (t: string) => `[HARD] AC-direction contradiction: "${t}"`;

describe("verify-commentary: generated 'Not scanned this week' line", () => {
  it.each([
    ["NWE, WBD", 2],
    ["BRK.B, WBD", 2],
  ])("does not flag the generator's line 'Not scanned this week: %s'", (list, missing) => {
    const { status, out } = verify(universe(`Not scanned this week: ${list}`, missing));
    expect(out).not.toContain("[HARD]");
    expect(status).toBe(0);
  });

  it("still flags the same tickers named with ticker context in prose", () => {
    const { status, out } = verify(`${universe("Not scanned this week: NWE, WBD", 2)}${COMMENTARY}WBD triggered S1 this week.`);
    expect(out).toContain(fabricated("WBD"));
    expect(status).toBe(1);
  });

  // Each line sits between a count line whose N - M matches and the Sectors
  // line, and names no CSV ticker, so only the line's own shape decides.
  it.each([
    ["lowercase", "not scanned this week: ZZZ", 1, "ZZZ"],
    ["mixed-case entry", "Not scanned this week: Warner, WBD", 2, "WBD"],
    ["trailing space", "Not scanned this week: WBD ", 1, "WBD"],
    ["footnote-marked", "Not scanned this week: NWE, WBD*", 2, "WBD"],
    ["blockquote", "> Not scanned this week: WBD", 1, "WBD"],
    ["bold", "**Not scanned this week: WBD**", 1, "WBD"],
    ["sentence, no period", "Not scanned this week: WBD triggered S1 at p4%", 1, "WBD"],
    ["sentence", "Not scanned this week: WBD, which triggered S1 at p4%.", 1, "WBD"],
  ])("still scans a %s line: %j", (_label, line, missing, t) => {
    const { status, out } = verify(universe(line, missing));
    expect(out).toContain(fabricated(t));
    expect(status).toBe(1);
  });

  // Each page breaks exactly one placement/count/absence condition.
  it.each([
    ["a blank line between the count line and the list", `## The Universe\n\n${count(1)}\n\nNot scanned this week: WBD\n${SECTORS}`, "WBD"],
    ["a table row between the count line and the list", `## The Universe\n\n${count(1)}\n| x |\nNot scanned this week: WBD\n${SECTORS}`, "WBD"],
    ["a count line of 12 sectors", `**366 tickers in universe · 365 scanned · 12 sectors**\nNot scanned this week: WBD\n${SECTORS}`, "WBD"],
    ["a count line embedded in a prose line", `Desk: ${count(1)} as usual\nNot scanned this week: ZZZ\n${SECTORS}`, "ZZZ"],
    ["a list longer than N - M", universe("Not scanned this week: ZZZ", 0), "ZZZ"],
    ["a list shorter than N - M", universe("Not scanned this week: ZZZ", 2), "ZZZ"],
    ["a list that also names a CSV ticker", universe("Not scanned this week: SO, ZZZ", 2), "ZZZ"],
    ["a truncated Sectors line after it", `${count(1)}\nNot scanned this week: WBD\nSectors covered: XLU, XBI`, "WBD"],
    ["a prose line before the Sectors line", universe("Not scanned this week: WBD", 1, ["see below"]), "WBD"],
    // Auditor probe e8: the next line is not the Sectors line.
    ["a next line that is not the Sectors line", "**1 tickers in universe · 0 scanned · 13 sectors**\nNot scanned this week: XLU\nQQQQ looks cheap.", "QQQQ"],
  ])("still scans the line with %s", (_label, body, t) => {
    const { status, out } = verify(body);
    expect(out).toContain(fabricated(t));
    expect(status).toBe(1);
  });

  // Checks 2-4 read the line even when check 1 skips it, so a finding whose
  // other half is on that line is kept, as on main (auditor probes e6, e7,
  // e15, e16, escape 1, and later-prose variants).
  it.each([
    ["e6 NO + next line", universe("Not scanned this week: NO", 1, ["signal yet for GIS, which looks cheap."]), preRadar("GIS")],
    ["e7 AC + next line", universe("Not scanned this week: AC", 1, ["positive this week for DUK."]), acDir("DUK")],
    ["e15 SIN + next line", universe("Not scanned this week: SIN", 1, ["señal para GIS esta semana."]), preRadar("GIS")],
    ["e16 PRERADAR + next line", universe("Not scanned this week: PRERADAR", 1, ["still for GIS."]), preRadar("GIS")],
    ["escape 1, CSV ticker", universe("Not scanned this week: SO", 1, ["p40% with no signal yet, per the desk."]), "[HARD] percentile mismatch: prose says SO at p40%"],
    ["PRERADAR + later prose", `${universe("Not scanned this week: PRERADAR", 1)}\n\nGIS looks cheap here.`, preRadar("GIS")],
    ["AC, GREEN + later prose", `${universe("Not scanned this week: AC, GREEN", 2)}\n\nDUK looks cheap here.`, acDir("DUK")],
    ["AC, RED + later prose", `${universe("Not scanned this week: AC, RED", 2)}\n\nSO looks cheap here.`, acDir("SO")],
  ])("keeps main's finding for %s", (_label, body, finding) => {
    const { status, out } = verify(body);
    expect(out).toContain(finding);
    expect(status).toBe(1);
  });

  it.each([
    ["in CSV", "Not scanned this week: SO\np40% with no signal yet, per the desk.", "[HARD] percentile mismatch: prose says SO at p40%"],
    ["unknown + S1", "Commentary.\n\nNot scanned this week: ZZZ\nS1 triggered at p4% on the open.", fabricated("ZZZ")],
    ["unknown + sector", "Not scanned this week: ZZZ, XLU", fabricated("ZZZ")],
  ])("still catches the auditor's author-written line (%s) in the commentary", (_label, prose, finding) => {
    const { status, out } = verify(`${universe("Not scanned this week: NWE, WBD", 2)}${COMMENTARY}${prose}`);
    expect(out).toContain(finding);
    expect(status).toBe(1);
  });

  it("check 2 reads the prose with its blank lines: a pNN 45 newlines after a ticker is not that ticker's", () => {
    const { status, out } = verify(`${universe("Not scanned this week: WBD", 1)}${COMMENTARY}GIS${"\n".repeat(45)}p4% is the low.`);
    expect(out).not.toContain("percentile mismatch");
    expect(status).toBe(0);
  });

  it("still catches the W45 original GIS 'no signal' claim (scan: S2D)", () => {
    // Headline from journal commit 7955368 (pages/w45-2026.md), fixed in 7e60ad0.
    const { status, out } = verify(
      `${universe("Not scanned this week: WBD", 1)}${COMMENTARY}` +
        "**General Mills (GIS): a staples name that went from no signal to S2D in four weeks while guiding earnings down.**",
    );
    expect(out).toContain(preRadar("GIS"));
    expect(out).not.toContain('"WBD"');
    expect(status).toBe(1);
  });
});
