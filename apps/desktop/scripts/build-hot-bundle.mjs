#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopDir, '../..');

function parseArg(argv, flag) {
  const idx = argv.indexOf(flag);
  return idx !== -1 && argv[idx + 1] ? argv[idx + 1].trim() : null;
}

function copyDirSkippingMaps(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirSkippingMaps(srcPath, destPath);
    } else if (entry.isFile()) {
      if (entry.name.endsWith('.map')) continue;
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function main() {
  const argv = process.argv.slice(2);
  const desktopPkg = JSON.parse(
    fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'),
  );
  const version = parseArg(argv, '--version') || desktopPkg.version;
  const minShellVersion = parseArg(argv, '--min-shell') || '0.1.13'; // older shells keep showing their built-in pages
  const outDirArg = parseArg(argv, '--out-dir');
  const outDir = outDirArg
    ? path.resolve(process.cwd(), outDirArg)
    : path.join(desktopDir, 'dist-hot');

  const hubDist = path.join(repoRoot, 'apps', 'hub', 'dist', 'server.js');
  const workerDist = path.join(repoRoot, 'apps', 'worker', 'dist', 'client.js');
  const webDist = path.join(repoRoot, 'apps', 'web', 'dist');
  if (
    !fs.existsSync(hubDist) ||
    !fs.existsSync(workerDist) ||
    !fs.existsSync(path.join(webDist, 'index.html'))
  ) {
    throw new Error(
      'Missing built Hub/Worker/Web dist files. Run `pnpm build` from the repository root first.',
    );
  }

  const bunCmd = process.platform === 'win32' ? 'bun.exe' : 'bun';
  const bunCheck = spawnSync(bunCmd, ['--version'], { encoding: 'utf8' });
  if (bunCheck.status !== 0) {
    throw new Error(
      `Bun is required to build the hot-update runtime bundle ("${bunCmd} --version" failed).`,
    );
  }

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamicode-hot-stage-'));
  try {
    const runtimeEntry = path.join(desktopDir, 'daemon', 'runtime-core.ts');
    const outRuntime = path.join(stageDir, 'hot-runtime.mjs');

    console.log(
      `[build-hot-bundle] Bundling ${path.relative(repoRoot, runtimeEntry)} -> hot-runtime.mjs (Bun ${bunCheck.stdout.trim()})`,
    );
    const build = spawnSync(
      bunCmd,
      [
        'build',
        '--target=bun',
        '--format=esm',
        '--minify',
        runtimeEntry,
        '--outfile',
        outRuntime,
      ],
      { cwd: repoRoot, stdio: 'inherit' },
    );
    if (build.status !== 0) {
      process.exit(build.status ?? 1);
    }

    copyDirSkippingMaps(webDist, path.join(stageDir, 'web-dist'));

    const manifest = {
      version,
      minShellVersion,
      runtimeEntry: 'hot-runtime.mjs',
      webDir: 'web-dist',
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(
      path.join(stageDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n',
      'utf8',
    );

    fs.mkdirSync(outDir, { recursive: true });
    const archiveName = `dynamicode-v${version}-hot.tar.gz`;
    const archivePath = path.join(outDir, archiveName);

    const tarCmd = process.platform === 'win32' ? 'tar.exe' : 'tar';
    const pack = spawnSync(tarCmd, ['-czf', archivePath, '-C', stageDir, '.'], {
      stdio: 'inherit',
    });
    if (pack.status !== 0) {
      throw new Error(`tar failed with exit code ${pack.status}`);
    }

    const stat = fs.statSync(archivePath);
    const sizeKb = (stat.size / 1024).toFixed(1);
    const sizeMb = (stat.size / (1024 * 1024)).toFixed(2);
    console.log(
      `[build-hot-bundle] Built ${path.relative(repoRoot, archivePath)} (${sizeKb} KB / ${sizeMb} MB)`,
    );

    const list = spawnSync(tarCmd, ['-tzf', archivePath], { encoding: 'utf8' });
    if (list.status !== 0) {
      throw new Error(`tar verification failed: ${list.stderr}`);
    }
    const entries = list.stdout
      .split(/\r?\n/)
      .map((s) => s.trim().replace(/^\.\//, ''))
      .filter(Boolean);
    for (const required of ['manifest.json', 'hot-runtime.mjs', 'web-dist/index.html']) {
      if (!entries.includes(required)) {
        throw new Error(`Missing required hot-bundle entry "${required}" in ${archiveName}`);
      }
    }
    console.log(`[build-hot-bundle] Verified ${entries.length} entries inside ${archiveName}`);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

main();
