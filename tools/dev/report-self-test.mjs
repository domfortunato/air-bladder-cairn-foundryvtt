#!/usr/bin/env node
/**
 * The probe reporter's self-test: createReport in lib.mjs, driven with planted
 * checks, offline. No Foundry, no network, no browser.
 *
 *   node tools/dev/report-self-test.mjs        (check:probes runs it every time)
 *
 * Why it exists (refactor survey PROBE-1). Every probe that moves onto
 * createReport hands it its report lines and its exit code, so a bug in the
 * reporter flips both for all of those probes at once, and a green fleet run
 * can't tell a reporter that works from one that never fails. This can. Each
 * planted case runs in a child process of its own, the way a probe runs on
 * the fleet: the child reports through createReport and exits with done()'s
 * code, and this reads back the exit code, stdout and stderr, and counts the
 * two streams together, as the fleet's log does.
 *
 * THE COUNTING IS A COPY OF THE FLEET'S. readCounts and the class rule below
 * are copied from foundry-ops' scripts/fleet/fleet.mjs: readCounts word for
 * word, and the `cls` line in runProbe, with --counted on, as every
 * air-bladder row of its fleet/projects.tsv has it. The copy is the contract.
 * When the reporter's lines stop matching it, this fails; when fleet.mjs
 * changes how it counts, copy it again.
 *
 * IT SHOWS IT CAN FAIL, every run, before the cases: wrong line shapes go
 * through the copied counting and have to count as nothing, the old way of
 * printing console errors has to be classed a crash, and planted wrong results
 * go through the same judge the real cases get and each has to be refused.
 *
 * Its own verdict doesn't go through createReport, on purpose: a reporter
 * whose done() always returned 0 would pass its own test.
 */
import { spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { createReport } from "./lib.mjs";

const SELF = fileURLToPath(import.meta.url);

// ---------------------------------------------------------------------------
// Copied from readCounts in foundry-ops scripts/fleet/fleet.mjs, unchanged.
// ---------------------------------------------------------------------------
/**
 * The probes print their totals in three different shapes, so read the summary line if there is one
 * and fall back to counting the `ok` lines. A probe with no summary at all has died early.
 */
function readCounts(log) {
  const summary = log.match(/^(PASS|FAIL)\s+(\d+)\/(\d+) checks on /m);
  if (summary) return { checks: `${summary[2]}/${summary[3]}`, summary: summary[0].trim() };
  const passed = log.match(/^(\d+)\/(\d+) checks passed/m);
  if (passed) return { checks: `${passed[1]}/${passed[2]}`, summary: passed[0].trim() };
  const bare = log.match(/^(PASS|FAIL) (dev:[\w-]+)$/m);
  const oks = (log.match(/^ {2}ok {4}/gm) ?? []).length;
  const fails = (log.match(/^ {2}FAIL {2}/gm) ?? []).length;
  if (bare) return { checks: `${oks}/${oks + fails}`, summary: bare[0].trim() };
  return { checks: `${oks}/${oks + fails}`, summary: "(no summary line)" };
}

// The `cls` line from runProbe in the same fleet.mjs, and the two lines it
// reads, with --counted on (every air-bladder row of fleet/projects.tsv says
// counted=yes). Its watchdog branch is left out: no planted case hangs.
const COUNTED = true;
function classify(code, text) {
  const { checks, summary } = readCounts(text);
  const failed = Number(checks.split("/")[1]) - Number(checks.split("/")[0]);
  const counted = COUNTED && summary === "(no summary line)" && code !== 0 && failed > 0;
  return code === 0 ? "pass" : counted ? "fail" : summary === "(no summary line)" ? "crash" : "fail";
}

// ---------------------------------------------------------------------------
// The planted cases. Each `run` gets a fresh report in a child process; the
// rest is what that child has to print and exit with, byte for byte.
// ---------------------------------------------------------------------------
const CASES = {
  "all passing": {
    run: (r) => {
      r.ok("a check");
      r.ok("a check with a detail", "the detail");
      r.check(true, "a passing check");
      r.check(1, "a passing check with a detail", 3);
      r.consoleErrors([]);
    },
    exit: 0,
    stdout: [
      "  ok    a check",
      "  ok    a check with a detail  the detail",
      "  ok    a passing check",
      "  ok    a passing check with a detail  3",
      "  ok    zero console errors",
    ],
    stderr: [],
    checks: "5/5",
    cls: "pass",
  },
  "one failing check": {
    run: (r) => {
      r.ok("before it");
      r.check(false, "the failing check", "why it failed");
      r.ok("after it");
    },
    exit: 1,
    stdout: ["  ok    before it", "  ok    after it"],
    stderr: ["  FAIL  the failing check  why it failed"],
    checks: "2/3",
    cls: "fail",
  },
  "fail's own shapes": {
    run: (r) => {
      r.fail("a bare fail");
      r.fail("a fail with a detail", "the detail");
      r.fail("a detail of zero", 0);
      r.fail("a detail of false", false);
      r.fail("a detail of null", null);
    },
    exit: 1,
    stdout: [],
    stderr: [
      "  FAIL  a bare fail",
      "  FAIL  a fail with a detail  the detail",
      "  FAIL  a detail of zero  0",
      "  FAIL  a detail of false  false",
      "  FAIL  a detail of null  null",
    ],
    checks: "0/5",
    cls: "fail",
  },
  // The point of consoleErrors: a run red for nothing but console errors used
  // to print no FAIL line and be classed a crash. A pageerror from watchErrors
  // carries its stack on the lines under it, and they stay there.
  "console errors only": {
    run: (r) => {
      r.ok("every other check passed");
      r.consoleErrors(["a plain console error", "pageerror: boom\n    at one <- two"]);
    },
    exit: 1,
    stdout: ["  ok    every other check passed"],
    stderr: [
      "  FAIL  console error: a plain console error",
      "  FAIL  console error: pageerror: boom",
      "    at one <- two",
    ],
    checks: "1/3",
    cls: "fail",
  },
  "a second client's console": {
    run: (r) => {
      r.consoleErrors([], "on Alice's client");
      r.consoleErrors(["refused"], "on Alice's client");
    },
    exit: 1,
    stdout: ["  ok    zero console errors on Alice's client"],
    stderr: ["  FAIL  console error on Alice's client: refused"],
    checks: "1/2",
    cls: "fail",
  },
  "a compare helper wrapping check": {
    run: (r) => {
      const compare = (label, got, want) => r.check(got === want, label, `got ${got}, want ${want}`);
      const a = compare("two is two", 2, 2);
      const b = compare("two is three", 2, 3);
      const { passed, failed } = r.counts();
      console.log(`returned ${a} ${b}, counts ${passed} ${failed}`);
    },
    exit: 1,
    stdout: ["  ok    two is two  got 2, want 2", "returned true false, counts 1 1"],
    stderr: ["  FAIL  two is three  got 2, want 3"],
    checks: "1/2",
    cls: "fail",
  },
  // A call in the other order, or with no string label at all, has to throw,
  // and it mustn't count as a pass. It prints a FAIL line before it throws, so
  // a probe that catches the throw still exits red and is classed a fail.
  "a reversed check throws": {
    run: (r) => {
      const calls = [
        ['check("label", true)', () => r.check("label", true)],
        ["check(true, 42)", () => r.check(true, 42)],
        ["check(true)", () => r.check(true)],
        ["check(true, null)", () => r.check(true, null)],
      ];
      for (const [name, call] of calls) {
        try {
          call();
          console.log(`no throw: ${name}`);
        } catch (e) {
          const named = /check\(cond, label, detail\) takes the condition first/.test(e.message) ? "names the call" : e.message;
          console.log(`${e instanceof TypeError ? "TypeError" : e.name}: ${name}: ${named}`);
        }
      }
      const { passed, failed } = r.counts();
      console.log(`counts ${passed} ${failed}`);
    },
    exit: 1,
    stdout: [
      'TypeError: check("label", true): names the call',
      "TypeError: check(true, 42): names the call",
      "TypeError: check(true): names the call",
      "TypeError: check(true, null): names the call",
      "counts 0 4",
    ],
    stderr: [
      "  FAIL  check(cond, label, detail) takes the condition first, and its label has to be a string, but it got the boolean true. Is it a check(label, cond) call?",
      "  FAIL  check(cond, label, detail) takes the condition first, and its label has to be a string, but it got the number 42. Is it a check(label, cond) call?",
      "  FAIL  check(cond, label, detail) takes the condition first, and its label has to be a string, but it got none. Is it a check(label, cond) call?",
      "  FAIL  check(cond, label, detail) takes the condition first, and its label has to be a string, but it got null. Is it a check(label, cond) call?",
    ],
    checks: "0/4",
    cls: "fail",
  },
};

/** A stream's lines, without Node's own warnings (a runner's NODE_OPTIONS can add those). */
const linesOf = (text) => {
  const lines = String(text ?? "").split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines.filter((l) => !/^\(node:\d+\) |^\(Use `node --trace-/.test(l));
};

/** What's wrong with one case's result, as a list; empty when it's right. */
function judge(name, want, got) {
  const problems = [];
  if (got.status !== want.exit) problems.push(`${name}: exited ${got.status ?? got.signal ?? got.error?.message}, want ${want.exit}`);
  for (const stream of ["stdout", "stderr"]) {
    const lines = linesOf(got[stream]);
    if (JSON.stringify(lines) !== JSON.stringify(want[stream])) {
      problems.push(`${name}: ${stream} was ${JSON.stringify(lines)}, want ${JSON.stringify(want[stream])}`);
    }
  }
  const log = `${got.stdout ?? ""}${got.stderr ?? ""}`;
  const { checks, summary } = readCounts(log);
  if (checks !== want.checks) problems.push(`${name}: the fleet would count ${checks}, want ${want.checks}`);
  if (summary !== "(no summary line)") problems.push(`${name}: printed a summary line the fleet reads (${summary}), and that's held for a ruling`);
  const cls = classify(got.status, log);
  if (cls !== want.cls) problems.push(`${name}: the fleet would class it ${cls}, want ${want.cls}`);
  return problems;
}

/** A case's own expected output, as a child that printed it would hand it back. */
const asGot = (want, change = {}) => ({
  status: want.exit,
  stdout: want.stdout.map((l) => `${l}\n`).join(""),
  stderr: want.stderr.map((l) => `${l}\n`).join(""),
  ...change,
});

function runAll() {
  let failed = false;
  const ok = (m) => console.log(`  ok    ${m}`);
  const fail = (m) => { console.error(`  FAIL  ${m}`); failed = true; };

  // 1. The copied counting tells a right line from a near miss.
  const nearMisses = [
    "  ok   three spaces after ok",
    " ok    one space before ok",
    "   ok    three spaces before ok",
    "\tok    a tab before ok",
    "  OK    capitals",
    "  FAIL a single space after FAIL",
    " FAIL  one space before FAIL",
    "  fail  lower case",
    "  FAILED  a longer word",
    "x  ok    not at the start of the line",
  ];
  const missed = readCounts(nearMisses.join("\n"));
  missed.checks === "0/0"
    ? ok(`the copied readCounts counts none of ${nearMisses.length} near-miss lines`)
    : fail(`the copied readCounts counted near-miss lines as ${missed.checks}, so it can't hold the prefixes`);
  const counted = readCounts(["  ok    a pass", "  FAIL  a fail", "  ok    another pass"].join("\n"));
  counted.checks === "2/3"
    ? ok("the copied readCounts counts the right prefixes (2/3 from two ok lines and a FAIL line)")
    : fail(`the copied readCounts counted two ok lines and a FAIL line as ${counted.checks}, want 2/3`);

  // 2. The copied class rule: console errors printed the old way (no FAIL
  // line, the shape 70 probes used) are a crash; the same run with one FAIL
  // line is a fail.
  const oldWay = "  ok    every other check passed\n\nconsole errors:\n  a plain console error\n";
  const oldClass = classify(1, oldWay);
  const newClass = classify(1, `${oldWay}  FAIL  console error: a plain console error\n`);
  oldClass === "crash" && newClass === "fail"
    ? ok("the copied class rule calls a red with no FAIL line a crash, and the same red with one a fail")
    : fail(`the copied class rule gave ${oldClass} without a FAIL line and ${newClass} with one, want crash and fail`);

  // 3. The judge passes a right result and refuses each planted wrong one.
  const rightOnes = Object.entries(CASES).filter(([name, want]) => judge(name, want, asGot(want)).length > 0);
  rightOnes.length === 0
    ? ok(`the judge passes each case's own expected output (${Object.keys(CASES).length} cases)`)
    : fail(`the judge refused a case's own expected output: ${rightOnes.map(([name]) => name).join(", ")}`);
  const allPassing = CASES["all passing"];
  const planted = [
    ["an ok line one space short", "all passing", asGot(allPassing, {
      stdout: asGot(allPassing).stdout.replace("  ok    a check\n", "  ok   a check\n"),
    })],
    ["a failing check that exits 0", "one failing check", asGot(CASES["one failing check"], { status: 0 })],
    ["console errors printed the old way, with no FAIL line", "console errors only", asGot(CASES["console errors only"], {
      stderr: "\nconsole errors:\n  a plain console error\n  pageerror: boom\n    at one <- two\n",
    })],
    ["a FAIL line with padding after the label", "one failing check", asGot(CASES["one failing check"], {
      stderr: `  FAIL  ${"the failing check".padEnd(34)} why it failed\n`,
    })],
    ["a summary line", "all passing", asGot(allPassing, {
      stdout: `${asGot(allPassing).stdout}PASS 5/5 checks on http://localhost:30000\n`,
    })],
    ["a reversed check that passed", "a reversed check throws", asGot(CASES["a reversed check throws"], {
      status: 0,
      stdout: '  ok    true\nTypeError: check(true, 42): names the call\ncounts 1 0\n',
      stderr: "",
    })],
    ["a reversed check that threw without a FAIL line", "a reversed check throws", asGot(CASES["a reversed check throws"], {
      status: 0,
      stderr: "",
    })],
  ];
  for (const [what, name, got] of planted) {
    judge(name, CASES[name], got).length > 0
      ? ok(`the judge refuses ${what}`)
      : fail(`the judge passed ${what}, so the cases below prove nothing`);
  }

  // 4. The cases, each in a child of its own.
  for (const [name, want] of Object.entries(CASES)) {
    const got = spawnSync(process.execPath, [SELF, "--case", name], { encoding: "utf8", timeout: 30000 });
    const problems = judge(name, want, got);
    if (problems.length === 0) ok(`${name}: exit ${want.exit}, the fleet counts ${want.checks} and classes it ${want.cls}`);
    for (const p of problems) fail(p);
  }

  console.log(failed ? "\nREPORTER SELF-TEST FAILED\n" : "\nreporter self-test passed\n");
  process.exitCode = failed ? 1 : 0;
}

const caseAt = process.argv.indexOf("--case");
if (caseAt === -1) {
  runAll();
} else {
  // A child: one planted case through a fresh report, then done()'s code. The
  // code is set rather than passed to process.exit, so the output is flushed
  // before the process ends.
  const report = createReport();
  CASES[process.argv[caseAt + 1]].run(report);
  process.exitCode = report.done();
}
