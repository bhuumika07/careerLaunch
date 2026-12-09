export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { readDb, writeDb } from "@/lib/db";
import { requireRole, handleAuthError } from "@/lib/auth-guard";
import { profileService } from "@/lib/services/student/profileService";
import { prisma } from "@/lib/prisma";
import { invalidateStudentDataCaches } from "@/lib/cache/serverCache";
import { invalidateRecommendedCache } from "@/lib/services/matching/matchingService";

export interface GitHubRepoSummary {
  name: string;
  description: string | null;
  language: string | null;
  stars: number;
  forks: number;
  htmlUrl: string;
  updatedAt: string;
}

export interface GitHubContributionDay {
  date: string;
  level: number;
}

export interface GitHubProfileStats {
  username: string;
  name: string | null;
  avatarUrl: string;
  bio: string | null;
  htmlUrl: string;
  publicRepos: number;
  followers: number;
  following: number;
  totalStars: number;
  totalContributions: number;
  contributions: GitHubContributionDay[];
  topLanguages: string[];
  recentRepos: GitHubRepoSummary[];
}

export interface LeetCodeProfileStats {
  username: string;
  realName: string | null;
  avatarUrl: string | null;
  profileUrl: string;
  ranking: number | null;
  streak: number;
  totalActiveDays: number;
  solved: {
    total: number;
    easy: number;
    medium: number;
    hard: number;
  };
}

function extractUsername(input: string | undefined | null, platform: "github" | "leetcode"): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Handle full URLs or raw handles
  try {
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://") || trimmed.includes(".")) {
      const normalized = trimmed.startsWith("http") ? trimmed : `https://${trimmed}`;
      const url = new URL(normalized);
      const parts = url.pathname.split("/").filter(Boolean);
      if (platform === "leetcode") {
        // Handles /u/username or /username
        if (parts[0] === "u" && parts[1]) return parts[1].replace(/^@/, "");
        if (parts[0]) return parts[0].replace(/^@/, "");
      } else {
        if (parts[0]) return parts[0].replace(/^@/, "");
      }
    }
  } catch {
    // Fallback to raw parsing
  }

  return trimmed.replace(/^@/, "").replace(/\/+$/, "").split("/").pop() || null;
}

const githubCache = new Map<string, { data: GitHubProfileStats; expiresAt: number }>();

function stripHtml(raw: string): string {
  return raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function parseCompactNumber(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/,/g, "").trim().toLowerCase();
  if (cleaned.endsWith("k")) return Math.round(parseFloat(cleaned) * 1000);
  if (cleaned.endsWith("m")) return Math.round(parseFloat(cleaned) * 1000000);
  const n = parseInt(cleaned, 10);
  return Number.isFinite(n) ? n : 0;
}

async function fetchGitHubContributions(
  username: string
): Promise<{ totalContributions: number; contributions: GitHubContributionDay[] }> {
  try {
    const res = await fetch(
      `https://github.com/users/${encodeURIComponent(username)}/contributions`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          Accept: "text/html,application/xhtml+xml",
        },
        cache: "no-store",
      }
    );
    if (!res.ok) return { totalContributions: 0, contributions: [] };

    const html = await res.text();
    const totalMatch = html.match(/([\d,]+)\s+contributions?\s+in\s+the\s+last\s+year/i);
    const totalContributions = totalMatch ? parseCompactNumber(totalMatch[1]) : 0;

    const days: GitHubContributionDay[] = [];
    const tdRegex = /data-date="(\d{4}-\d{2}-\d{2})"[^>]*data-level="([0-4])"|data-level="([0-4])"[^>]*data-date="(\d{4}-\d{2}-\d{2})"/g;
    let match: RegExpExecArray | null;
    while ((match = tdRegex.exec(html)) !== null) {
      const date = match[1] || match[4];
      const level = Number(match[2] ?? match[3] ?? 0);
      if (date) {
        days.push({ date, level });
      }
    }

    days.sort((a, b) => a.date.localeCompare(b.date));
    // Keep the most recent 20 weeks (140 days) for a crisp, responsive grid
    const recentDays = days.slice(-140);
    return { totalContributions, contributions: recentDays };
  } catch {
    return { totalContributions: 0, contributions: [] };
  }
}

