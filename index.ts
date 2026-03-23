#!/usr/bin/env bun

import { $ } from "bun";
import { readdir } from "node:fs/promises";
import { join, dirname, basename } from "node:path";

// ── Types ──────────────────────────────────────────────────────────────

type InstallType = "npm" | "binary";

interface CliInfo {
  type: InstallType;
  path: string; // path to cli.js (npm) or the binary (Homebrew)
  version: string;
}

// ── Constants ──────────────────────────────────────────────────────────

const PATCH_MARKER = "/* claude-vn-patch */";

// ── npm patterns (cli.js) ──
// In cli.js: includes() uses raw DEL byte, regex uses literal \x7f
const DEL = "\x7f";

const NPM_BUG_PATTERN = [
  `if(!n.backspace&&!n.delete&&a.includes("${DEL}")){`,
  `let J6=(a.match(/\\x7f/g)||[]).length,f6=R;`,
  `for(let Z6=0;Z6<J6;Z6++)`,
  `f6=f6.deleteTokenBefore()??f6.backspace();`,
  `if(!R.equals(f6)){if(R.text!==f6.text)q(f6.text);E(f6.offset)}`,
  `AF6(),qF6();return}`,
].join("");

const NPM_FIX_PATTERN = [
  `if(!n.backspace&&!n.delete&&a.includes("${DEL}")){`,
  `${PATCH_MARKER}`,
  `let f6=R;`,
  `for(let Z6=0;Z6<a.length;Z6++){`,
  `let ch=a.charCodeAt(Z6);`,
  `if(ch===127||ch===8)f6=f6.deleteTokenBefore()??f6.backspace();`,
  `else f6=f6.insert(a[Z6])}`,
  `if(!R.equals(f6)){if(R.text!==f6.text)q(f6.text);E(f6.offset)}`,
  `AF6(),qF6();return}`,
].join("");

// ── Binary patterns (Homebrew compiled Bun binary) ──
// In the binary: both includes and regex use escaped \x7F / \x7f (literal chars in source)
// Variable names differ: r/o/w_/W_/L/J_/T/y/pg_/Bg_ instead of n/a/J6/f6/R/Z6/q/E/AF6/qF6
// Must be exactly same byte length (237 bytes) for binary patching.

const BIN_BUG_PATTERN = Buffer.from(
  'if(!r.backspace&&!r.delete&&o.includes("\\x7F")){' +
    "let w_=(o.match(/\\x7f/g)||[]).length,W_=L;" +
    "for(let J_=0;J_<w_;J_++)" +
    "W_=W_.deleteTokenBefore()??W_.backspace();" +
    "if(!L.equals(W_)){if(L.text!==W_.text)T(W_.text);y(W_.offset)}" +
    "pg_(),Bg_();return}"
);

// Same-length fix: uses for-of loop, padded with spaces before return
const BIN_FIX_PATTERN = Buffer.from(
  'if(!r.backspace&&!r.delete&&o.includes("\\x7F")){' +
    'let W_=L;for(var c of o)c=="\\x7F"?' +
    "W_=W_.deleteTokenBefore()??W_.backspace():" +
    "W_=W_.insert(c);" +
    "if(!L.equals(W_)){if(L.text!==W_.text)T(W_.text);y(W_.offset)}" +
    "pg_(),Bg_();                return}"
);

// Sanity check: binary patterns must be same length
if (BIN_BUG_PATTERN.length !== BIN_FIX_PATTERN.length) {
  throw new Error(
    `Binary pattern length mismatch: bug=${BIN_BUG_PATTERN.length}, fix=${BIN_FIX_PATTERN.length}`
  );
}

// ── Colors ─────────────────────────────────────────────────────────────

const color = (t: string, code: number) => `\x1b[${code}m${t}\x1b[0m`;
const green = (t: string) => color(t, 32);
const red = (t: string) => color(t, 31);
const yellow = (t: string) => color(t, 33);
const dim = (t: string) => color(t, 2);
const bold = (t: string) => color(t, 1);
const cyan = (t: string) => color(t, 36);

