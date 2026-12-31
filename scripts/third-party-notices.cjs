'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const temporary = path.join(root, '.tmp', 'open-meetup-license-input');
const goLicensesDir = path.join(root, '.tmp', 'go-licenses-bin');
const options = { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 };

// Scan a fixed OS/arch matrix so macOS and Linux checkouts emit the same Go notices.
const goPlatforms = [
  ['linux', 'amd64'],
  ['linux', 'arm64'],
  ['darwin', 'amd64'],
  ['darwin', 'arm64'],
  ['windows', 'amd64'],
];

function readJSON(file) {
  return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
}

function run(command, args, extra = {}) {
  return execFileSync(command, args, {
    ...options,
    ...extra,
    env: { ...process.env, ...(extra.env ?? {}) },
  });
}

function hostGoEnv() {
  const goos = { linux: 'linux', darwin: 'darwin', win32: 'windows' }[process.platform];
  const goarch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
  if (!goos || !goarch) {
    throw new Error(`Unsupported host for license generation: ${process.platform}/${process.arch}`);
  }
  return { GOOS: goos, GOARCH: goarch };
}

function runtimeManifest() {
  const lock = readJSON('package-lock.json');
  const rootPackage = readJSON('package.json');
  const dependencies = {};
  for (const manifestPath of [
    'package.json',
    ...(rootPackage.workspaces ?? []).map((dir) => `${dir}/package.json`),
  ]) {
    const manifest = readJSON(manifestPath);
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      const installed = lock.packages[`node_modules/${name}`];
      if (!installed?.version) throw new Error(`Missing locked runtime dependency: ${name}`);
      dependencies[name] = installed.version;
    }
  }
  return {
    name: 'open-meetup-license-input',
    version: '1.0.0',
    private: true,
    dependencies: Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b))),
  };
}

function splitPackageId(id) {
  const separator = id.startsWith('@') ? id.indexOf('@', 1) : id.lastIndexOf('@');
  if (separator <= 0) throw new Error(`Unrecognized package id: ${id}`);
  return { name: id.slice(0, separator), version: id.slice(separator + 1) };
}

function lockfileEntries(lock, name, version) {
  return Object.entries(lock.packages ?? {})
    .filter(([packagePath, meta]) => {
      if (!packagePath) return false;
      return packagePath.split('node_modules/').pop() === name && meta.version === version;
    })
    .map(([, meta]) => meta);
}

function isPlatformSpecificOptional(lock, packageId) {
  const { name, version } = splitPackageId(packageId);
  const entries = lockfileEntries(lock, name, version);
  return (
    entries.length > 0 &&
    entries.every((meta) => meta.optional && (Array.isArray(meta.os) || Array.isArray(meta.cpu)))
  );
}

function npmNotices() {
  const lock = readJSON('package-lock.json');
  fs.mkdirSync(temporary, { recursive: true });
  fs.writeFileSync(path.join(temporary, 'package.json'), JSON.stringify(runtimeManifest(), null, 2));
  fs.symlinkSync(
    path.join(root, 'node_modules'),
    path.join(temporary, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  try {
    const output = run('npm', [
      'exec',
      '--yes',
      '--package=license-checker@25.0.1',
      '--',
      'license-checker',
      '--start',
      temporary,
      '--production',
      '--json',
    ]);
    const packages = JSON.parse(output);
    return Object.entries(packages)
      .filter(([name]) => !name.startsWith('open-meetup-license-input@'))
      .filter(([name]) => !isPlatformSpecificOptional(lock, name))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, info]) => {
        if (!info.licenseFile || !fs.existsSync(info.licenseFile)) {
          throw new Error(`Missing license text for ${name}`);
        }
        const license = Array.isArray(info.licenses) ? info.licenses.join(' OR ') : info.licenses;
        const source = info.repository || `https://www.npmjs.com/package/${name}`;
        return `## ${name}\n\nLicense: ${license}\nSource: ${source}\n\n${fs.readFileSync(info.licenseFile, 'utf8')}\n`;
      })
      .join('\n');
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

function parseGoSections(report) {
  const sections = [];
  let current = null;
  for (const line of report.split('\n')) {
    if (/^## .+ @ /.test(line)) {
      if (current) sections.push(current);
      current = { heading: line, lines: [line] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) sections.push(current);
  return sections.map((section) => ({
    heading: section.heading,
    text: `${section.lines.join('\n').replace(/\s+$/, '')}\n`,
  }));
}

function goLicensesBinary() {
  fs.mkdirSync(goLicensesDir, { recursive: true });
  const binary = path.join(goLicensesDir, process.platform === 'win32' ? 'go-licenses.exe' : 'go-licenses');
  run('go', ['install', 'github.com/google/go-licenses@v1.6.0'], {
    env: { ...hostGoEnv(), GOBIN: goLicensesDir },
  });
  if (!fs.existsSync(binary)) throw new Error(`Failed to install go-licenses at ${binary}`);
  return binary;
}

function goNotices() {
  const binary = goLicensesBinary();
  const merged = new Map();
  for (const [goos, goarch] of goPlatforms) {
    const report = run(
      binary,
      ['report', '.', '--ignore', 'modernc.org/mathutil', '--template', 'scripts/go-licenses.tmpl'],
      { env: { GOOS: goos, GOARCH: goarch } },
    );
    for (const section of parseGoSections(report)) {
      const existing = merged.get(section.heading);
      if (existing && existing !== section.text) {
        throw new Error(`Go license text for ${section.heading} differs on ${goos}/${goarch}`);
      }
      merged.set(section.heading, section.text);
    }
  }
  const report = [...merged.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, text]) => text)
    .join('\n');
  const module = JSON.parse(run('go', ['list', '-m', '-json', 'modernc.org/mathutil'], { env: hostGoEnv() }));
  const license = fs.readFileSync(path.join(module.Dir, 'LICENSE'), 'utf8');
  const supplement = `## modernc.org/mathutil @ ${module.Version}\n\nLicense: BSD-3-Clause\nSource: https://pkg.go.dev/modernc.org/mathutil@${module.Version}?tab=licenses\n\n${license}\n`;
  const combined = `${report}\n${supplement}`;
  if (/^License: Unknown$/m.test(combined)) throw new Error('Unresolved Go dependency license');
  return combined;
}

const header = `# Third-party notices\n\nGenerated by \`npm run licenses\` from locked Go and npm dependencies. Review license obligations when redistributing the binary or source bundle.\n\n`;
const document = `${header}# Go dependencies\n\n${goNotices()}\n# npm production dependencies\n\n${npmNotices()}`;
fs.writeFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), document);
run('npx', ['prettier', '--write', 'THIRD_PARTY_NOTICES.md']);
console.log('PASS: generated full Go and npm third-party license notices.');