async function fetchGitHubFromPublicPage(
  username: string
): Promise<{ data?: GitHubProfileStats; error?: string }> {
  try {
    const [res, contrib] = await Promise.all([
      fetch(`https://github.com/${encodeURIComponent(username)}?tab=repositories`, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          Accept: "text/html,application/xhtml+xml",
        },
        cache: "no-store",
      }),
      fetchGitHubContributions(username),
    ]);

    if (res.status === 404) {
      return { error: `GitHub user "${username}" not found.` };
    }
    if (!res.ok) {
      return { error: `GitHub returned ${res.status}. Try again shortly.` };
    }

    const html = await res.text();

    const nameMatch = html.match(/itemprop="name"[^>]*>([\s\S]*?)<\/span>/);
    const name = nameMatch ? stripHtml(nameMatch[1]) || null : null;

    const avatarMatch =
      html.match(/<meta property="og:image" content="([^"]+)"/) ||
      html.match(/class="avatar avatar-user[^"]*"[^>]*src="([^"]+)"/);
    const avatarUrl = avatarMatch
      ? avatarMatch[1]
      : `https://github.com/${encodeURIComponent(username)}.png`;

    const bioMatch = html.match(/data-bio-text="([^"]*)"/);
    const bio = bioMatch?.[1]?.trim() || null;

    const followersMatch = html.match(
      /href="[^"]*\?tab=followers"[\s\S]*?<span[^>]*class="text-bold[^"]*"[^>]*>([\s\S]*?)<\/span>/
    );
    const followingMatch = html.match(
      /href="[^"]*\?tab=following"[\s\S]*?<span[^>]*class="text-bold[^"]*"[^>]*>([\s\S]*?)<\/span>/
    );
    const reposCountMatch = html.match(
      /data-tab-item="repositories"[\s\S]*?<span[^>]*class="Counter"[^>]*>([\s\S]*?)<\/span>/
    );

    const followers = parseCompactNumber(followersMatch ? stripHtml(followersMatch[1]) : "0");
    const following = parseCompactNumber(followingMatch ? stripHtml(followingMatch[1]) : "0");

    // Extract repository list items from the repositories tab
    const repoBlocks = html.split('<li class="col-12 d-flex flex-justify-between');
    const recentRepos: GitHubRepoSummary[] = [];
    const langCounts = new Map<string, number>();
    let totalStars = 0;

    for (let i = 1; i < repoBlocks.length && i <= 15; i++) {
      const block = repoBlocks[i];
      const hrefMatch = block.match(/itemprop="name codeRepository"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
      if (!hrefMatch) continue;

      const repoPath = hrefMatch[1];
      const repoName = stripHtml(hrefMatch[2]);
      const descMatch = block.match(/itemprop="description"[^>]*>([\s\S]*?)<\/p>/);
      const langMatch = block.match(/itemprop="programmingLanguage"[^>]*>([\s\S]*?)<\/span>/);
      const starMatch = block.match(/href="[^"]*\/stargazers"[^>]*>[\s\S]*?<\/svg>([\s\S]*?)<\/a>/);
      const forkMatch = block.match(/href="[^"]*\/forks"[^>]*>[\s\S]*?<\/svg>([\s\S]*?)<\/a>/);

      const language = langMatch ? stripHtml(langMatch[1]) || null : null;
      const stars = parseCompactNumber(starMatch ? stripHtml(starMatch[1]) : "0");
      const forks = parseCompactNumber(forkMatch ? stripHtml(forkMatch[1]) : "0");

      totalStars += stars;
      if (language) {
        langCounts.set(language, (langCounts.get(language) || 0) + 1);
      }

      if (recentRepos.length < 4) {
        recentRepos.push({
          name: repoName,
          description: descMatch ? stripHtml(descMatch[1]) || null : null,
          language,
          stars,
          forks,
          htmlUrl: `https://github.com${repoPath}`,
          updatedAt: new Date().toISOString(),
        });
      }
    }

    const publicRepos = reposCountMatch
      ? parseCompactNumber(stripHtml(reposCountMatch[1]))
      : recentRepos.length;

    const topLanguages = Array.from(langCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([lang]) => lang);

    return {
      data: {
        username,
        name,
        avatarUrl,
        bio,
        htmlUrl: `https://github.com/${encodeURIComponent(username)}`,
        publicRepos,
        followers,
        following,
        totalStars,
        totalContributions: contrib.totalContributions,
        contributions: contrib.contributions,
        topLanguages,
        recentRepos,
      },
    };
  } catch {
    return { error: "Could not reach GitHub right now." };
  }
}

