import path from 'node:path';

export type LineEndingKind = 'lf' | 'crlf' | 'mixed' | 'none';
export type TargetLineEnding = 'lf' | 'crlf';

export class PathTraversalError extends Error {
  readonly code = 'PATH_TRAVERSAL';
  readonly inputPath: string;

  constructor(inputPath: string, message?: string) {
    super(message ?? `Path escapes workspace root or is invalid: "${inputPath}"`);
    this.name = 'PathTraversalError';
    this.inputPath = inputPath;
  }
}

const WINDOWS_DRIVE_PREFIX_RE = /^[a-zA-Z]:/;

/**
 * Normalize OS-specific separators (`\\`) to canonical POSIX forward slashes (`/`),
 * collapsing duplicate slashes while preserving a single leading `/` if present.
 */
export function normalizeToPosix(inputPath: string): string {
  const replaced = inputPath.replace(/\\/g, '/');
  if (replaced.startsWith('//')) {
    return '//' + replaced.slice(2).replace(/\/+/g, '/');
  }
  const collapsed = replaced.replace(/\/+/g, '/');
  if (collapsed.length > 1 && collapsed.endsWith('/')) {
    return collapsed.slice(0, -1);
  }
  return collapsed;
}

/**
 * Validate and normalize a repository-relative POSIX path (accepting either POSIX `/`
 * or Windows `\\` separators on input, returning canonical POSIX relative path).
 *
 * Rejects:
 * - null bytes
 * - absolute POSIX paths (`/etc/passwd`)
 * - Windows drive-letter paths (`C:\\...`, `C:/...`, `C:foo`)
 * - UNC paths (`\\\\server\\share`, `//server/share`)
 * - `..` traversal escaping the repository root
 */
export function assertValidRepoRelativePath(
  rawPath: string,
  options: { allowRoot?: boolean } = {},
): string {
  if (typeof rawPath !== 'string') {
    throw new PathTraversalError(String(rawPath), 'Path must be a string');
  }
  if (rawPath.includes('\0')) {
    throw new PathTraversalError(rawPath, 'Path must not contain null bytes');
  }

  const trimmed = rawPath.trim();
  if (trimmed === '' || trimmed === '.') {
    if (options.allowRoot) return '.';
    throw new PathTraversalError(rawPath, 'Path must not be empty');
  }

  // Reject Windows drive letters (e.g. C:\foo, C:/foo, C:foo)
  if (WINDOWS_DRIVE_PREFIX_RE.test(trimmed)) {
    throw new PathTraversalError(rawPath, `Absolute or drive-qualified path is forbidden: "${rawPath}"`);
  }

  // Reject UNC paths and absolute POSIX/Windows root paths
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    throw new PathTraversalError(rawPath, `Absolute path is forbidden: "${rawPath}"`);
  }

  const posixRaw = normalizeToPosix(trimmed);
  const rawSegments = posixRaw.split('/');
  const resolvedSegments: string[] = [];

  for (const segment of rawSegments) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      if (resolvedSegments.length === 0) {
        throw new PathTraversalError(rawPath, `Path traversal outside repository root: "${rawPath}"`);
      }
      resolvedSegments.pop();
      continue;
    }
    resolvedSegments.push(segment);
  }

  if (resolvedSegments.length === 0) {
    if (options.allowRoot) return '.';
    throw new PathTraversalError(rawPath, `Path resolves to repository root: "${rawPath}"`);
  }

  return resolvedSegments.join('/');
}

/**
 * Safely convert a repository-relative path (POSIX or Windows-separated) into an OS-native
 * absolute path strictly contained within `repoRoot`.
 */
export function resolveSafeRepoPath(
  repoRoot: string,
  repoRelativePath: string,
  options: { allowRoot?: boolean } = {},
): string {
  if (!repoRoot || typeof repoRoot !== 'string') {
    throw new Error('repoRoot must be a non-empty string');
  }

  const normalizedPosix = assertValidRepoRelativePath(repoRelativePath, options);
  const rootAbs = path.resolve(repoRoot);

  if (normalizedPosix === '.') {
    return rootAbs;
  }

  const nativeTarget = path.resolve(rootAbs, ...normalizedPosix.split('/'));
  const rel = path.relative(rootAbs, nativeTarget);

  if (
    rel.startsWith('..') ||
    path.isAbsolute(rel) ||
    WINDOWS_DRIVE_PREFIX_RE.test(rel)
  ) {
    throw new PathTraversalError(
      repoRelativePath,
      `Resolved path "${nativeTarget}" escapes repo root "${rootAbs}"`,
    );
  }

  return nativeTarget;
}

/**
 * Convert an OS-native path inside `repoRoot` to a canonical repository-relative POSIX path.
 * Throws `PathTraversalError` if `nativePath` lies outside `repoRoot`.
 */
export function toRepoRelativePosix(repoRoot: string, nativePath: string): string {
  const rootAbs = path.resolve(repoRoot);
  const targetAbs = path.resolve(rootAbs, nativePath);
  const rel = path.relative(rootAbs, targetAbs);

  if (
    rel.startsWith('..') ||
    path.isAbsolute(rel) ||
    WINDOWS_DRIVE_PREFIX_RE.test(rel)
  ) {
    throw new PathTraversalError(
      nativePath,
      `Path "${nativePath}" is outside repository root "${rootAbs}"`,
    );
  }

  if (rel === '') {
    return '.';
  }

  return normalizeToPosix(rel);
}

/**
 * Detect the predominant line ending style in a text string.
 */
export function detectLineEnding(content: string): LineEndingKind {
  const hasCrlf = content.includes('\r\n');
  const withoutCrlf = hasCrlf ? content.replace(/\r\n/g, '') : content;
  const hasLf = withoutCrlf.includes('\n');

  if (hasCrlf && hasLf) return 'mixed';
  if (hasCrlf) return 'crlf';
  if (hasLf) return 'lf';
  return 'none';
}

/**
 * Normalize line endings in a text string to LF (`\n`, default) or CRLF (`\r\n`).
 */
export function normalizeLineEndings(content: string, eol: TargetLineEnding = 'lf'): string {
  const lf = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (eol === 'crlf') {
    return lf.replace(/\n/g, '\r\n');
  }
  return lf;
}
