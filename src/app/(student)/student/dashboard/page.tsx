"use client";

import * as React from "react";
import Link from "next/link";
import {
  Compass,
  Sparkles,
  Send,
  BookMarked,
  Award,
  Building2,
  MapPin,
  Clock,
  ArrowRight,
  ExternalLink,
  MessageSquare,
  Target,
  FileText,
  CheckCircle2,
  AlertCircle,
  UserCheck,
} from "lucide-react";
import { PillButton } from "@/components/ui/pill-button";
import { cachedFetchJson, getCachedJsonSnapshot, prefetchJson } from "@/lib/client/fastCache";
import { cn } from "@/lib/utils";

interface DashboardMetrics {
  activeApplicationsCount: number;
  totalApplicationsCount: number;
  interviewingCount: number;
  offerCount: number;
  totalSkillsCount: number;
  topSkillNames: string[];
  recommendedCount: number;
  savedCount: number;
}

interface ReadinessItem {
  id: string;
  label: string;
  done: boolean;
  href: string;
}

interface ProfileSummary {
  firstName: string;
  subtitle: string;
  resumeFileName: string | null;
  readinessItems: ReadinessItem[];
  readinessPercent: number;
}

interface TopRecommendation {
  opportunityId: string;
  title: string;
  employer: string;
  location: string;
  workplaceType?: string | null;
  overallScore: number;
  deadline?: string | null;
  applicationUrl?: string;
}

interface SavedPreviewItem {
  id: string;
  opportunityId: string;
  title: string;
  org: string;
  deadline?: string | null;
}