async function fetchGitHubStats(
  rawInput: string,
  bypassCache = false
): Promise<{ data?: GitHubProfileStats; error?: string }> {
  const username = extractUsername(rawInput, "github");
  if (!username) return { error: "Invalid GitHub username or URL." };

  const cached = !bypassCache ? githubCache.get(username.toLowerCase()) : undefined;
  if (cached && cached.expiresAt > Date.now()) {
    return { data: cached.data };
  }

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "CareerLaunch-Student-Portal",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  try {
    const [userRes, reposRes, contrib] = await Promise.all([
      fetch(`https://api.github.com/users/${encodeURIComponent(username)}`, {
        headers,
        cache: "no-store",
      }),
      fetch(`https://api.github.com/users/${encodeURIComponent(username)}/repos?sort=updated&per_page=12`, {
        headers,
        cache: "no-store",
      }),
      fetchGitHubContributions(username),
    ]);

    if (userRes.status === 404) {
      return { error: `GitHub user "${username}" not found.` };
    }
    if (userRes.status === 403 || userRes.status === 429) {
      const fallback = await fetchGitHubFromPublicPage(username);
      if (fallback.data) {
        githubCache.set(username.toLowerCase(), {
          data: fallback.data,
          expiresAt: Date.now() + 5 * 60 * 1000,
        });
      }
      return fallback;
    }
    if (!userRes.ok) {
      return { error: `GitHub API returned ${userRes.status}. Try again shortly.` };
    }

    const userJson = await userRes.json();
    const reposJson = reposRes.ok ? await reposRes.json() : [];
    const reposList = Array.isArray(reposJson) ? reposJson : [];

    let totalStars = 0;
    const langCounts = new Map<string, number>();

    for (const repo of reposList) {
      totalStars += Number(repo?.stargazers_count || 0);
      if (repo?.language) {
        langCounts.set(repo.language, (langCounts.get(repo.language) || 0) + 1);
      }
    }

    const topLanguages = Array.from(langCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([lang]) => lang);

    const recentRepos: GitHubRepoSummary[] = reposList
      .filter((r) => !r?.fork)
      .slice(0, 4)
      .map((r) => ({
        name: r.name,
        description: r.description || null,
        language: r.language || null,
        stars: Number(r.stargazers_count || 0),
        forks: Number(r.forks_count || 0),
        htmlUrl: r.html_url,
        updatedAt: r.updated_at,
      }));

    const data: GitHubProfileStats = {
      username: userJson.login,
      name: userJson.name || null,
      avatarUrl: userJson.avatar_url,
      bio: userJson.bio || null,
      htmlUrl: userJson.html_url,
      publicRepos: Number(userJson.public_repos || 0),
      followers: Number(userJson.followers || 0),
      following: Number(userJson.following || 0),
      totalStars,
      totalContributions: contrib.totalContributions,
      contributions: contrib.contributions,
      topLanguages,
      recentRepos,
    };

    githubCache.set(username.toLowerCase(), {
      data,
      expiresAt: Date.now() + 5 * 60 * 1000,
    });

    return { data };
  } catch {
    return fetchGitHubFromPublicPage(username);
  }
}

