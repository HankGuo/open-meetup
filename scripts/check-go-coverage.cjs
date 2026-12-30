'use strict';

const { execFileSync } = require('node:child_process');

const profile = process.argv[2];
const minimum = Number(process.argv[3] || 75);
if (!profile || !Number.isFinite(minimum) || minimum < 0 || minimum > 100) {
  throw new Error('Usage: node scripts/check-go-coverage.cjs <profile> [minimum-percent]');
}

const report = execFileSync('go', ['tool', 'cover', `-func=${profile}`], { encoding: 'utf8' });
const match = report.match(/total:\s+\(statements\)\s+([\d.]+)%/);
if (!match) {
  throw new Error('Unable to read the total statement coverage from the Go report');
}
const coverage = Number(match[1]);
if (coverage < minimum) {
  throw new Error(`Go statement coverage ${coverage.toFixed(1)}% is below the ${minimum.toFixed(1)}% gate`);
}
console.log(`Go statement coverage: ${coverage.toFixed(1)}% (minimum ${minimum.toFixed(1)}%)`);
