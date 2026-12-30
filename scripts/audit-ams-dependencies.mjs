#!/usr/bin/env node
/**
 * Read-only lockfile-based npm audit collector for all AMS applications.
 * Does NOT run npm audit fix, npm install, migrations or live application code.
 * Writes a sanitized report (no private registry tokens or raw audit stdout)
 * under the ignored .local/security-audit directory.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const suites = ['.', 'backend', 'frontend', 'desktop', 'relay', 'bridge-desktop'];
const modes = [{ key: 'all', args: [] }, { key: 'production', args: ['--omit=dev'] }];
if (process.argv.includes('--help')) {
  console.log('Run: node scripts/audit-ams-dependencies.mjs');
  console.log('Read-only npm audit for six AMS lockfiles; requires network access to npm registry.');
  process.exit(0);
}
if (process.argv.length > 2) {
  console.error('Unsupported arguments. Use --help for usage.');
  process.exit(2);
}
const result = {
  generated_at: new Date().toISOString(),
  scope: 'AMS only',
  node_version: process.version,
  note: 'Registry advisories are not automatically evidence of reachable production exploits.',
  results: [],
};
let unavailable = false;
for (const suite of suites) {
  const dir = resolve(root, suite);
  if (!existsSync(join(dir, 'package-lock.json'))) {
    result.results.push({ workspace: suite, error: 'package-lock.json absent', status: 'unavailable' });
    unavailable = true;
    continue;
  }
  for (const mode of modes) {
    process.stdout.write(`Auditing ${suite} (${mode.key})...\n`);
    // Windows .cmd launch through cmd.exe with a fixed, non-user-supplied
    // command string. Avoid shell:true with an argument array (DEP0190).
    // No package or registry-derived input is interpolated into this command.
    const onWindows = process.platform === 'win32';
    const auditCommand = mode.key === 'production'
      ? 'npm.cmd audit --json --omit=dev'
      : 'npm.cmd audit --json';
    const proc = spawnSync(onWindows ? (process.env.ComSpec || 'cmd.exe') : 'npm',
      onWindows ? ['/d', '/s', '/c', auditCommand] : ['audit', '--json', ...mode.args],
      {
        cwd: dir,
        env: { ...process.env, npm_config_audit: 'true' },
        encoding: 'utf8',
        timeout: 120000,
        maxBuffer: 16 * 1024 * 1024,
        shell: false,
        windowsHide: true,
      });
    let payload;
    try { payload = JSON.parse(proc.stdout || ''); } catch (_) { /* network or npm failure */ }
    if (!payload || !payload.metadata?.vulnerabilities || !payload.vulnerabilities) {
      result.results.push({ workspace: suite, mode: mode.key, status: 'unavailable',
        error: proc.error?.code || (proc.signal ? 'timeout' : 'npm audit did not return a valid JSON report') });
      unavailable = true;
      continue;
    }
    const advisories = Object.entries(payload.vulnerabilities).map(([name, entry]) => {
      const fix = entry.fixAvailable;
      return {
        name,
        severity: entry.severity,
        direct: entry.isDirect === true,
        range: typeof entry.range === 'string' ? entry.range : null,
        affected_via: (entry.via || []).map((item) => typeof item === 'string' ? item : item?.name).filter(Boolean),
        fix_available: Boolean(fix),
        breaking_fix: typeof fix === 'object' && fix?.isSemVerMajor === true,
      };
    }).sort((a, b) => {
      const severity = { critical: 0, high: 1, moderate: 2, low: 3 };
      return (severity[a.severity] ?? 9) - (severity[b.severity] ?? 9) || a.name.localeCompare(b.name);
    });
    result.results.push({
      workspace: suite,
      mode: mode.key,
      status: 'review_required',
      counts: payload.metadata.vulnerabilities,
      advisories,
    });
  }
}
const destination = join(root, '.local', 'security-audit');
mkdirSync(destination, { recursive: true, mode: 0o700 });
const file = join(destination, `ams-audit-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(file, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
console.log('\nAMS dependency audit summary:');
for (const item of result.results) {
  if (item.status === 'unavailable') {
    console.log(`  ${item.workspace}/${item.mode || 'lockfile'}: UNAVAILABLE (${item.error})`);
  } else {
    const v = item.counts;
    console.log(`  ${item.workspace}/${item.mode}: critical ${v.critical || 0}, high ${v.high || 0}, moderate ${v.moderate || 0}, low ${v.low || 0}`);
  }
}
console.log('Sanitized review report: ' + file);
if (unavailable) {
  console.error('One or more audits unavailable. Do not claim security clearance.');
  process.exitCode = 2;
}
