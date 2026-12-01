// tools/package-release.mjs
// Builds a clean Foundry VTT release archive (`PurplePhoenix-FVTT-Tools.zip`) + `module.json`
// inside `dist/`, ready to upload to GitHub Releases.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const moduleDir = path.join(repoRoot, 'modules', 'PurplePhoenix-FVTT-Tools');
const manifestPath = path.join(moduleDir, 'module.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

const distDir = path.join(repoRoot, 'dist');
const stageDir = path.join(distDir, 'stage');
const zipName = `${manifest.id}.zip`;
const zipPath = path.join(distDir, zipName);
const outManifestPath = path.join(distDir, 'module.json');

const MODULE_ENTRIES = [
  'module.json',
  'README.md',
  'icons',
  'lang',
  'packs',
  'scripts',
  'styles',
  'templates'
];

const ROOT_ENTRIES = [
  'LICENSE'
];

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });

for (const entry of MODULE_ENTRIES) {
  const src = path.join(moduleDir, entry);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required module release entry: ${entry}`);
  }
  fs.cpSync(src, path.join(stageDir, entry), {
    recursive: true,
    filter: sourcePath => path.basename(sourcePath) !== 'LOCK'
  });
}

for (const entry of ROOT_ENTRIES) {
  const src = path.join(repoRoot, entry);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required repository release entry: ${entry}`);
  }
  fs.cpSync(src, path.join(stageDir, entry), { recursive: true });
}

// Create zip archive with guaranteed POSIX forward-slash ('/') entry names for cross-platform Foundry servers
if (process.platform === 'win32') {
  const psScript = `
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $src = '${stageDir.replace(/'/g, "''")}'
    $dst = '${zipPath.replace(/'/g, "''")}'
    if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Force }
    $zip = [System.IO.Compression.ZipFile]::Open($dst, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
      Get-ChildItem -LiteralPath $src -Recurse -File | ForEach-Object {
        $rel = $_.FullName.Substring($src.Length + 1).Replace('\\', '/')
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
      }
    } finally {
      $zip.Dispose()
    }
  `;
  execFileSync('powershell', ['-NoProfile', '-Command', psScript], { stdio: 'inherit' });
} else {
  execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: stageDir, stdio: 'inherit' });
}

fs.copyFileSync(manifestPath, outManifestPath);
fs.rmSync(stageDir, { recursive: true, force: true });

const stats = fs.statSync(zipPath);
console.log(`Packaged ${manifest.id} v${manifest.version}:`);
console.log(`  - ${zipPath} (${(stats.size / 1024).toFixed(1)} KB)`);
console.log(`  - ${outManifestPath}`);