async function fetchLeetCodeStats(rawInput: string): Promise<{ data?: LeetCodeProfileStats; error?: string }> {
  const username = extractUsername(rawInput, "leetcode");
  if (!username) return { error: "Invalid LeetCode username or URL." };

  const query = `
    query getUserProfile($username: String!) {
      matchedUser(username: $username) {
        username
        profile {
          realName
          userAvatar
          ranking
        }
        submitStats {
          acSubmissionNum {
            difficulty
            count
          }
        }
        userCalendar {
          streak
          totalActiveDays
        }
      }
    }
  `;

  try {
    const res = await fetch("https://leetcode.com/graphql", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) CareerLaunch/1.0",
        Referer: "https://leetcode.com",
      },
      body: JSON.stringify({ query, variables: { username } }),
      cache: "no-store",
    });

    if (!res.ok) {
      return { error: `LeetCode returned ${res.status}. Try again shortly.` };
    }

    const json = await res.json();
    const matched = json?.data?.matchedUser;
    if (!matched) {
      return { error: `LeetCode user "${username}" not found.` };
    }

    const acNums: Array<{ difficulty: string; count: number }> =
      matched?.submitStats?.acSubmissionNum || [];
    const getCount = (diff: string) =>
      Number(acNums.find((item) => item.difficulty === diff)?.count || 0);

    return {
      data: {
        username: matched.username,
        realName: matched.profile?.realName || null,
        avatarUrl: matched.profile?.userAvatar || null,
        profileUrl: `https://leetcode.com/u/${encodeURIComponent(matched.username)}/`,
        ranking: matched.profile?.ranking ? Number(matched.profile.ranking) : null,
        streak: Number(matched.userCalendar?.streak || 0),
        totalActiveDays: Number(matched.userCalendar?.totalActiveDays || 0),
        solved: {
          total: getCount("All"),
          easy: getCount("Easy"),
          medium: getCount("Medium"),
          hard: getCount("Hard"),
        },
      },
    };
  } catch {
    return { error: "Could not reach LeetCode right now." };
  }
}

