/// <reference types="node" />
// AC-ND1: the focus ring guard (cleanupC2FocusOutline.test.ts) must flag outline-none,
// outline-hidden and outline-0 behind any Tailwind variant prefix and with the important
// modifier before or after the utility.
//
// The guard is checked at its own boundary: a copy of it runs in a throwaway project whose
// source tree holds the forms below, and the test reads which lines it reported.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CLIENT_DIR = path.resolve(__dirname, "../..");
const GUARD_FILE = path.join(CLIENT_DIR, "src/__tests__/cleanupC2FocusOutline.test.ts");
const VITEST_BIN = path.join(CLIENT_DIR, "node_modules/vitest/vitest.mjs");

// Each line goes into the scanned component; the guard must report every one.
const FLAGGED_FORMS: Array<[string, string]> = [
  ["named group variant", 'className="group-hover/item:outline-none"'],
  ["named peer variant", 'className="px-2 peer-focus/field:outline-hidden"'],
  ["data attribute variant", 'className="data-[state=open]:outline-hidden"'],
  ["arbitrary selector variant", 'className="[&>input]:outline-0"'],
  ["aria variant", 'className="aria-invalid:outline-none"'],
  ["stacked variants with a named group", "className={`md:group-hover/item:outline-none text-sm`}"],
  ["important before the utility", 'className="!outline-none"'],
  ["important after the utility", 'className="outline-none!"'],
  ["important before, behind a variant", 'className="focus:!outline-0"'],
  ["important after, behind a variant", 'className="hover:outline-hidden!"'],
  ["important before, behind a data variant", 'className="data-[state=open]:!outline-none"'],
  ["important after, behind an arbitrary variant", 'className="[&>input]:outline-0!"'],
  ["single quoted, in cn()", "cn('text-sm', 'aria-invalid:!outline-none')"],
];

// Lines the guard must leave alone, so a wider pattern does not flag everything.
const ALLOWED_FORMS: string[] = [
  'className="outline-2"',
  'className="outline-offset-0"',
  'className="group-hover/item:outline-2"',
  'className="data-[state=open]:outline-offset-0"',
  'className="!outline-2"',
  'className="outline-offset-2!"',
  'className="[&>input]:outline-dashed"',
];

let workDir = "";
let flagged: string[] = [];
let cleanRunPassed = false;
let runOutput = "";

function runGuard(srcFiles: Record<string, string>): { status: number | null; output: string } {
  const root = mkdtempSync(path.join(workDir, "run-"));
  mkdirSync(path.join(root, "src/__tests__"), { recursive: true });
  copyFileSync(GUARD_FILE, path.join(root, "src/__tests__/guard.test.ts"));
  for (let i = 0; i < 12; i += 1) {
    writeFileSync(
      path.join(root, `src/Clean${i}.tsx`),
      `export function Clean${i}() {\n  return <div className="outline-2 px-2" />;\n}\n`,
    );
  }
  for (const [name, body] of Object.entries(srcFiles)) {
    writeFileSync(path.join(root, "src", name), body);
  }
  writeFileSync(path.join(root, "vitest.config.mjs"), "export default {};\n");
  const result = spawnSync(
    process.execPath,
    [VITEST_BIN, "run", "--root", root, "--config", path.join(root, "vitest.config.mjs")],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" },
      timeout: 120_000,
    },
  );
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

beforeAll(() => {
  expect(existsSync(GUARD_FILE)).toBe(true);
  expect(existsSync(VITEST_BIN)).toBe(true);
  // Under node_modules, so the main client run never collects the copied guard.
  const base = path.join(CLIENT_DIR, "node_modules/.focus-guard-check");
  mkdirSync(base, { recursive: true });
  workDir = mkdtempSync(path.join(base, "w-"));

  const clean = runGuard({ "index.css": ".good:focus { outline: 2px solid currentColor; }" });
  cleanRunPassed = clean.status === 0;

  const lines = [
    "export function Forms() {",
    "  return null;",
    "}",
    ...FLAGGED_FORMS.map(([, line]) => `// ${line}`),
    ...ALLOWED_FORMS.map((line) => `// ${line}`),
  ];
  writeFileSync(path.join(workDir, "forms.txt"), lines.join("\n"));
  const run = runGuard({
    "index.css": ".bad:focus-visible { outline: none; }",
    "Forms.tsx": `${lines.join("\n")}\n`,
  });
  runOutput = run.output;
  flagged = Array.from(run.output.matchAll(/Forms\.tsx:(\d+)/g), (m) => m[1] ?? "");
}, 240_000);

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

function lineOf(text: string): string {
  const lines = readFileSync(path.join(workDir, "forms.txt"), "utf8").split("\n");
  return String(lines.indexOf(`// ${text}`) + 1);
}

describe("focus ring guard covers every Tailwind variant form (AC-ND1)", () => {
  it("passes on a source tree with no outline utility", () => {
    expect(cleanRunPassed, runOutput).toBe(true);
  });

  it.each(FLAGGED_FORMS)("flags the %s form", (_label, line) => {
    expect(flagged, `${line}\n${runOutput}`).toContain(lineOf(line));
  });

  it.each(ALLOWED_FORMS)("does not flag %s", (line) => {
    expect(flagged).not.toContain(lineOf(line));
  });

  describe("its self-check has a sample of each form", () => {
    const guard = readFileSync(GUARD_FILE, "utf8");
    const forms: Array<[string, RegExp]> = [
      ["group-hover/item: variant", /group-hover\/item:!?outline-(?:none|hidden|0)/],
      ["data-[state=open]: variant", /data-\[state=open\]:!?outline-(?:none|hidden|0)/],
      ["[&>input]: variant", /\[&>input\]:!?outline-(?:none|hidden|0)/],
      ["aria-invalid: variant", /aria-invalid:!?outline-(?:none|hidden|0)/],
      ["important before the utility", /!outline-(?:none|hidden|0)(?![\w-])/],
      ["important after the utility", /outline-(?:none|hidden|0)!/],
    ];
    it.each(forms)("has a sample of the %s", (_label, pattern) => {
      expect(guard).toMatch(pattern);
    });
  });
});

it("flags removed outlines in the stylesheet as well as in the components", () => {
  expect(runOutput).toContain(".bad:focus-visible");
});