const OK = green("✓");
const FAIL = red("✗");
const WARN = yellow("!");

// ── Helpers ────────────────────────────────────────────────────────────

const MACHO_MAGICS = [0xfeedface, 0xfeedfacf, 0xcafebabe, 0xcefaedfe, 0xcffaedfe];

async function isMachO(filePath: string): Promise<boolean> {
  try {
    const slice = await Bun.file(filePath).slice(0, 4).arrayBuffer();
    const view = new DataView(slice);
    const magic = view.getUint32(0, false);
    return MACHO_MAGICS.includes(magic);
  } catch {
    return false;
  }
}

async function findCli(): Promise<CliInfo> {
  // 1. Find claude binary
  const which = await $`which claude`.text().catch(() => "");
  const claudePath = which.trim();
  if (!claudePath) {
    throw new Error(
      `${FAIL} Could not find 'claude' in PATH.\n` +
        `  Install Claude Code first.`
    );
  }

  // 2. Resolve symlinks
  let resolved = claudePath;
  try {
    resolved = (await $`readlink -f ${claudePath}`.text()).trim();
  } catch {
    try {
      resolved = (await $`realpath ${claudePath}`.text()).trim();
    } catch {
      resolved = claudePath;
    }
  }

  // 3. Check if it's a compiled binary (Mach-O)
  if (await isMachO(resolved)) {
    // Homebrew / compiled binary
    const version = await getVersionFromBinary(resolved);
    return { type: "binary", path: resolved, version };
  }

  // 4. npm install — look for cli.js
  const dir = dirname(resolved);
  const candidates = [
    join(dir, "cli.js"),
    join(dir, "..", "lib", "node_modules", "@anthropic-ai", "claude-code", "cli.js"),
    join(dir, "..", "lib", "cli.js"),
    resolved,
  ];
  try {
    const npmRoot = (await $`npm root -g`.text()).trim();
    candidates.push(join(npmRoot, "@anthropic-ai", "claude-code", "cli.js"));
  } catch {}

  for (const candidate of candidates) {
    try {
      const f = Bun.file(candidate);
      if ((await f.exists()) && f.size > 1_000_000) {
        const version = await getVersion(candidate);
        return { type: "npm", path: candidate, version };
      }
    } catch {}
  }

  throw new Error(
    `${FAIL} Could not find Claude Code CLI files.\n` +
      `  Checked:\n` +
      candidates.map((c) => `    - ${dim(c)}`).join("\n")
  );
}

async function getVersion(cliJsPath: string): Promise<string> {
  const pkgPath = join(dirname(cliJsPath), "package.json");
  try {
    return (await Bun.file(pkgPath).json()).version || "unknown";
  } catch {
    return "unknown";
  }
}

async function getVersionFromBinary(binaryPath: string): Promise<string> {
  // Try to extract version from the Homebrew path pattern
  const match = binaryPath.match(/claude-code\/([0-9.]+)\//);
  if (match) return match[1];
  // Try running claude --version
  try {
    const out = (await $`${binaryPath} --version`.text()).trim();
    return out.replace(/^claude-code\s+/i, "");
  } catch {
    return "unknown";
  }
}

function timestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return [
    d.getFullYear(),
    pad(d.getMonth() + 1),
    pad(d.getDate()),
    "-",
    pad(d.getHours()),
    pad(d.getMinutes()),
    pad(d.getSeconds()),
  ].join("");
}

async function listBackups(dir: string, prefix: string): Promise<string[]> {
  try {
    const entries = await readdir(dir);
    return entries.filter((e) => e.startsWith(`${prefix}.backup.`)).sort();
  } catch {
    return [];
  }
}

async function confirm(message: string): Promise<boolean> {
  process.stdout.write(`${message} ${dim("[y/N]")} `);
  for await (const line of console) {
    const answer = line.trim().toLowerCase();
    return answer === "y" || answer === "yes";
  }
  return false;
}

// ── npm patching (text replacement on cli.js) ──────────────────────────

