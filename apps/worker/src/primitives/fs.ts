import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { DiffLine } from '@dynamic/protocol';
import {
  assertValidRepoRelativePath,
  detectLineEnding,
  normalizeLineEndings,
  normalizeToPosix,
  PathTraversalError,
  resolveSafeRepoPath,
  type LineEndingKind,
  type TargetLineEnding,
} from '../path-utils.js';

export interface FsReadRange {
  startLine?: number;
  endLine?: number;
}

export interface FsReadResult {
  path: string;
  content: string;
  totalLines: number;
  startLine: number;
  endLine: number;
  eol: LineEndingKind;
  sizeBytes: number;
}

export interface FsSearchReplaceEdit {
  search: string;
  replace: string;
  replaceAll?: boolean;
}

export type FsPatchEolOption = TargetLineEnding | 'preserve';

export type FsPatchSpec =
  | {
      mode: 'replace';
      content: string;
      createIfMissing?: boolean;
      eol?: FsPatchEolOption;
    }
  | {
      mode: 'search-replace';
      edits: FsSearchReplaceEdit[];
      eol?: FsPatchEolOption;
    }
  | {
      mode: 'line-range';
      startLine: number;
      endLine: number;
      content: string;
      eol?: FsPatchEolOption;
    }
  | {
      mode: 'unified';
      diff: string;
      eol?: FsPatchEolOption;
    };

export type FsPatchInput = FsPatchSpec | string;

export interface FsPatchResult {
  path: string;
  ok: true;
  created: boolean;
  bytesWritten: number;
  linesBefore: number;
  linesAfter: number;
  diff: DiffLine[];
}

export interface FsGlobOptions {
  ignore?: string[];
  includeDotfiles?: boolean;
  maxResults?: number;
}

const DEFAULT_GLOB_IGNORE = new Set(['.git', 'node_modules', '.pnpm-store']);

/**
 * Verify that `targetAbsPath` (or its nearest existing ancestor directory when creating a new file)
 * resolves via `fs.realpathSync` strictly inside `fs.realpathSync(repoRoot)`.
 * Blocks symlink escapes out of the workspace root.
 */
function assertRealPathInsideRoot(
  repoRoot: string,
  targetAbsPath: string,
  originalInputPath: string,
): void {
  const realRoot = fsSync.realpathSync(path.resolve(repoRoot));
  let probe = path.resolve(targetAbsPath);

  while (!fsSync.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }

  if (!fsSync.existsSync(probe)) {
    return;
  }

  const realTarget = fsSync.realpathSync(probe);
  const rel = path.relative(realRoot, realTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) {
    throw new PathTraversalError(
      originalInputPath,
      `Symlink target "${realTarget}" escapes workspace root "${realRoot}"`,
    );
  }
}

/**
 * Read a UTF-8 text file safely inside `repoRoot`, returning normalized LF content
 * and optional 1-based inclusive line slicing.
 */
export async function fsRead(
  repoRoot: string,
  posixPath: string,
  range?: FsReadRange,
): Promise<FsReadResult> {
  const normalizedPath = assertValidRepoRelativePath(posixPath);
  const absPath = resolveSafeRepoPath(repoRoot, normalizedPath);
  assertRealPathInsideRoot(repoRoot, absPath, posixPath);

  const rawBuffer = await fs.readFile(absPath);
  const rawText = rawBuffer.toString('utf8');
  const eol = detectLineEnding(rawText);
  const lfText = normalizeLineEndings(rawText, 'lf');
  const lines = lfText.length === 0 ? [] : lfText.split('\n');
  const totalLines = lines.length;

  if (!range || (range.startLine === undefined && range.endLine === undefined)) {
    return {
      path: normalizedPath,
      content: lfText,
      totalLines,
      startLine: totalLines === 0 ? 0 : 1,
      endLine: totalLines,
      eol,
      sizeBytes: rawBuffer.byteLength,
    };
  }

  const startLine = Math.max(1, Math.floor(range.startLine ?? 1));
  const endLine =
    range.endLine !== undefined
      ? Math.min(totalLines, Math.floor(range.endLine))
      : totalLines;

  if (totalLines === 0 || startLine > totalLines || endLine < startLine) {
    return {
      path: normalizedPath,
      content: '',
      totalLines,
      startLine,
      endLine: Math.max(startLine - 1, 0),
      eol,
      sizeBytes: rawBuffer.byteLength,
    };
  }

  const sliced = lines.slice(startLine - 1, endLine).join('\n');
  return {
    path: normalizedPath,
    content: sliced,
    totalLines,
    startLine,
    endLine,
    eol,
    sizeBytes: rawBuffer.byteLength,
  };
}

