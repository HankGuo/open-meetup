'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const skippedDirectories = new Set(['.git', '.tmp', 'node_modules', 'dist', 'pb_data', '.logs']);
const files = [];

function collect(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && !skippedDirectories.has(entry.name)) {
      collect(path.join(directory, entry.name));
    } else if (
      entry.isFile() &&
      entry.name.toLowerCase().endsWith('.md') &&
      entry.name !== 'THIRD_PARTY_NOTICES.md'
    ) {
      files.push(path.join(directory, entry.name));
    }
  }
}

collect(root);
const broken = [];
for (const file of files) {
  const markdown = fs.readFileSync(file, 'utf8');
  for (const match of markdown.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
    let target = match[1].trim();
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
    target = target.split(/\s+/)[0].split('#')[0];
    if (!target || /^[a-z][a-z\d+.-]*:/i.test(target)) continue;
    let decoded;
    try {
      decoded = decodeURIComponent(target);
    } catch {
      broken.push(`${path.relative(root, file)}: invalid URL encoding ${target}`);
      continue;
    }
    const destination = path.resolve(path.dirname(file), decoded);
    if (!destination.startsWith(root + path.sep) || !fs.existsSync(destination)) {
      broken.push(`${path.relative(root, file)}: ${target}`);
    }
  }
}

if (broken.length) {
  console.error(`Broken local Markdown links:\n${broken.join('\n')}`);
  process.exitCode = 1;
} else {
  console.log(`PASS: local links in ${files.length} Markdown files resolve.`);
}