export default function StudentDashboardPage() {
  const [metrics, setMetrics] = React.useState<DashboardMetrics>({
    activeApplicationsCount: 0,
    totalApplicationsCount: 0,
    interviewingCount: 0,
    offerCount: 0,
    totalSkillsCount: 0,
    topSkillNames: [],
    recommendedCount: 0,
    savedCount: 0,
  });
  const [profileSummary, setProfileSummary] = React.useState<ProfileSummary>({
    firstName: "",
    subtitle: "",
    resumeFileName: null,
    readinessItems: [],
    readinessPercent: 0,
  });
  const [topMatches, setTopMatches] = React.useState<TopRecommendation[]>([]);
  const [recentApplications, setRecentApplications] = React.useState<any[]>([]);
  const [savedPreview, setSavedPreview] = React.useState<SavedPreviewItem[]>([]);
  const hasInitialCache = Boolean(
    getCachedJsonSnapshot("/api/student/applications") &&
      getCachedJsonSnapshot("/api/profile/student?summary=1") &&
      getCachedJsonSnapshot("/api/student/saved")
  );
  const [loading, setLoading] = React.useState(!hasInitialCache);
  const [recLoading, setRecLoading] = React.useState(
    !getCachedJsonSnapshot("/api/student/recommended?limit=10")
  );

  React.useEffect(() => {
    let mounted = true;

    const applyCoreData = (appsVal: any, profileVal: any, savedVal: any) => {
      if (!mounted) return;
      const apps = appsVal?.success ? appsVal.applications || [] : [];
      const userObj = profileVal?.success ? profileVal.user || null : null;
      const profile = profileVal?.success ? profileVal.profile || null : null;

      const profileSkills: any[] = profile?.skills || [];
      const topSkillNames = profileSkills
        .map((s: any) => (typeof s === "string" ? s : s?.name))
        .filter((n: unknown): n is string => typeof n === "string" && n.trim().length > 0)
        .slice(0, 3);

      const saved = savedVal?.success ? savedVal.saved || [] : [];

      const activeApps = apps.filter((a: any) => {
        const s = (a.status || "").toUpperCase();
        return s !== "WITHDRAWN" && s !== "REJECTED";
      });
      const interviewingCount = apps.filter((a: any) =>
        /INTERVIEW|SHORTLIST/i.test(a.status || "")
      ).length;
      const offerCount = apps.filter((a: any) =>
        /OFFER|SELECTED|ACCEPTED/i.test(a.status || "")
      ).length;

      const fullName =
        typeof userObj?.name === "string" && userObj.name.trim()
          ? userObj.name.trim()
          : typeof profile?.name === "string"
          ? profile.name.trim()
          : "";
      const firstName = fullName ? fullName.split(/\s+/)[0] : "";
      const subtitleParts = [
        profile?.degree,
        profile?.branch,
        profile?.graduationYear ? `Class of ${profile.graduationYear}` : "",
      ].filter(Boolean);

      const hasSkills = profileSkills.length > 0;
      const hasResume = Boolean(profile?.resume?.fileName);
      const hasProjects = Array.isArray(profile?.projects) && profile.projects.length > 0;
      const hasTargetRoles =
        (Array.isArray(profile?.targetRoles) && profile.targetRoles.length > 0) ||
        (Array.isArray(profile?.careerInterests) && profile.careerInterests.length > 0);

      const readinessItems: ReadinessItem[] = [
        { id: "skills", label: "Skills Added", done: hasSkills, href: "/student/profile" },
        { id: "resume", label: "Resume Uploaded", done: hasResume, href: "/student/profile" },
        { id: "projects", label: "Projects Added", done: hasProjects, href: "/student/profile" },
        { id: "roles", label: "Target Roles Set", done: hasTargetRoles, href: "/student/profile" },
      ];
      const doneCount = readinessItems.filter((item) => item.done).length;
      const readinessPercent = Math.round((doneCount / readinessItems.length) * 100);

      setProfileSummary({
        firstName,
        subtitle: subtitleParts.join(" · "),
        resumeFileName: profile?.resume?.fileName || null,
        readinessItems,
        readinessPercent,
      });

      setMetrics((prev) => ({
        ...prev,
        activeApplicationsCount: activeApps.length,
        totalApplicationsCount: apps.length,
        interviewingCount,
        offerCount,
        totalSkillsCount: profileSkills.length,
        topSkillNames,
        savedCount: saved.length,
      }));

      setRecentApplications(apps.slice(0, 3));
      setSavedPreview(
        saved.slice(0, 3).map((item: any) => ({
          id: String(item.id || item.opportunityId || Math.random()),
          opportunityId: String(item.opportunityId || item.opportunity?.id || item.id),
          title: item.opportunity?.title || item.title || "Saved Opportunity",
          org: item.opportunity?.org || item.opportunity?.employer || item.org || "Company",
          deadline: item.opportunity?.deadline || item.deadline || null,
        }))
      );
    };

    // Hydrate synchronously if already cached across route switches
    const snapApps = getCachedJsonSnapshot("/api/student/applications");
    const snapProf = getCachedJsonSnapshot("/api/profile/student?summary=1");
    const snapSaved = getCachedJsonSnapshot("/api/student/saved");
    if (snapApps && snapProf && snapSaved) {
      applyCoreData(snapApps, snapProf, snapSaved);
      setLoading(false);
    }

    const snapRec = getCachedJsonSnapshot("/api/student/recommended?limit=10");
    if (snapRec?.success) {
      const recItems = snapRec.items || snapRec.matches || [];
      const recTotal = snapRec.totalCount ?? recItems.length;
      setTopMatches(recItems.slice(0, 3));
      setMetrics((prev) => ({ ...prev, recommendedCount: recTotal }));
      setRecLoading(false);
    }

    async function loadFastDashboardData() {
      try {
        const [appsRes, profileRes, savedRes] = await Promise.all([
          cachedFetchJson("/api/student/applications", { staleTimeMs: 25_000 }),
          cachedFetchJson("/api/profile/student?summary=1", { staleTimeMs: 25_000 }),
          cachedFetchJson("/api/student/saved", { staleTimeMs: 25_000 }),
        ]);

        applyCoreData(appsRes.data, profileRes.data, savedRes.data);
      } catch (err) {
        console.error("Failed loading student dashboard data:", err);
      } finally {
        if (mounted) setLoading(false);
      }
    }

    async function loadRecommendations() {
      try {
        const res = await cachedFetchJson("/api/student/recommended?limit=10", {
          staleTimeMs: 30_000,
          onRevalidate: (fresh) => {
            if (!mounted || !fresh?.success) return;
            const recItems = fresh.items || fresh.matches || [];
            const recTotal = fresh.totalCount ?? recItems.length;
            setTopMatches(recItems.slice(0, 3));
            setMetrics((prev) => ({ ...prev, recommendedCount: recTotal }));
          },
        });
        if (!mounted) return;
        const data = res.data;
        if (data?.success) {
          const recItems = data.items || data.matches || [];
          const recTotal = data.totalCount ?? recItems.length;
          setTopMatches(recItems.slice(0, 3));
          setMetrics((prev) => ({ ...prev, recommendedCount: recTotal }));
        }
      } catch {
        // ignore recommendations failure on dashboard
      } finally {
        if (mounted) setRecLoading(false);
      }
    }

    loadFastDashboardData();
    loadRecommendations();

    // Gently prefetch Explore Opportunities in the background after initial load
    const idleTimer = setTimeout(() => {
      if (mounted) {
        prefetchJson("/api/opportunities?page=1&limit=20", 60_000);
      }
    }, 600);

    return () => {
      mounted = false;
      clearTimeout(idleTimer);
    };
  }, []);

  if (loading) {
    return (
      <div className="space-y-8 animate-pulse">
        <div className="h-12 w-80 bg-slate-200/80 rounded-xl" />
        <div className="h-28 bg-slate-100 border border-border rounded-3xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-32 bg-slate-100 border border-border rounded-2xl" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 h-72 bg-slate-100 border border-border rounded-3xl" />
          <div className="h-72 bg-slate-100 border border-border rounded-3xl" />
        </div>
      </div>
    );
  }

  const hour = new Date().getHours();
  const greetingPrefix =
    hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  return (
    <div className="space-y-7 pb-10">
      {/* Welcome Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#DCEAD2]">
        <div className="space-y-1.5">
          {profileSummary.subtitle && (
            <div className="text-xs font-semibold uppercase tracking-wider text-[#4E8C2B]">
              {profileSummary.subtitle}
            </div>
          )}
          <h1 className="font-heading text-2xl sm:text-3xl font-extrabold tracking-tight text-[#173D32]">
            {profileSummary.firstName
              ? `${greetingPrefix}, ${profileSummary.firstName}`
              : `${greetingPrefix}!`}
          </h1>
          <p className="text-xs sm:text-sm text-[#173D32]/70">
            Here&apos;s your career readiness, top role matches, and application pipeline at a glance.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link href="/student/skill-gap">
            <PillButton variant="secondary" size="sm" className="text-xs flex items-center gap-1.5">
              <Target className="size-3.5 text-[#4E8C2B]" />
              <span>Skill Gap &amp; ATS</span>
            </PillButton>
          </Link>
          <Link href="/opportunities">
            <PillButton variant="primary" size="sm" className="text-xs flex items-center gap-1.5 shadow-sm">
              <Compass className="size-3.5" />
              <span>Explore Opportunities</span>
            </PillButton>
          </Link>
        </div>
      </div>

      {/* Real Metric Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        {/* Profile Skills Card */}
        <div className="p-5 rounded-2xl bg-white border border-[#DCEAD2] hover:border-[#A3D977] transition-all shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#173D32]/60">
              Profile Skills
            </span>
            <div className="size-9 rounded-xl bg-[#EAF3E2] border border-[#C8DDB8] text-[#4E8C2B] flex items-center justify-center">
              <Award className="size-4" />
            </div>
          </div>
          <div className="mt-4 space-y-1">
            <div className="font-heading text-2xl font-bold text-[#173D32]">
              {metrics.totalSkillsCount}
            </div>
            <p className="text-[11px] text-[#173D32]/65 truncate">
              {metrics.topSkillNames.length > 0
                ? metrics.topSkillNames.join(", ")
                : "Add skills in your profile"}
            </p>
            <div className="text-xs pt-0.5">
              <Link href="/student/profile" className="text-[#173D32] hover:text-[#4E8C2B] font-semibold hover:underline">
                Manage skills &rarr;
              </Link>
            </div>
          </div>
        </div>

        {/* Recommended Matches Card */}
        <div className="p-5 rounded-2xl bg-white border border-[#DCEAD2] hover:border-[#A3D977] transition-all shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#173D32]/60">
              Eligible Matches
            </span>
            <div className="size-9 rounded-xl bg-[#EAF3E2] border border-[#C8DDB8] text-[#4E8C2B] flex items-center justify-center">
              <Sparkles className="size-4" />
            </div>
          </div>
          <div className="mt-4 space-y-1">
            <div className="font-heading text-2xl font-bold text-[#173D32]">
              {metrics.recommendedCount}
            </div>
            <p className="text-[11px] text-[#173D32]/65">
              Ranked by skills &amp; cohort fit
            </p>
            <div className="text-xs pt-0.5">
              <Link href="/student/recommended" className="text-[#173D32] hover:text-[#4E8C2B] font-semibold hover:underline">
                View recommendations &rarr;
              </Link>
            </div>
          </div>
        </div>

        {/* Applications Card */}
        <div className="p-5 rounded-2xl bg-white border border-[#DCEAD2] hover:border-[#A3D977] transition-all shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#173D32]/60">
              Tracked Applications
            </span>
            <div className="size-9 rounded-xl bg-[#EAF3E2] border border-[#C8DDB8] text-[#4E8C2B] flex items-center justify-center">
              <Send className="size-4" />
            </div>
          </div>
          <div className="mt-4 space-y-1">
            <div className="font-heading text-2xl font-bold text-[#173D32]">
              {metrics.activeApplicationsCount}
              <span className="text-xs font-normal text-[#173D32]/60 ml-1.5">
                active ({metrics.totalApplicationsCount} total)
              </span>
            </div>
            <p className="text-[11px] text-[#173D32]/65">
              {metrics.interviewingCount} interviewing · {metrics.offerCount} offers
            </p>
            <div className="text-xs pt-0.5">
              <Link href="/student/applications" className="text-[#173D32] hover:text-[#4E8C2B] font-semibold hover:underline">
                Open tracker &rarr;
              </Link>
            </div>
          </div>
        </div>

        {/* Saved Opportunities Card */}
        <div className="p-5 rounded-2xl bg-white border border-[#DCEAD2] hover:border-[#A3D977] transition-all shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#173D32]/60">
              Saved Opportunities
            </span>
            <div className="size-9 rounded-xl bg-[#EAF3E2] border border-[#C8DDB8] text-[#4E8C2B] flex items-center justify-center">
              <BookMarked className="size-4" />
            </div>
          </div>
          <div className="mt-4 space-y-1">
            <div className="font-heading text-2xl font-bold text-[#173D32]">
              {metrics.savedCount}
            </div>
            <p className="text-[11px] text-[#173D32]/65">
              Bookmarked roles to review
            </p>
            <div className="text-xs pt-0.5">
              <Link href="/student/saved" className="text-[#173D32] hover:text-[#4E8C2B] font-semibold hover:underline">
                View saved &rarr;
              </Link>
            </div>
          </div>
        </div>
      </div>

      {/* Core Tools Quick Launchpad */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          {
            title: "Skill Gap Analysis",
            desc: "See missing skills & get a prep plan.",
            href: "/student/skill-gap",
            icon: Target,
          },
          {
            title: "ATS Resume Check",
            desc: "Score resume keywords & rewrite bullets.",
            href: "/student/skill-gap",
            icon: FileText,
          },
          {
            title: "Mock Interview Prep",
            desc: "Practice role-specific questions with AI.",
            href: "/student/interview-prep",
            icon: MessageSquare,
          },
          {
            title: "Explore Opportunities",
            desc: "Filter live tech internships & jobs.",
            href: "/opportunities",
            icon: Compass,
          },
        ].map((tool) => {
          const Icon = tool.icon;
          return (
            <Link
              key={tool.title}
              href={tool.href}
              className="group p-4 rounded-2xl bg-white border border-[#DCEAD2] hover:border-[#A3D977] transition-all shadow-xs flex items-start gap-3"
            >
              <div className="size-9 rounded-xl bg-[#EAF3E2] border border-[#C8DDB8] text-[#173D32] group-hover:bg-[#173D32] group-hover:text-[#A3D977] group-hover:border-[#173D32] transition-colors flex items-center justify-center shrink-0">
                <Icon className="size-4" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-bold text-[#173D32] group-hover:text-[#4E8C2B] transition-colors flex items-center gap-1">
                  <span>{tool.title}</span>
                  <ArrowRight className="size-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                </div>
                <p className="text-[11px] text-[#173D32]/65 mt-0.5 leading-snug">
                  {tool.desc}
                </p>
              </div>
            </Link>
          );
        })}
      </div>

      {/* Main Grid: Top Recommended Matches (2 cols) & Pipeline + Saved (1 col) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Top Recommended Opportunities */}
        <div className="lg:col-span-2 space-y-4">
          <div className="flex items-center justify-between pb-2 border-b border-border">
            <h3 className="font-heading text-sm font-bold text-foreground uppercase tracking-wider">
              Top Recommended for You
            </h3>
            <Link href="/student/recommended" className="text-xs font-semibold text-primary hover:underline flex items-center gap-1">
              View all ({metrics.recommendedCount})
              <ArrowRight className="size-3.5" />
            </Link>
          </div>

          {recLoading ? (
            <div className="space-y-3 animate-pulse">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-32 rounded-2xl bg-white border border-[#DCEAD2]" />
              ))}
            </div>
          ) : topMatches.length === 0 ? (
            <div className="p-8 rounded-3xl bg-card border border-border text-center space-y-3 shadow-xs">
              <Sparkles className="size-8 text-muted-foreground/60 mx-auto" />
              <h4 className="font-heading font-bold text-foreground text-sm">
                No recommendations matched yet
              </h4>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                Add skills to your profile or browse Explore Opportunities to discover roles tailored to your degree and cohort.
              </p>
              <div className="pt-1 flex justify-center gap-2.5">
                <Link href="/student/profile">
                  <PillButton variant="secondary" size="sm">Update Profile</PillButton>
                </Link>
                <Link href="/opportunities">
                  <PillButton variant="primary" size="sm">Explore Opportunities</PillButton>
                </Link>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {topMatches.map((item) => (
                <div
                  key={item.opportunityId}
                  className="p-5 rounded-2xl bg-white border border-[#DCEAD2] hover:border-[#A3D977] transition-all shadow-xs flex flex-col gap-3.5"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#173D32]/65">
                        <span className="inline-flex items-center gap-1 font-semibold text-[#173D32]">
                          <Building2 className="size-3.5 text-[#4E8C2B]" />
                          {item.employer}
                        </span>
                        <span>•</span>
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="size-3" />
                          {item.location}
                        </span>
                        {item.deadline && (
                          <>
                            <span>•</span>
                            <span className="inline-flex items-center gap-1">
                              <Clock className="size-3" />
                              Due {new Date(item.deadline).toLocaleDateString()}
                            </span>
                          </>
                        )}
                      </div>
                      <Link
                        href={`/opportunities/${item.opportunityId}`}
                        className="block font-heading text-base font-bold text-[#173D32] hover:text-[#4E8C2B] transition-colors truncate"
                      >
                        {item.title}
                      </Link>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#DCEAD2]">
                    <Link
                      href={`/student/skill-gap?opportunityId=${encodeURIComponent(item.opportunityId)}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#EAF3E2] border border-[#C8DDB8] text-[#173D32] hover:bg-[#DCEAD2] text-xs font-semibold transition-colors"
                    >
                      <Target className="size-3.5 text-[#4E8C2B]" />
                      Skill Gap &amp; ATS
                    </Link>
                    <Link
                      href={`/student/interview-prep?opportunityId=${encodeURIComponent(item.opportunityId)}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#FAFAF5] border border-[#DCEAD2] text-[#173D32] hover:bg-[#EAF3E2] hover:border-[#C8DDB8] text-xs font-semibold transition-colors"
                    >
                      <MessageSquare className="size-3.5 text-[#4E8C2B]" />
                      Interview Prep
                    </Link>
                    <Link
                      href={`/opportunities/${item.opportunityId}`}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full border border-[#DCEAD2] bg-white hover:bg-[#FAFAF5] text-xs font-semibold text-[#173D32] transition-colors ml-auto"
                    >
                      Details
                      <ExternalLink className="size-3" />
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right Column: Pipeline + Recent Applications + Saved Preview */}
        <div className="space-y-6">
          {/* Recent Applications */}
          <div className="space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-border">
              <h3 className="font-heading text-sm font-bold text-foreground uppercase tracking-wider">
                Application Pipeline
              </h3>
              <Link href="/student/applications" className="text-xs font-semibold text-primary hover:underline">
                View all
              </Link>
            </div>

            <div className="grid grid-cols-4 gap-2">
              {[
                { label: "Saved", count: metrics.savedCount },
                { label: "Active", count: metrics.activeApplicationsCount },
                { label: "Interview", count: metrics.interviewingCount },
                { label: "Offers", count: metrics.offerCount },
              ].map((stage) => (
                <div
                  key={stage.label}
                  className="p-2.5 rounded-xl bg-card border border-border text-center"
                >
                  <div className="font-heading text-base font-extrabold text-foreground">
                    {stage.count}
                  </div>
                  <div className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
                    {stage.label}
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-2.5">
              {recentApplications.map((app) => (
                <Link
                  key={app.id}
                  href="/student/applications"
                  className="block p-3.5 rounded-2xl bg-card border border-border hover:border-primary/40 transition-all shadow-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="font-bold uppercase text-teal-700 bg-teal-50 px-2 py-0.5 rounded-full border border-teal-200">
                      {app.status || "Submitted"}
                    </span>
                    <span className="text-muted-foreground">
                      {new Date(app.appliedAt).toLocaleDateString()}
                    </span>
                  </div>
                  <h4 className="text-xs font-bold text-foreground line-clamp-1">
                    {app.opportunity?.title || "Tracked Opportunity"}
                  </h4>
                  <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                    <Building2 className="size-3 text-primary shrink-0" />
                    <span className="truncate">
                      {app.opportunity?.employer || app.opportunity?.org || "Authoritative Source"}
                    </span>
                  </div>
                </Link>
              ))}

              {recentApplications.length === 0 && (
                <div className="p-5 rounded-2xl bg-card border border-dashed border-border text-center space-y-1.5 shadow-xs">
                  <Send className="size-5 text-muted-foreground/60 mx-auto" />
                  <p className="text-xs text-muted-foreground">
                    No applications tracked yet.
                  </p>
                  <Link href="/student/recommended" className="text-xs text-primary hover:underline block font-semibold">
                    Browse recommended jobs &rarr;
                  </Link>
                </div>
              )}
            </div>
          </div>

          {/* Saved Opportunities Preview */}
          <div className="space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-border">
              <h3 className="font-heading text-sm font-bold text-foreground uppercase tracking-wider">
                Saved Roles
              </h3>
              <Link href="/student/saved" className="text-xs font-semibold text-primary hover:underline">
                View all ({metrics.savedCount})
              </Link>
            </div>

            {savedPreview.length > 0 ? (
              <div className="space-y-2.5">
                {savedPreview.map((item) => (
                  <Link
                    key={item.id}
                    href={`/opportunities/${item.opportunityId}`}
                    className="block p-3.5 rounded-2xl bg-card border border-border hover:border-amber-400/60 transition-all shadow-xs space-y-1"
                  >
                    <h4 className="text-xs font-bold text-foreground line-clamp-1">
                      {item.title}
                    </h4>
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                      <span className="truncate">{item.org}</span>
                      {item.deadline && (
                        <span className="shrink-0 ml-2">
                          Due {new Date(item.deadline).toLocaleDateString()}
                        </span>
                      )}
                    </div>
                  </Link>
                ))}
              </div>
            ) : (
              <div className="p-5 rounded-2xl bg-card border border-dashed border-border text-center space-y-1.5 shadow-xs">
                <BookMarked className="size-5 text-muted-foreground/60 mx-auto" />
                <p className="text-xs text-muted-foreground">
                  Bookmark roles while exploring to track them here.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