function buildCompactDiff(beforeLf: string, afterLf: string, maxLines = 120): DiffLine[] {
  const oldLines = beforeLf === '' ? [] : beforeLf.split('\n');
  const newLines = afterLf === '' ? [] : afterLf.split('\n');

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }

  let oldSuffix = oldLines.length;
  let newSuffix = newLines.length;
  while (
    oldSuffix > prefix &&
    newSuffix > prefix &&
    oldLines[oldSuffix - 1] === newLines[newSuffix - 1]
  ) {
    oldSuffix--;
    newSuffix--;
  }

  const diff: DiffLine[] = [];
  if (prefix === oldLines.length && prefix === newLines.length) {
    return diff;
  }

  const ctxStart = Math.max(0, prefix - 2);
  for (let i = ctxStart; i < prefix; i++) {
    diff.push({ kind: 'ctx', line: i + 1, code: oldLines[i] });
  }
  for (let i = prefix; i < oldSuffix; i++) {
    diff.push({ kind: 'del', line: i + 1, code: oldLines[i] });
  }
  for (let i = prefix; i < newSuffix; i++) {
    diff.push({ kind: 'add', line: i + 1, code: newLines[i] });
  }
  const ctxEnd = Math.min(newLines.length, newSuffix + 2);
  for (let i = newSuffix; i < ctxEnd; i++) {
    diff.push({ kind: 'ctx', line: i + 1, code: newLines[i] });
  }

  return diff.slice(0, maxLines);
}

function applyUnifiedDiff(originalLf: string, diffText: string): string {
  const normalizedDiff = normalizeLineEndings(diffText, 'lf');
  const diffLines = normalizedDiff.split('\n');
  const sourceLines = originalLf === '' ? [] : originalLf.split('\n');
  const resultLines: string[] = [];

  let sourceIdx = 0;
  let i = 0;
  let appliedHunks = 0;

  while (i < diffLines.length) {
    const line = diffLines[i];
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!match) {
      i++;
      continue;
    }

    appliedHunks++;
    const oldStart = Math.max(1, Number(match[1]));
    const targetIdx = oldStart - 1;

    while (sourceIdx < targetIdx && sourceIdx < sourceLines.length) {
      resultLines.push(sourceLines[sourceIdx]);
      sourceIdx++;
    }

    i++;
    while (i < diffLines.length && !diffLines[i].startsWith('@@ ')) {
      const hunkLine = diffLines[i];
      if (hunkLine.startsWith('--- ') || hunkLine.startsWith('+++ ')) {
        i++;
        continue;
      }
      if (hunkLine === '\\ No newline at end of file') {
        i++;
        continue;
      }
      const prefix = hunkLine[0];
      const text = hunkLine.slice(1);
      if (prefix === ' ') {
        if (sourceIdx < sourceLines.length && sourceLines[sourceIdx] !== text) {
          throw new Error(
            `Unified diff context mismatch at line ${sourceIdx + 1}: expected "${text}", found "${sourceLines[sourceIdx]}"`,
          );
        }
        resultLines.push(text);
        sourceIdx++;
      } else if (prefix === '-') {
        if (sourceIdx < sourceLines.length && sourceLines[sourceIdx] !== text) {
          throw new Error(
            `Unified diff deletion mismatch at line ${sourceIdx + 1}: expected "${text}", found "${sourceLines[sourceIdx]}"`,
          );
        }
        sourceIdx++;
      } else if (prefix === '+') {
        resultLines.push(text);
      } else if (hunkLine === '' && i === diffLines.length - 1) {
        // Trailing newline at end of diff string
      } else {
        throw new Error(`Invalid unified diff hunk line: "${hunkLine}"`);
      }
      i++;
    }
  }

  if (appliedHunks === 0) {
    throw new Error('Unified diff contains no valid @@ hunks');
  }

  while (sourceIdx < sourceLines.length) {
    resultLines.push(sourceLines[sourceIdx]);
    sourceIdx++;
  }

  return resultLines.join('\n');
}

