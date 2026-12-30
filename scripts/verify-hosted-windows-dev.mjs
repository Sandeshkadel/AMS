#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const jobs = [
  ['Local Cloudflare relay signing, storage and integration checks', ['--prefix', 'relay', 'run', 'check']],
  ['Desktop identity, role and relay authorization checks', ['--prefix', 'desktop', 'run', 'check']],
  ['Frontend attendance + hosted sharing tests', ['--prefix', 'frontend', 'run', 'test:records']],
  ['Frontend lint', ['--prefix', 'frontend', 'run', 'lint']],
  ['Frontend production build', ['--prefix', 'frontend', 'run', 'build']],
];

for (const [label, args] of jobs) {
  process.stdout.write('\n==> ' + label + '\n');
  const run = process.platform === 'win32'
    ? spawnSync(process.env.ComSpec || 'cmd.exe',
      ['/d', '/s', '/c', 'npm ' + args.join(' ')], { stdio: 'inherit' })
    : spawnSync('npm', args, { stdio: 'inherit' });
  if (run.error || run.status !== 0) {
    console.error('Cloudflare Windows development gate failed: ' + label);
    if (run.error) console.error(run.error.message);
    process.exit(1);
  }
}
console.log('\nAMS CLOUDFLARE WINDOWS DEVELOPMENT GATE PASSED');
console.log('This does not replace Node22 Windows installer packaging, Cloudflare WSS or real K40 acceptance.');