export async function GET(req: NextRequest) {
  try {
    const { user } = await requireRole(["student"], req);
    let fileProfile: any = null;
    try {
      const db = readDb();
      fileProfile = db.studentProfiles.find((p) => p.userId === user.id) || null;
    } catch {
      fileProfile = null;
    }

    const dbProfile = await (prisma.studentProfile as any)
      .findUnique({
        where: { userId: user.id },
        select: { githubUrl: true, fieldMetadata: true },
      })
      .catch(() => null);

    const meta =
      dbProfile?.fieldMetadata && typeof dbProfile.fieldMetadata === "object"
        ? (dbProfile.fieldMetadata as Record<string, any>)
        : {};

    const { searchParams } = new URL(req.url);
    const refresh = searchParams.get("refresh") === "1";

    const storedGithub =
      typeof dbProfile?.githubUrl === "string" && dbProfile.githubUrl.trim()
        ? dbProfile.githubUrl
        : fileProfile?.githubUrl || "";
    const storedLeetcode =
      typeof meta.leetcodeUrl === "string"
        ? meta.leetcodeUrl
        : fileProfile?.leetcodeUrl || "";

    const githubInput = searchParams.has("github")
      ? searchParams.get("github") || ""
      : storedGithub;
    const leetcodeInput = searchParams.has("leetcode")
      ? searchParams.get("leetcode") || ""
      : storedLeetcode;

    const [githubResult, leetcodeResult] = await Promise.all([
      githubInput.trim()
        ? fetchGitHubStats(githubInput, refresh)
        : Promise.resolve({} as { data?: GitHubProfileStats; error?: string }),
      leetcodeInput.trim()
        ? fetchLeetCodeStats(leetcodeInput)
        : Promise.resolve({} as { data?: LeetCodeProfileStats; error?: string }),
    ]);

    return NextResponse.json({
      success: true,
      syncedAt: new Date().toISOString(),
      github: githubResult.data || null,
      githubError: githubResult.error || null,
      leetcode: leetcodeResult.data || null,
      leetcodeError: leetcodeResult.error || null,
    });
  } catch (err) {
    return handleAuthError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { user } = await requireRole(["student"], req);
    const body = await req.json();
    const githubInput = typeof body?.githubUrl === "string" ? body.githubUrl.trim() : "";
    const leetcodeInput = typeof body?.leetcodeUrl === "string" ? body.leetcodeUrl.trim() : "";

    const ghUsername = extractUsername(githubInput, "github");
    const lcUsername = extractUsername(leetcodeInput, "leetcode");

    const normalizedGithubUrl = ghUsername ? `https://github.com/${ghUsername}` : "";
    const normalizedLeetcodeUrl = lcUsername ? `https://leetcode.com/u/${lcUsername}` : "";

    try {
      const db = readDb();
      if (!db.studentProfiles) db.studentProfiles = [];
      let profile = db.studentProfiles.find((p) => p.userId === user.id);
      if (!profile) {
        profile = {
          userId: user.id,
          skills: [],
          projects: [],
          experience: [],
          certifications: [],
          achievements: [],
          updatedAt: new Date().toISOString(),
        };
        db.studentProfiles.push(profile);
      }
      profile.githubUrl = normalizedGithubUrl || undefined;
      profile.leetcodeUrl = normalizedLeetcodeUrl || undefined;
      profile.updatedAt = new Date().toISOString();
      writeDb(db);
    } catch {
      // ignore read-only FS
    }

    const saveDbPromise = (async () => {
      try {
        const dbProfile = await (prisma.studentProfile as any)
          .findUnique({
            where: { userId: user.id },
            select: { id: true, fieldMetadata: true },
          })
          .catch(() => null);

        const nowIso = new Date().toISOString();
        if (dbProfile) {
          const nextMeta =
            dbProfile.fieldMetadata && typeof dbProfile.fieldMetadata === "object"
              ? { ...(dbProfile.fieldMetadata as Record<string, any>) }
              : {};
          nextMeta.githubUrl = { source: "STUDENT", confirmed: true, updatedAt: nowIso };
          nextMeta.leetcodeUrl = normalizedLeetcodeUrl;
          await (prisma.studentProfile as any)
            .update({
              where: { id: dbProfile.id },
              data: {
                githubUrl: normalizedGithubUrl || null,
                profileVersion: { increment: 1 },
                fieldMetadata: nextMeta,
              },
            })
            .catch(() => {});
        } else {
          await profileService.updateProfile(user.id, {
            githubUrl: normalizedGithubUrl,
            source: "STUDENT",
            confirmed: true,
          });
        }
      } catch {
        // ignore if Supabase is unreachable
      }
    })();

    const [, githubResult, leetcodeResult] = await Promise.all([
      saveDbPromise,
      normalizedGithubUrl
        ? fetchGitHubStats(normalizedGithubUrl, true)
        : Promise.resolve({} as { data?: GitHubProfileStats; error?: string }),
      normalizedLeetcodeUrl
        ? fetchLeetCodeStats(normalizedLeetcodeUrl)
        : Promise.resolve({} as { data?: LeetCodeProfileStats; error?: string }),
    ]);

    invalidateStudentDataCaches(user.id);
    invalidateRecommendedCache(user.id);

    return NextResponse.json({
      success: true,
      syncedAt: new Date().toISOString(),
      githubUrl: normalizedGithubUrl,
      leetcodeUrl: normalizedLeetcodeUrl,
      github: githubResult.data || null,
      githubError: githubResult.error || null,
      leetcode: leetcodeResult.data || null,
      leetcodeError: leetcodeResult.error || null,
    });
  } catch (err) {
    return handleAuthError(err);
  }
}
