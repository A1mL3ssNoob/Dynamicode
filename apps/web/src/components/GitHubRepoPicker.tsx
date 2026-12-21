import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getHubBaseUrl } from '../api/client';
import { Icon } from './Icons';

export interface GitHubRepoOption {
  fullName: string;
  description?: string;
  isPrivate: boolean;
  updatedAt?: string;
}

export interface GitHubRepoPickerProps {
  value: string;
  onChange: (repo: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
}

interface RepoApiResponse {
  ok?: boolean;
  repos?: GitHubRepoOption[];
  error?: string;
}

interface RepoCacheEntry {
  baseUrl: string;
  repos: GitHubRepoOption[];
  error: string | null;
}

let moduleRepoCache: RepoCacheEntry | null = null;
let inFlightFetch: Promise<RepoCacheEntry> | null = null;

function normalizeCustomRepoInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const httpsMatch = trimmed.match(/^https?:\/\/github\.com\/([^/\s]+\/[^/\s#?]+?)(?:\.git)?\/?$/i);
  if (httpsMatch?.[1]) return httpsMatch[1];
  const sshMatch = trimmed.match(/^git@github\.com:([^/\s]+\/[^/\s#?]+?)(?:\.git)?$/i);
  if (sshMatch?.[1]) return sshMatch[1];
  return trimmed.replace(/^\/+|\/+$/g, '');
}

async function fetchGitHubRepos(refresh = false): Promise<RepoCacheEntry> {
  const baseUrl = getHubBaseUrl();
  if (!refresh && moduleRepoCache && moduleRepoCache.baseUrl === baseUrl) {
    return moduleRepoCache;
  }
  if (!refresh && inFlightFetch) {
    return inFlightFetch;
  }

  const run = (async (): Promise<RepoCacheEntry> => {
    try {
      const qs = refresh ? '?refresh=1' : '';
      const res = await fetch(`${baseUrl}/api/github/repos${qs}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const text = await res.text();
      let parsed: RepoApiResponse | null = null;
      if (text) {
        try {
          parsed = JSON.parse(text) as RepoApiResponse;
        } catch {
          parsed = null;
        }
      }
      if (!res.ok || !parsed) {
        const entry: RepoCacheEntry = {
          baseUrl,
          repos: moduleRepoCache?.baseUrl === baseUrl ? moduleRepoCache.repos : [],
          error: parsed?.error || `读取 GitHub 仓库失败 (HTTP ${res.status})`,
        };
        if (entry.repos.length > 0) moduleRepoCache = entry;
        return entry;
      }
      const repos = Array.isArray(parsed.repos)
        ? parsed.repos.filter(
            (r): r is GitHubRepoOption =>
              Boolean(r && typeof r.fullName === 'string' && r.fullName.trim().length > 0),
          )
        : [];
      const entry: RepoCacheEntry = {
        baseUrl,
        repos,
        error: parsed.ok === false ? parsed.error || '未能读取 GitHub 仓库列表' : null,
      };
      if (parsed.ok !== false || repos.length > 0) {
        moduleRepoCache = entry;
      }
      return entry;
    } catch {
      return {
        baseUrl,
        repos: moduleRepoCache?.baseUrl === baseUrl ? moduleRepoCache.repos : [],
        error: '无法获取 GitHub 仓库列表，可直接输入 owner/repo',
      };
    } finally {
      inFlightFetch = null;
    }
  })();

  if (!refresh) {
    inFlightFetch = run;
  }
  return run;
}

export const GitHubRepoPicker: React.FC<GitHubRepoPickerProps> = ({
  value,
  onChange,
  placeholder = '搜索你的 GitHub 仓库，或输入 owner/repo…',
  autoFocus = false,
}) => {
  const baseUrl = getHubBaseUrl();
  const initialCache =
    moduleRepoCache && moduleRepoCache.baseUrl === baseUrl ? moduleRepoCache : null;

  const [repos, setRepos] = useState<GitHubRepoOption[]>(initialCache?.repos ?? []);
  const [error, setError] = useState<string | null>(initialCache?.error ?? null);
  const [loading, setLoading] = useState<boolean>(!initialCache);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [query, setQuery] = useState<string>('');

  const loadRepos = useCallback(async (forceRefresh: boolean) => {
    if (forceRefresh) {
      setRefreshing(true);
    } else if (!moduleRepoCache) {
      setLoading(true);
    }
    const result = await fetchGitHubRepos(forceRefresh);
    setRepos(result.repos);
    setError(result.error);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    let active = true;
    const cached =
      moduleRepoCache && moduleRepoCache.baseUrl === getHubBaseUrl() ? moduleRepoCache : null;
    if (cached) {
      setRepos(cached.repos);
      setError(cached.error);
      setLoading(false);
      return;
    }
    setLoading(true);
    void fetchGitHubRepos(false).then((result) => {
      if (!active) return;
      setRepos(result.repos);
      setError(result.error);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [baseUrl]);

  const normalizedQuery = normalizeCustomRepoInput(query);
  const trimmedValue = value.trim();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter(
      (r) =>
        r.fullName.toLowerCase().includes(q) ||
        (r.description ? r.description.toLowerCase().includes(q) : false),
    );
  }, [repos, query]);

  const hasExactMatch = useMemo(() => {
    if (!normalizedQuery) return false;
    const target = normalizedQuery.toLowerCase();
    return repos.some((r) => r.fullName.toLowerCase() === target);
  }, [repos, normalizedQuery]);

  const selectedIsCustom = useMemo(() => {
    if (!trimmedValue) return false;
    const target = trimmedValue.toLowerCase();
    return !repos.some((r) => r.fullName.toLowerCase() === target);
  }, [repos, trimmedValue]);

  const handleSelect = (repoFullName: string) => {
    onChange(repoFullName);
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    if (filtered.length === 1) {
      e.preventDefault();
      handleSelect(filtered[0].fullName);
      return;
    }
    if (normalizedQuery && !hasExactMatch) {
      e.preventDefault();
      handleSelect(normalizedQuery);
    }
  };

  return (
    <div className="gh-repo-picker">
      <div className="gh-repo-bar">
        <span className="gh-repo-search-ic" aria-hidden="true">
          <Icon name="search" size="xs" />
        </span>
        <input
          type="text"
          className="gh-repo-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleInputKeyDown}
          placeholder={placeholder}
          autoFocus={autoFocus}
          aria-label="筛选或输入 GitHub 仓库"
        />
        {query && (
          <button
            type="button"
            className="gh-repo-action"
            onClick={() => setQuery('')}
            aria-label="清空搜索"
          >
            <Icon name="x" size="xs" />
          </button>
        )}
        <button
          type="button"
          className="gh-repo-action"
          disabled={loading || refreshing}
          onClick={() => void loadRepos(true)}
          title="重新从 GitHub 获取仓库列表"
        >
          <Icon name="refresh" size="xs" />
          <span>{refreshing ? '刷新中' : '刷新'}</span>
        </button>
        {trimmedValue && (
          <button
            type="button"
            className="gh-repo-action"
            onClick={() => onChange('')}
            title="清除已关联仓库"
          >
            <span>清除</span>
          </button>
        )}
      </div>

      {trimmedValue && (
        <div className="gh-repo-current">
          <span className="muted">已选择</span>
          <span className="mono ellipsis">{trimmedValue}</span>
        </div>
      )}

      <div className="gh-repo-list" role="listbox" aria-label="GitHub 仓库列表">
        {loading && repos.length === 0 ? (
          <div className="gh-repo-state">
            <span className="spinner" />
            <span>正在读取你的 GitHub 仓库…</span>
          </div>
        ) : (
          <>
            {selectedIsCustom &&
              (!query.trim() ||
                trimmedValue.toLowerCase().includes(query.trim().toLowerCase())) && (
                <button
                  type="button"
                  role="option"
                  aria-selected="true"
                  className="gh-repo-row on"
                  onClick={() => handleSelect(trimmedValue)}
                >
                  <div className="gh-repo-row-main">
                    <div className="gh-repo-row-head">
                      <span className="gh-repo-name mono ellipsis">{trimmedValue}</span>
                      <span className="gh-repo-badge">自定义</span>
                    </div>
                  </div>
                  <span className="gh-repo-check">
                    <Icon name="check" size="sm" />
                  </span>
                </button>
              )}

            {filtered.map((repo) => {
              const isSelected = trimmedValue.toLowerCase() === repo.fullName.toLowerCase();
              return (
                <button
                  key={repo.fullName}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`gh-repo-row ${isSelected ? 'on' : ''}`}
                  onClick={() => handleSelect(repo.fullName)}
                >
                  <div className="gh-repo-row-main">
                    <div className="gh-repo-row-head">
                      <span className="gh-repo-name mono ellipsis" title={repo.fullName}>
                        {repo.fullName}
                      </span>
                      {repo.isPrivate && <span className="gh-repo-badge">私有</span>}
                    </div>
                    {repo.description && (
                      <div className="gh-repo-desc ellipsis" title={repo.description}>
                        {repo.description}
                      </div>
                    )}
                  </div>
                  {isSelected && (
                    <span className="gh-repo-check">
                      <Icon name="check" size="sm" />
                    </span>
                  )}
                </button>
              );
            })}

            {normalizedQuery && !hasExactMatch && normalizedQuery !== trimmedValue && (
              <button
                type="button"
                role="option"
                aria-selected="false"
                className="gh-repo-row custom"
                onClick={() => handleSelect(normalizedQuery)}
              >
                <div className="gh-repo-row-main">
                  <div className="gh-repo-row-head">
                    <span className="gh-repo-custom-lbl">使用自定义仓库：</span>
                    <span className="gh-repo-name mono ellipsis">{normalizedQuery}</span>
                  </div>
                </div>
                <span className="gh-repo-check muted">
                  <Icon name="plus" size="xs" />
                </span>
              </button>
            )}

            {!loading && filtered.length === 0 && !normalizedQuery && (
              <div className="gh-repo-state">
                <span>
                  {error || '未读取到 GitHub 仓库，可直接输入 owner/repo 使用自定义仓库'}
                </span>
              </div>
            )}

            {error && repos.length > 0 && (
              <div className="gh-repo-hint">{error}</div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