function resolveTargetEol(existingEol: LineEndingKind, requested?: FsPatchEolOption): TargetLineEnding {
  if (requested === 'lf' || requested === 'crlf') return requested;
  if (existingEol === 'crlf') return 'crlf';
  return 'lf';
}

/**
 * Safely apply a structured patch (replace, search-replace, line-range, or unified diff)
 * to a file inside `repoRoot`, preserving line endings unless overridden.
 */
export async function fsPatch(
  repoRoot: string,
  posixPath: string,
  patch: FsPatchInput,
): Promise<FsPatchResult> {
  const normalizedPath = assertValidRepoRelativePath(posixPath);
  const absPath = resolveSafeRepoPath(repoRoot, normalizedPath);
  assertRealPathInsideRoot(repoRoot, absPath, posixPath);

  const spec: FsPatchSpec =
    typeof patch === 'string'
      ? /^@@ -\d+/m.test(patch)
        ? { mode: 'unified', diff: patch }
        : { mode: 'replace', content: patch, createIfMissing: true }
      : patch;

  let existed = true;
  let originalRaw = '';
  try {
    originalRaw = await fs.readFile(absPath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' && spec.mode === 'replace' && spec.createIfMissing !== false) {
      existed = false;
      originalRaw = '';
    } else {
      throw err;
    }
  }

  const existingEol = existed ? detectLineEnding(originalRaw) : 'lf';
  const beforeLf = normalizeLineEndings(originalRaw, 'lf');
  let afterLf = beforeLf;

  if (spec.mode === 'replace') {
    afterLf = normalizeLineEndings(spec.content, 'lf');
  } else if (spec.mode === 'search-replace') {
    for (const edit of spec.edits) {
      const searchLf = normalizeLineEndings(edit.search, 'lf');
      const replaceLf = normalizeLineEndings(edit.replace, 'lf');
      if (!searchLf) {
        throw new Error('search-replace edit requires non-empty search text');
      }
      if (!afterLf.includes(searchLf)) {
        throw new Error(`Search block not found in ${normalizedPath}`);
      }
      afterLf = edit.replaceAll
        ? afterLf.split(searchLf).join(replaceLf)
        : afterLf.replace(searchLf, replaceLf);
    }
  } else if (spec.mode === 'line-range') {
    const lines = beforeLf === '' ? [] : beforeLf.split('\n');
    const startIdx = Math.max(0, Math.floor(spec.startLine) - 1);
    const endIdx = Math.max(startIdx, Math.floor(spec.endLine));
    const replacementLines = normalizeLineEndings(spec.content, 'lf').split('\n');
    lines.splice(startIdx, Math.max(0, endIdx - startIdx), ...replacementLines);
    afterLf = lines.join('\n');
  } else if (spec.mode === 'unified') {
    afterLf = applyUnifiedDiff(beforeLf, spec.diff);
  }

  const targetEol = resolveTargetEol(existingEol, spec.eol);
  const finalOutput = normalizeLineEndings(afterLf, targetEol);

  const parentDir = path.dirname(absPath);
  await fs.mkdir(parentDir, { recursive: true });
  assertRealPathInsideRoot(repoRoot, absPath, posixPath);

  const tmpPath = path.join(
    parentDir,
    `.${path.basename(absPath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    await fs.writeFile(tmpPath, finalOutput, 'utf8');
    fsSync.renameSync(tmpPath, absPath);
  } catch (err) {
    try {
      fsSync.rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup errors
    }
    throw err;
  }

  const linesBefore = beforeLf === '' ? 0 : beforeLf.split('\n').length;
  const linesAfter = afterLf === '' ? 0 : afterLf.split('\n').length;

  return {
    path: normalizedPath,
    ok: true,
    created: !existed,
    bytesWritten: Buffer.byteLength(finalOutput, 'utf8'),
    linesBefore,
    linesAfter,
    diff: buildCompactDiff(beforeLf, afterLf),
  };
}

function globToRegExp(globPattern: string): RegExp {
  let regexStr = '^';
  let i = 0;

  while (i < globPattern.length) {
    const ch = globPattern[i];
    if (ch === '*') {
      if (globPattern[i + 1] === '*') {
        if (globPattern[i + 2] === '/') {
          regexStr += '(?:.*/)?';
          i += 3;
        } else {
          regexStr += '.*';
          i += 2;
        }
      } else {
        regexStr += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      regexStr += '[^/]';
      i += 1;
    } else if (ch === '{') {
      const closeIdx = globPattern.indexOf('}', i + 1);
      if (closeIdx > i + 1) {
        const inner = globPattern.slice(i + 1, closeIdx);
        const options = inner
          .split(',')
          .map((opt) => opt.replace(/[.+^$|()[\]\\]/g, '\\$&'));
        regexStr += `(?:${options.join('|')})`;
        i = closeIdx + 1;
      } else {
        regexStr += '\\{';
        i += 1;
      }
    } else if (/[.+^$|()[\]\\]/.test(ch)) {
      regexStr += '\\' + ch;
      i += 1;
    } else {
      regexStr += ch;
      i += 1;
    }
  }

  regexStr += '$';
  return new RegExp(regexStr);
}

/**
 * Safely glob files strictly within `repoRoot`, returning sorted repository-relative POSIX paths.
 */
export async function fsGlob(
  repoRoot: string,
  pattern: string,
  options: FsGlobOptions = {},
): Promise<string[]> {
  if (!pattern || typeof pattern !== 'string') {
    throw new PathTraversalError(String(pattern), 'Glob pattern must be a non-empty string');
  }
  if (pattern.includes('\0')) {
    throw new PathTraversalError(pattern, 'Glob pattern must not contain null bytes');
  }

  const normalizedPattern = normalizeToPosix(pattern.trim());
  if (
    normalizedPattern.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalizedPattern) ||
    normalizedPattern.split('/').includes('..')
  ) {
    throw new PathTraversalError(pattern, `Glob pattern cannot traverse outside root: "${pattern}"`);
  }

  const rootAbs = path.resolve(repoRoot);
  const matcher = globToRegExp(normalizedPattern);
  const ignoreDirs = new Set([...DEFAULT_GLOB_IGNORE, ...(options.ignore ?? [])]);
  const maxResults = options.maxResults ?? 2000;
  const includeDotfiles =
    options.includeDotfiles ??
    (normalizedPattern.includes('/.') || normalizedPattern.startsWith('.'));

  const matches: string[] = [];

  async function walk(currentAbs: string, relPosixPrefix: string): Promise<void> {
    if (matches.length >= maxResults) return;

    const entries = await fs.readdir(currentAbs, { withFileTypes: true });
    for (const entry of entries) {
      if (matches.length >= maxResults) return;

      if (!includeDotfiles && entry.name.startsWith('.')) {
        continue;
      }

      const relPosix = relPosixPrefix ? `${relPosixPrefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        if (ignoreDirs.has(entry.name)) continue;
        await walk(path.join(currentAbs, entry.name), relPosix);
      } else if (entry.isFile()) {
        if (matcher.test(relPosix)) {
          matches.push(relPosix);
        }
      }
    }
  }

  await walk(rootAbs, '');
  matches.sort((a, b) => a.localeCompare(b));
  return matches;
}