function npmIsPatched(content: string): boolean {
  return content.includes(PATCH_MARKER);
}

function npmHasBug(content: string): boolean {
  return content.includes(NPM_BUG_PATTERN);
}

// ── Binary patching (same-length byte replacement) ─────────────────────

function bufferIndexOfAll(haystack: Buffer, needle: Buffer): number[] {
  const positions: number[] = [];
  let idx = 0;
  while (true) {
    idx = haystack.indexOf(needle, idx);
    if (idx === -1) break;
    positions.push(idx);
    idx += 1;
  }
  return positions;
}

function binIsPatched(data: Buffer): boolean {
  return data.indexOf(BIN_FIX_PATTERN) !== -1;
}

function binHasBug(data: Buffer): boolean {
  return data.indexOf(BIN_BUG_PATTERN) !== -1;
}

// ── Commands ───────────────────────────────────────────────────────────

async function cmdPatch() {
  const cli = await findCli();

  console.log(`  ${dim("Type:")}    ${cli.type === "binary" ? "Homebrew (compiled binary)" : "npm (cli.js)"}`);
  console.log(`  ${dim("Path:")}    ${dim(cli.path)}`);
  console.log(`  ${dim("Version:")} ${cli.version}`);
  console.log();

  if (cli.type === "npm") {
    const content = await Bun.file(cli.path).text();

    if (npmIsPatched(content)) {
      console.log(`  ${OK} Already patched. Nothing to do.`);
      return;
    }
    if (!npmHasBug(content)) {
      printPatternNotFound();
      return;
    }

    printExplanation();
    if (!(await confirm(`  ${WARN} Apply patch?`))) {
      console.log(`  Cancelled.`);
      return;
    }

    const backupName = `cli.js.backup.${timestamp()}`;
    const backupPath = join(dirname(cli.path), backupName);
    await Bun.write(backupPath, content);
    console.log(`  ${OK} Backup: ${dim(backupPath)}`);

    const patched = content.replace(NPM_BUG_PATTERN, NPM_FIX_PATTERN);
    await Bun.write(cli.path, patched);

    printSuccess();
  } else {
    // Binary patching
    const data = Buffer.from(await Bun.file(cli.path).arrayBuffer());

    if (binIsPatched(data)) {
      console.log(`  ${OK} Already patched. Nothing to do.`);
      return;
    }
    if (!binHasBug(data)) {
      printPatternNotFound();
      return;
    }

    const positions = bufferIndexOfAll(data, BIN_BUG_PATTERN);
    console.log(`  Found bug pattern at ${positions.length} location(s) in binary.`);

    printExplanation();
    if (!(await confirm(`  ${WARN} Apply patch?`))) {
      console.log(`  Cancelled.`);
      return;
    }

    const name = basename(cli.path);
    const backupName = `${name}.backup.${timestamp()}`;
    const backupPath = join(dirname(cli.path), backupName);
    await Bun.write(backupPath, data);
    console.log(`  ${OK} Backup: ${dim(backupPath)}`);

    // Replace all occurrences
    const patched = Buffer.from(data);
    for (const pos of positions) {
      BIN_FIX_PATTERN.copy(patched, pos);
    }
    await Bun.write(cli.path, patched);
    console.log(`  ${OK} Patched ${positions.length} location(s).`);

    // Re-sign the binary (macOS requires valid signature)
    try {
      await $`codesign --force --sign - ${cli.path}`.quiet();
      console.log(`  ${OK} Re-signed binary with ad-hoc signature.`);
    } catch {
      console.log(`  ${WARN} Could not re-sign binary. You may need to run:`);
      console.log(`    ${cyan(`codesign --force --sign - "${cli.path}"`)}`);
    }

    // Remove macOS quarantine attribute (Gatekeeper blocks modified binaries)
    try {
      await $`xattr -dr com.apple.quarantine ${cli.path}`.quiet();
      console.log(`  ${OK} Removed macOS quarantine attribute.`);
    } catch {
      // Not quarantined or xattr not available — ignore
    }

    printSuccess();
  }
}

