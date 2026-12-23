// Lantern Drift Grand Prix — make.fun handover program (Node 22, stdlib only).
//
// The game itself is the game/ folder beside this file: static HTML + ES
// modules that a desktop browser plays offline, with no build step and no
// network request. This program hands the entry in: it copies game/ and
// screenshots/ into the output directory (/output in the grader, or
// MAKEFUN_OUTPUT_DIR locally) and writes dossier.json there using the
// vendored make.fun library, so the judge reads exactly what ships.
//
// Local check before submitting:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts && ls out
// Play it locally with:
//   node serve.ts        then open http://localhost:8080

import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const repoRoot = fileURLToPath(new URL('.', import.meta.url));
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// The scorer's caps for this competition. text_max_bytes shapes how much
// source the dossier carries; the rest mirror the hard limits the grader
// enforces (at most 4 screenshots of 256 KiB each, a bounded game/ tree),
// so a local run refuses exactly what the grader would refuse.
const CAPS: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

interface TreeStats {
  entries: number;
  files: number;
  bytes: number;
  longestPath: string;
  longestPathBytes: number;
  hasIndexHtml: boolean;
  indexHtmlBytes: number;
  problems: string[];
}

// Walk a directory the way the dossier builder does — every file, folder
// and link counts as an entry — and summarise what would break a cap.
function inspectTree(root: string, label: string): TreeStats {
  const stats: TreeStats = {
    entries: 0, files: 0, bytes: 0,
    longestPath: '', longestPathBytes: 0,
    hasIndexHtml: false, indexHtmlBytes: 0,
    problems: [],
  };
  if (!existsSync(root) || !lstatSync(root).isDirectory()) {
    stats.problems.push(`${label}/ is missing or is not a directory`);
    return stats;
  }
  const stack: string[] = [''];
  while (stack.length > 0) {
    const rel = stack.pop() as string;
    let listing;
    try {
      listing = readdirSync(rel === '' ? root : join(root, rel), { withFileTypes: true });
    } catch {
      stats.problems.push(`${label}/${rel} cannot be read`);
      continue;
    }
    for (const entry of listing) {
      const path = rel === '' ? entry.name : `${rel}/${entry.name}`;
      const pathBytes = Buffer.byteLength(path);
      stats.entries++;
      if (pathBytes > stats.longestPathBytes) {
        stats.longestPath = path;
        stats.longestPathBytes = pathBytes;
      }
      const info = lstatSync(join(root, path));
      if (info.isDirectory()) {
        stack.push(path);
      } else if (info.isFile()) {
        stats.files++;
        stats.bytes += info.size;
        if (path === 'index.html') {
          stats.hasIndexHtml = true;
          stats.indexHtmlBytes = info.size;
        }
      } else {
        stats.problems.push(`${label}/${path} is a link or special file (plain files only)`);
      }
    }
  }
  return stats;
}

function humanBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

// Explain, in plain lines, every way the copied entry would break a cap.
// buildDossier stops at its first refusal; this report lists them all so a
// local run can fix everything in one pass instead of one error at a time.
function refusalReport(dir: string): string[] {
  const lines: string[] = [];
  const game = inspectTree(join(dir, 'game'), 'game');
  lines.push(...game.problems.map((p) => `dossier: ${p}`));
  if (!game.hasIndexHtml && game.problems.length === 0) {
    lines.push('dossier: game/index.html is missing (the page a browser opens)');
  }
  if (game.entries > (CAPS.game_max_files ?? Infinity)) {
    lines.push(`dossier cap: game/ has ${game.entries} entries (max ${CAPS.game_max_files})`);
  }
  if (game.bytes > (CAPS.game_max_bytes ?? Infinity)) {
    lines.push(`dossier cap: game/ files total ${humanBytes(game.bytes)} (max ${humanBytes(CAPS.game_max_bytes ?? 0)})`);
  }
  if (game.longestPathBytes > (CAPS.game_path_max_bytes ?? Infinity)) {
    lines.push(`dossier cap: game/${game.longestPath} is a ${game.longestPathBytes}-byte path (max ${CAPS.game_path_max_bytes})`);
  }

  const shotsDir = join(dir, 'screenshots');
  if (!existsSync(shotsDir) || !lstatSync(shotsDir).isDirectory()) {
    lines.push('dossier: screenshots/ is missing (it holds 3-4 PNG/JPEG screenshots)');
  } else {
    const shots = readdirSync(shotsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort();
    const maxShots = CAPS.screenshots?.max ?? 4;
    const maxShotBytes = CAPS.screenshots?.max_bytes ?? 262144;
    if (shots.length === 0) lines.push('dossier: screenshots/ holds no image (the first by name is the cover)');
    if (shots.length > maxShots) {
      lines.push(`dossier cap: screenshots/ has ${shots.length} files (max ${maxShots}): ${shots.join(', ')}`);
    }
    for (const name of shots) {
      if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(name)) {
        lines.push(`dossier: screenshots/${name} has an invalid name (letters, digits, . _ - only)`);
      }
      const size = lstatSync(join(shotsDir, name)).size;
      if (size > maxShotBytes) {
        lines.push(`dossier cap: screenshots/${name} is ${humanBytes(size)} (max ${humanBytes(maxShotBytes)})`);
      }
      if (!/\.(png|jpe?g)$/i.test(name)) {
        lines.push(`dossier: screenshots/${name} is not a PNG or JPEG`);
      }
    }
  }
  return lines;
}

// ---------------------------------------------------------------- handover
mkdirSync(outputDir, { recursive: true });
cpSync(join(repoRoot, 'game'), join(outputDir, 'game'), { recursive: true });
mkdirSync(join(outputDir, 'screenshots'), { recursive: true });
if (existsSync(join(repoRoot, 'screenshots'))) {
  cpSync(join(repoRoot, 'screenshots'), join(outputDir, 'screenshots'), { recursive: true });
}

try {
  const dossier = buildDossier(outputDir, CAPS);
  writeFileSync(join(outputDir, 'dossier.json'), dossier);
  const game = inspectTree(join(outputDir, 'game'), 'game');
  const shots = existsSync(join(outputDir, 'screenshots'))
    ? readdirSync(join(outputDir, 'screenshots')).filter((n) => !n.startsWith('.')).sort()
    : [];
  console.log('🏮 Lantern Drift Grand Prix handed in.');
  console.log(`   game/        ${game.files} files, ${humanBytes(game.bytes)} (index.html ${humanBytes(game.indexHtmlBytes)})`);
  console.log(`   screenshots/ ${shots.length} images: ${shots.join(', ')}`);
  console.log(`   dossier.json ${humanBytes(Buffer.byteLength(dossier))} written to ${outputDir}`);
} catch (err) {
  if (!(err instanceof DossierError)) throw err;
  const lines = refusalReport(outputDir);
  console.error('main.ts: no dossier.json written — the entry breaks these rules:');
  for (const line of lines) console.error(`  ${line}`);
  console.error(`  (buildDossier stopped at: ${err.message})`);
  process.exitCode = 1;
}
