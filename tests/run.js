#!/usr/bin/env node
// ============================================================
// Test runner
// ============================================================
// These checks run the real web/js files in a Node vm with stubbed browser
// and Supabase surfaces. They exist for the parts of the app that are hard to
// reproduce by hand — a cold start landing on the wrong screen, and work that
// has to survive being written with no connection.
//
// No dependencies: `node tests/run.js`, or `npm test`.
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const dir = __dirname;
const files = fs
  .readdirSync(dir)
  .filter((name) => name.endsWith(".test.js"))
  .sort();

if (!files.length) {
  console.error("No *.test.js files found in " + dir);
  process.exit(1);
}

const results = [];
for (const file of files) {
  const started = Date.now();
  const run = spawnSync(process.execPath, [path.join(dir, file)], { encoding: "utf8" });
  const output = (run.stdout || "") + (run.stderr || "");
  const passed = run.status === 0;
  results.push({ file, passed, ms: Date.now() - started, output });
}

for (const result of results) {
  console.log((result.passed ? "PASS  " : "FAIL  ") + result.file + "  (" + result.ms + " ms)");
  if (!result.passed) {
    const lines = result.output.trimEnd().split("\n");
    console.log(lines.map((line) => "   " + line).join("\n"));
  }
}

const failed = results.filter((result) => !result.passed);
console.log("\n" + (results.length - failed.length) + "/" + results.length + " files passed");
process.exit(failed.length ? 1 : 0);