async function cmdRestore() {
  const cli = await findCli();
  const dir = dirname(cli.path);
  const name = basename(cli.path);
  const prefix = cli.type === "npm" ? "cli.js" : name;
  const backups = await listBackups(dir, prefix);

  if (backups.length === 0) {
    console.log(`  ${FAIL} No backups found in ${dim(dir)}`);
    return;
  }

  let chosen: string;

  if (backups.length === 1) {
    chosen = backups[0];
    console.log(`  Found backup: ${cyan(chosen)}`);
  } else {
    console.log(`  ${bold("Available backups:")}\n`);
    backups.forEach((b, i) => {
      const ts = b.replace(`${prefix}.backup.`, "");
      console.log(`    ${dim(`[${i + 1}]`)} ${ts}`);
    });
    console.log();
    process.stdout.write(`  Select backup number ${dim(`[1-${backups.length}]`)}: `);
    let selection = "";
    for await (const line of console) {
      selection = line.trim();
      break;
    }
    const idx = parseInt(selection, 10) - 1;
    if (isNaN(idx) || idx < 0 || idx >= backups.length) {
      console.log(`  ${FAIL} Invalid selection.`);
      return;
    }
    chosen = backups[idx];
  }

  if (!(await confirm(`  ${WARN} Restore from ${cyan(chosen)}?`))) {
    console.log(`  Cancelled.`);
    return;
  }

  const backupPath = join(dir, chosen);
  const backupContent = await Bun.file(backupPath).arrayBuffer();
  await Bun.write(cli.path, backupContent);
  console.log(`  ${OK} Restored from ${dim(chosen)}`);

  // Re-sign if binary
  if (cli.type === "binary") {
    try {
      await $`codesign --force --sign - ${cli.path}`.quiet();
      console.log(`  ${OK} Re-signed binary.`);
    } catch {
      console.log(`  ${WARN} Could not re-sign. Run: ${cyan(`codesign --force --sign - "${cli.path}"`)}`);
    }

    // Remove macOS quarantine attribute
    try {
      await $`xattr -dr com.apple.quarantine ${cli.path}`.quiet();
      console.log(`  ${OK} Removed macOS quarantine attribute.`);
    } catch {}
  }
}

async function cmdStatus() {
  const cli = await findCli();
  const dir = dirname(cli.path);
  const name = basename(cli.path);
  const prefix = cli.type === "npm" ? "cli.js" : name;
  const backups = await listBackups(dir, prefix);

  console.log(`  ${dim("Type:")}       ${cli.type === "binary" ? "Homebrew (compiled binary)" : "npm (cli.js)"}`);
  console.log(`  ${dim("Path:")}       ${dim(cli.path)}`);
  console.log(`  ${dim("Version:")}    ${cli.version}`);

  let patched: boolean;
  let hasBug: boolean;

  if (cli.type === "npm") {
    const content = await Bun.file(cli.path).text();
    patched = npmIsPatched(content);
    hasBug = npmHasBug(content);
  } else {
    const data = Buffer.from(await Bun.file(cli.path).arrayBuffer());
    patched = binIsPatched(data);
    hasBug = binHasBug(data);
  }

  if (patched) {
    console.log(`  ${dim("Patch:")}      ${OK} ${green("applied")}`);
  } else if (hasBug) {
    console.log(`  ${dim("Patch:")}      ${FAIL} ${red("not applied")} ${dim("(bug pattern found)")}`);
  } else {
    console.log(`  ${dim("Patch:")}      ${WARN} ${yellow("unknown")} ${dim("(pattern changed — Claude Code may have updated)")}`);
  }

  if (backups.length > 0) {
    console.log(`  ${dim("Backups:")}    ${backups.length}`);
    backups.forEach((b) => {
      const ts = b.replace(`${prefix}.backup.`, "");
      console.log(`               ${dim(ts)}`);
    });
  } else {
    console.log(`  ${dim("Backups:")}    none`);
  }
}

