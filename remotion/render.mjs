import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const [outputLocation, propsFile, publicDir, cacheDir] = process.argv.slice(2);

async function loadRenderer() {
  const customModules = process.env.MRV_RENDERER_MODULES_DIR?.trim();
  if (customModules && existsSync(customModules)) {
    const req = createRequire(join(customModules, '_resolver.cjs'));
    const resolved = req.resolve('@remotion/renderer');
    return import(pathToFileURL(resolved).href);
  }
  return import('@remotion/renderer');
}

function stagePrebuiltBundle(prebuiltDir) {
  const stageHash = createHash('sha256')
    .update(prebuiltDir)
    .update('\0')
    .update(publicDir)
    .digest('hex')
    .slice(0, 20);
  const stageDir = join(cacheDir, `prebuilt-${stageHash}`);
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  for (const entry of readdirSync(prebuiltDir, { withFileTypes: true })) {
    if (entry.name === 'public') continue;
    const src = join(prebuiltDir, entry.name);
    const dst = join(stageDir, entry.name);
    // Windows only lets administrators create file symlinks; the template is a few MB, so copy it.
    cpSync(src, dst, { recursive: true });
  }
  symlinkSync(publicDir, join(stageDir, 'public'), 'junction');
  console.log('Remotion: using lightweight prebuilt template bundle');
  return stageDir;
}

function sourceFiles(dir) {
  return readdirSync(join(root, dir), { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const p = join(dir, entry.name);
      return entry.isDirectory() ? sourceFiles(p) : [p];
    });
}

async function getBundle() {
  const prebuiltDir = process.env.MRV_PREBUILT_BUNDLE_DIR?.trim();
  if (prebuiltDir && existsSync(join(prebuiltDir, 'index.html'))) {
    return stagePrebuiltBundle(prebuiltDir);
  }

  const { bundle } = await import('@remotion/bundler');
  const hash = createHash('sha256');
  for (const p of ['package.json', 'package-lock.json', 'tsconfig.json', 'render.mjs', ...sourceFiles('src')]) {
    hash.update(p).update('\0').update(readFileSync(join(root, p))).update('\0');
  }
  hash.update(publicDir);
  const bundleDir = join(cacheDir, hash.digest('hex'));
  if (existsSync(join(bundleDir, 'index.html'))) {
    console.log('Remotion: reusing cached bundle');
    return bundleDir;
  }
  console.log('Remotion: building bundle');
  mkdirSync(cacheDir, { recursive: true });
  const tempDir = mkdtempSync(join(cacheDir, 'bundle-'));
  try {
    await bundle({
      entryPoint: join(root, 'src', 'export.ts'),
      outDir: tempDir,
      publicDir: join(tempDir, 'empty-public'),
    });
    symlinkSync(publicDir, join(tempDir, 'public'), 'junction');
    try {
      renameSync(tempDir, bundleDir);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code) || !existsSync(join(bundleDir, 'index.html'))) {
        throw error;
      }
    }
    return bundleDir;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

const VALID_X264_PRESETS = new Set([
  'ultrafast',
  'superfast',
  'veryfast',
  'faster',
  'fast',
  'medium',
  'slow',
  'slower',
  'veryslow',
]);

function parseRenderEnv() {
  const rawConcurrency = process.env.REMOTION_CONCURRENCY?.trim();
  const parsedConcurrency = rawConcurrency ? Number.parseInt(rawConcurrency, 10) : NaN;
  const concurrency =
    Number.isFinite(parsedConcurrency) && parsedConcurrency > 0 ? parsedConcurrency : undefined;

  const rawJpegQuality = process.env.REMOTION_JPEG_QUALITY?.trim();
  const parsedJpegQuality = rawJpegQuality ? Number.parseInt(rawJpegQuality, 10) : NaN;
  const jpegQuality = Number.isFinite(parsedJpegQuality)
    ? Math.max(1, Math.min(100, parsedJpegQuality))
    : 80;

  const rawPreset = process.env.REMOTION_X264_PRESET?.trim().toLowerCase();
  const x264Preset = rawPreset && VALID_X264_PRESETS.has(rawPreset) ? rawPreset : 'medium';

  return { concurrency, jpegQuality, x264Preset };
}

try {
  const { renderMedia, selectComposition } = await loadRenderer();
  const inputProps = JSON.parse(readFileSync(propsFile, 'utf8'));
  const serveUrl = await getBundle();
  const chromiumOptions = { gl: 'angle' };
  const browserExecutable = process.env.MRV_BROWSER_EXECUTABLE?.trim() || null;
  const composition = await selectComposition({
    serveUrl,
    id: 'MusicRecVideo',
    inputProps,
    chromiumOptions,
    browserExecutable,
  });
  const { concurrency, jpegQuality, x264Preset } = parseRenderEnv();
  let emittedPercent = -1;
  await renderMedia({
    serveUrl,
    composition,
    inputProps,
    codec: 'h264',
    imageFormat: 'jpeg',
    jpegQuality,
    x264Preset,
    ...(concurrency ? { concurrency } : {}),
    chromiumOptions,
    browserExecutable,
    outputLocation,
    overwrite: true,
    onProgress({ progress, renderedFrames }) {
      const percent = Math.min(99, Math.floor(progress * 100));
      if (percent <= emittedPercent) return;
      emittedPercent = percent;
      console.log('MRV_PROGRESS ' + JSON.stringify({ percent, renderedFrames, totalFrames: composition.durationInFrames }));
    },
  });
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