async function cmdCheck() {
  const cli = await findCli();

  console.log(`  ${dim("Type:")}    ${cli.type === "binary" ? "Homebrew (compiled binary)" : "npm (cli.js)"}`);
  console.log(`  ${dim("Path:")}    ${dim(cli.path)}`);
  console.log(`  ${dim("Version:")} ${cli.version}`);
  console.log();

  let patched: boolean;
  let hasBug: boolean;

  if (cli.type === "npm") {
    const content = await Bun.file(cli.path).text();
    patched = npmIsPatched(content);
    hasBug = npmHasBug(content);
  } else {
    const data = Buffer.from(await Bun.file(cli.path).arrayBuffer());
    patched = binIsPatched(data);
    hasBug = binHasBug(data);
  }

  if (patched) {
    console.log(`  ${OK} Already patched.`);
  } else if (hasBug) {
    console.log(`  ${WARN} Bug pattern found. Run ${cyan("claude-vn-patch patch")} to fix.`);
  } else {
    console.log(
      `  ${FAIL} Bug pattern not found and not patched.\n` +
        `  Claude Code may have updated its internals.\n` +
        `  Check for a newer version of this tool.`
    );
  }
}

// ── Shared output ──────────────────────────────────────────────────────

function printExplanation() {
  console.log(`\n  ${bold("What will be changed:")}`);
  console.log(`  The input handler currently drops Vietnamese characters sent by IME.`);
  console.log(`  The patch replaces the backspace-only loop with a char-by-char loop`);
  console.log(`  that processes both backspaces ${bold("and")} inserts remaining text.\n`);
}

function printPatternNotFound() {
  console.log(
    `  ${FAIL} Bug pattern not found.\n` +
      `  Claude Code may have been updated and the code has changed.\n\n` +
      `  ${WARN} Check for a newer version of this tool, or open an issue:\n` +
      `    ${cyan("https://github.com/anthropics/claude-code/issues")}`
  );
}

function printSuccess() {
  console.log(`  ${OK} Patched! Vietnamese IME input should now work correctly.`);
  console.log(`\n  ${dim("Note: If Claude Code updates, the patch may be overwritten.")}`);
  console.log(`  ${dim("Run")} ${cyan("claude-vn-patch check")} ${dim("after updates to verify.")}`);
}

function cmdHelp() {
  console.log(`
  ${bold("claude-vn-patch")} — Fix Vietnamese IME input in Claude Code CLI

  ${bold("Usage:")} claude-vn-patch <command>

  ${bold("Commands:")}
    ${cyan("patch")}     Find Claude CLI, back up, and apply the fix
    ${cyan("restore")}   Restore from the most recent backup
    ${cyan("status")}    Show CLI path, version, patch status, backups
    ${cyan("check")}     Dry run — check if the bug pattern exists
    ${cyan("help")}      Show this help message

  ${bold("What it does:")}
    Vietnamese IMEs (Unikey/OpenKey) send backspace + replacement text.
    Claude Code processes backspaces but drops the replacement text.
    This tool patches the input handler to process each character
    individually — backspaces delete, everything else gets inserted.

  ${bold("Supports:")}
    ${dim("•")} npm install ${dim("(patches cli.js)")}
    ${dim("•")} Homebrew    ${dim("(binary patch + re-sign)")}
`);
}

// ── Main ───────────────────────────────────────────────────────────────

const command = Bun.argv[2] || "help";

try {
  console.log();
  switch (command) {
    case "patch":
      await cmdPatch();
      break;
    case "restore":
      await cmdRestore();
      break;
    case "status":
      await cmdStatus();
      break;
    case "check":
      await cmdCheck();
      break;
    case "help":
    case "--help":
    case "-h":
      cmdHelp();
      break;
    default:
      console.log(`  ${FAIL} Unknown command: ${command}`);
      cmdHelp();
      process.exit(1);
  }
  console.log();
} catch (err: any) {
  console.log(`\n  ${err.message}\n`);
  process.exit(1);
}
