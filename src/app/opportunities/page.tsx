"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import {
  Search,
  Briefcase,
  MapPin,
  Clock,
  Bookmark,
  ExternalLink,
  CheckCircle2,
  Calendar,
  AlertCircle,
  Building2,
  ArrowRight,
  Flame,
  AlertTriangle,
  GraduationCap,
  Sparkles,
  X,
  SlidersHorizontal,
  Code2,
  Target,
  MessageSquare,
  Globe,
  Cpu,
  Palette,
  Cloud,
  Shield,
  Layers,
  TrendingUp,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Opportunity } from "@/lib/db";
import { cachedFetchJson, getCachedJsonSnapshot, invalidateClientCache } from "@/lib/client/fastCache";
import { cn } from "@/lib/utils";

// --- 4 Consolidated Student Dimensions ---

export const JOB_DOMAINS = [
  { id: "All", label: "All Job Domains", shortLabel: "All Domains", icon: Globe },
  { id: "software", label: "Software Engineering", shortLabel: "Software", icon: Code2 },
  { id: "data_ai_ml", label: "Data Science, AI & ML", shortLabel: "Data & AI", icon: Cpu },
  { id: "design", label: "Product Design & UI/UX", shortLabel: "Design", icon: Palette },
  { id: "devops_cloud", label: "Cloud & DevOps", shortLabel: "Cloud/DevOps", icon: Cloud },
  { id: "security", label: "Cybersecurity", shortLabel: "Security", icon: Shield },
  { id: "product", label: "Product Management", shortLabel: "Product", icon: Layers },
  { id: "business", label: "Business & Analytics", shortLabel: "Business", icon: TrendingUp },
];

export const POSITION_TYPES = [
  { value: "All", label: "All Position Types" },
  { value: "internship", label: "Internship (Summer / Winter / Semester)" },
  { value: "full_time", label: "Full-Time (Fresher / New Grad Job)" },
  { value: "research", label: "Research Fellowship / Lab Project" },
  { value: "contract", label: "Part-Time / Contract" },
];

export const GRADUATION_YEARS = [
  { value: "All", label: "All Graduating Years" },
  { value: "2024", label: "Class of 2024" },
  { value: "2025", label: "Class of 2025" },
  { value: "2026", label: "Class of 2026" },
  { value: "2027", label: "Class of 2027" },
  { value: "2028", label: "Class of 2028+" },
];

export const DEGREE_LEVELS = [
  { value: "All", label: "All Degree Levels" },
  { value: "bachelors", label: "Bachelors (B.Tech / B.E / B.Sc / BCA)" },
  { value: "masters", label: "Masters (M.Tech / M.S / M.Sc / MCA)" },
  { value: "phd", label: "PhD / Doctorate" },
  { value: "any", label: "Any Degree / Diploma" },
];

function formatTimeAgo(dateStr?: string | null): string {
  if (!dateStr) return "";
  const diffMs = Date.now() - new Date(dateStr).getTime();
  if (isNaN(diffMs) || diffMs < 0) return "just now";
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function OpportunitiesExplorerContent() {
  const searchParams = useSearchParams();
  const router = useRouter();

  // Backward compatibility parameter resolution
  const initialCategory = searchParams.get("category") || "";
  let defaultPosition = searchParams.get("positionType") || searchParams.get("type") || "All";
  if (defaultPosition === "All" && initialCategory) {
    const cat = initialCategory.toLowerCase();
    if (cat.includes("intern")) defaultPosition = "internship";
    else if (cat.includes("job")) defaultPosition = "full_time";
    else if (cat.includes("research")) defaultPosition = "research";
  }

  const initialDomain = searchParams.get("domain") || searchParams.get("jobDomain") || "All";
  const initialGradYear = searchParams.get("graduatingYear") || searchParams.get("gradYear") || "All";
  const initialDegree = searchParams.get("degreeLevel") || searchParams.get("degree") || "All";
  const initialQuery = searchParams.get("q") || "";

  const defaultUrl = `/api/opportunities?${[
    initialQuery.trim() ? `q=${encodeURIComponent(initialQuery.trim())}` : "",
    initialDomain !== "All" ? `domain=${encodeURIComponent(initialDomain)}` : "",
    defaultPosition !== "All" ? `positionType=${encodeURIComponent(defaultPosition)}` : "",
    initialGradYear !== "All" ? `graduatingYear=${encodeURIComponent(initialGradYear)}` : "",
    initialDegree !== "All" ? `degreeLevel=${encodeURIComponent(initialDegree)}` : "",
    "page=1",
    "limit=20",
  ]
    .filter(Boolean)
    .join("&")}`;
  const initialOppSnap = getCachedJsonSnapshot<any>(defaultUrl);
  const initialSavedSnap = getCachedJsonSnapshot<any>("/api/student/saved");

  const [opportunities, setOpportunities] = React.useState<Opportunity[]>(
    initialOppSnap?.opportunities || []
  );
  const [loading, setLoading] = React.useState(!initialOppSnap);
  const [error, setError] = React.useState<string | null>(null);
  const [currentPage, setCurrentPage] = React.useState(1);
  const [totalCount, setTotalCount] = React.useState(initialOppSnap?.totalCount || 0);
  const [totalPages, setTotalPages] = React.useState(initialOppSnap?.totalPages || 1);

  // The 4 Core Student Filter States
  const [searchQuery, setSearchQuery] = React.useState(initialQuery);
  const [debouncedSearchQuery, setDebouncedSearchQuery] = React.useState(initialQuery);
  const [selectedDomain, setSelectedDomain] = React.useState(initialDomain);
  const [selectedPosition, setSelectedPosition] = React.useState(defaultPosition);
  const [selectedGradYear, setSelectedGradYear] = React.useState(initialGradYear);
  const [selectedDegree, setSelectedDegree] = React.useState(initialDegree);

  const [bookmarkedIds, setBookmarkedIds] = React.useState<Set<string>>(() => {
    const ids = new Set<string>();
    if (initialSavedSnap?.success && Array.isArray(initialSavedSnap.saved)) {
      for (const item of initialSavedSnap.saved) {
        if (item?.opportunity?.id) ids.add(item.opportunity.id);
      }
    }
    return ids;
  });

  // Hydrate bookmarked opportunity IDs from Supabase on mount (with fast SWR cache)
  React.useEffect(() => {
    let mounted = true;
    cachedFetchJson<any>("/api/student/saved", { staleTimeMs: 30_000 })
      .then((res) => {
        const data = res.data;
        if (!mounted || !data?.success || !Array.isArray(data.saved)) return;
        const ids = new Set<string>(
          data.saved.map((item: any) => item?.opportunity?.id).filter(Boolean)
        );
        setBookmarkedIds(ids);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  const abortControllerRef = React.useRef<AbortController | null>(null);
  const requestIdRef = React.useRef(0);

  // Debounce search input so typing doesn't fire a request on every keystroke
  React.useEffect(() => {
    if (searchQuery === debouncedSearchQuery) return;
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
      setCurrentPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery, debouncedSearchQuery]);

  // Debounced/synced fetch across the 4 streamlined dimensions with client cache + AbortController
  const fetchOpportunities = React.useCallback(async (pageToFetch: number = currentPage) => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const reqId = ++requestIdRef.current;

    const params = new URLSearchParams();
    if (debouncedSearchQuery.trim()) params.set("q", debouncedSearchQuery.trim());
    if (selectedDomain !== "All") params.set("domain", selectedDomain);
    if (selectedPosition !== "All") params.set("positionType", selectedPosition);
    if (selectedGradYear !== "All") params.set("graduatingYear", selectedGradYear);
    if (selectedDegree !== "All") params.set("degreeLevel", selectedDegree);
    params.set("page", pageToFetch.toString());
    params.set("limit", "20");
    const reqUrl = `/api/opportunities?${params.toString()}`;

    const cached = getCachedJsonSnapshot<any>(reqUrl);
    if (cached?.success) {
      setOpportunities(cached.opportunities || []);
      setTotalCount(cached.totalCount || 0);
      setTotalPages(cached.totalPages || 1);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError(null);

    try {
      const res = await cachedFetchJson<any>(reqUrl, {
        staleTimeMs: 45_000,
        ttlMs: 5 * 60 * 1000,
        onRevalidate: (fresh) => {
          if (reqId !== requestIdRef.current || !fresh?.success) return;
          setOpportunities(fresh.opportunities || []);
          setTotalCount(fresh.totalCount || 0);
          setTotalPages(fresh.totalPages || 1);
        },
      });
      if (reqId !== requestIdRef.current) return;

      if (res.status === 401) {
        router.push("/login?redirect=" + encodeURIComponent(window.location.pathname + window.location.search));
        return;
      }
      const data = res.data;
      if (res.ok && data?.success) {
        setOpportunities(data.opportunities || []);
        setTotalCount(data.totalCount || 0);
        setTotalPages(data.totalPages || 1);
      } else {
        setError(data?.error || `Failed to load opportunities (HTTP ${res.status}).`);
      }
    } catch (err: any) {
      if (err?.name === "AbortError" || reqId !== requestIdRef.current) return;
      setError("Network error while loading opportunities. Please check your connection and try again.");
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [debouncedSearchQuery, selectedDomain, selectedPosition, selectedGradYear, selectedDegree, currentPage, router]);

  React.useEffect(() => {
    fetchOpportunities(currentPage);
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [currentPage, fetchOpportunities]);

  const handleFilterChange = (setter: React.Dispatch<React.SetStateAction<string>>, value: string) => {
    setter(value);
    setCurrentPage(1);
  };

  const resetAllFilters = () => {
    setSearchQuery("");
    setDebouncedSearchQuery("");
    setSelectedDomain("All");
    setSelectedPosition("All");
    setSelectedGradYear("All");
    setSelectedDegree("All");
    setCurrentPage(1);
  };

  const hasActiveFilters =
    searchQuery.trim() !== "" ||
    selectedDomain !== "All" ||
    selectedPosition !== "All" ||
    selectedGradYear !== "All" ||
    selectedDegree !== "All";

  const toggleBookmark = async (e: React.MouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();

    try {
      const res = await fetch(`/api/opportunities/${id}/bookmark`, { method: "POST" });
      const data = await res.json();
      if (res.ok && data.success) {
        invalidateClientCache("/api/student/saved");
        setBookmarkedIds((prev) => {
          const next = new Set(prev);
          if (data.bookmarked) next.add(id);
          else next.delete(id);
          return next;
        });
      }
    } catch {
      // Graceful fallback
    }
  };

  const getUrgencyBadge = (deadline?: string | null) => {
    if (!deadline) return null;
    const deadlineTime = new Date(deadline).getTime();
    const diffHours = (deadlineTime - Date.now()) / (1000 * 60 * 60);

    if (diffHours < 0) {
      return (
        <Badge variant="outline" className="border-danger text-danger bg-card text-[10px] flex items-center gap-1">
          <AlertCircle className="size-3" />
          Expired
        </Badge>
      );
    }
    if (diffHours <= 48) {
      return (
        <Badge className="bg-danger text-danger-foreground text-[10px] flex items-center gap-1 font-semibold animate-pulse">
          <Flame className="size-3" />
          Closes in {Math.round(diffHours)}h
        </Badge>
      );
    }
    if (diffHours <= 24 * 7) {
      return (
        <Badge variant="outline" className="border-2 border-warning text-foreground bg-warning/10 text-[10px] flex items-center gap-1">
          <AlertTriangle className="size-3 text-navy" />
          {Math.ceil(diffHours / 24)}d left
        </Badge>
      );
    }
    return null;
  };

  const getDomainLabel = (domainId?: string | null) => {
    if (!domainId) return "Engineering";
    const found = JOB_DOMAINS.find((d) => d.id === domainId);
    return found ? found.shortLabel : "Tech";
  };

  const getPositionLabel = (posType?: string | null) => {
    if (!posType) return "Opportunity";
    const found = POSITION_TYPES.find((p) => p.value === posType);
    if (found && found.value !== "All") return found.label.split(" (")[0];
    if (posType === "internship") return "Internship";
    if (posType === "full_time") return "Full-Time";
    if (posType === "research") return "Research";
    if (posType === "contract") return "Contract";
    return posType;
  };

  return (
    <div className="space-y-5 pb-8">
      {/* Page Hero Header */}
      <div className="space-y-1.5 max-w-3xl">
        <h1 className="font-heading text-2xl sm:text-3xl font-extrabold text-[#173D32] tracking-tight">
          Find Your Next Career Milestone
        </h1>
        <p className="text-xs sm:text-sm text-[#173D32]/70 leading-relaxed">
          Targeted discovery filtered across 4 core student dimensions: your job domain, desired position type, graduating year, and degree level.
        </p>
      </div>

      {/* Streamlined Filter Control Deck */}
      <div className="p-5 bg-white rounded-3xl border border-[#DCEAD2] shadow-xs space-y-4">
        {/* 1. Keyword & Technical Skill Search Bar */}
        <div className="relative">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-[#173D32]/50" />
          <input
            type="text"
            placeholder="Search by role title, company, skills (e.g. Next.js, Python), or keywords..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-10 pr-10 py-3 rounded-2xl bg-[#FAFAF5] border border-[#DCEAD2] text-sm focus:outline-none focus:bg-white focus:border-[#A3D977] focus:ring-2 focus:ring-[#A3D977]/35 text-[#173D32] placeholder:text-[#173D32]/45 transition-all"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-[#173D32]/55 hover:text-[#173D32] hover:bg-[#EAF3E2] transition-colors cursor-pointer"
            >
              <X className="size-4" />
            </button>
          )}
        </div>

        {/* 2. Job Domain Horizontal Selector */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#173D32]/80 uppercase tracking-wider flex items-center gap-1.5">
              <span>Job Domain</span>
              <span className="text-[10px] text-[#173D32]/55 font-normal lowercase">(what field you want to work in)</span>
            </span>
            {selectedDomain !== "All" && (
              <button
                type="button"
                onClick={() => setSelectedDomain("All")}
                className="text-[11px] text-primary hover:underline font-medium cursor-pointer"
              >
                Clear domain
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {JOB_DOMAINS.map((domain) => {
              const isSelected = selectedDomain === domain.id;
              const DomainIcon = domain.icon;
              return (
                <button
                  key={domain.id}
                  type="button"
                  onClick={() => handleFilterChange(setSelectedDomain, domain.id)}
                  className={cn(
                    "px-3.5 py-2 rounded-full text-xs font-semibold transition-all cursor-pointer border flex items-center gap-1.5",
                    isSelected
                      ? "bg-[#173D32] border-[#173D32] text-white shadow-xs"
                      : "bg-[#EAF3E2]/70 border-[#DCEAD2] text-[#173D32] hover:border-[#A3D977] hover:bg-[#EAF3E2]"
                  )}
                >
                  <DomainIcon
                    className={cn(
                      "size-3.5 shrink-0",
                      isSelected ? "text-[#A3D977]" : "text-[#4E8C2B]"
                    )}
                  />
                  <span>{domain.shortLabel}</span>
                  {isSelected && domain.id !== "All" && <CheckCircle2 className="size-3.5 ml-0.5 text-[#A3D977]" />}
                </button>
              );
            })}
          </div>
        </div>

        {/* 3. Core 3 Target Dropdowns: Position Type, Graduating Year, Degree Level */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-border">
          {[
            {
              key: "position",
              label: "Position Type",
              icon: Briefcase,
              value: selectedPosition,
              setter: setSelectedPosition,
              options: POSITION_TYPES,
            },
            {
              key: "gradYear",
              label: "Graduating Year",
              icon: Calendar,
              value: selectedGradYear,
              setter: setSelectedGradYear,
              options: GRADUATION_YEARS,
            },
            {
              key: "degree",
              label: "Degree Level",
              icon: GraduationCap,
              value: selectedDegree,
              setter: setSelectedDegree,
              options: DEGREE_LEVELS,
            },
          ].map(({ key, label, icon: Icon, value, setter, options }) => {
            const isFiltered = value !== "All";
            return (
              <div key={key} className="space-y-1.5">
                <label className="text-[11px] font-bold text-[#173D32]/75 uppercase tracking-wider flex items-center gap-1.5">
                  <Icon className="size-3.5 text-[#4E8C2B]" />
                  <span>{label}</span>
                </label>
                <Select
                  value={value}
                  onValueChange={(next) => handleFilterChange(setter, next)}
                >
                  <SelectTrigger
                    className={cn(
                      "w-full h-10 px-3.5 rounded-full border text-xs font-medium shadow-none transition-all cursor-pointer",
                      "focus-visible:border-[#A3D977] focus-visible:ring-2 focus-visible:ring-[#A3D977]/35",
                      "data-[state=open]:border-[#4E8C2B] data-[state=open]:ring-2 data-[state=open]:ring-[#A3D977]/35 data-[state=open]:bg-white",
                      isFiltered
                        ? "border-[#C8DDB8] bg-[#EAF3E2] text-[#173D32] font-semibold hover:bg-[#DCEAD2]/60"
                        : "border-[#DCEAD2] bg-[#FAFAF5] text-[#173D32] hover:bg-[#EAF3E2]/50 hover:border-[#A3D977]"
                    )}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent
                    position="popper"
                    side="bottom"
                    sideOffset={6}
                    align="start"
                    className="w-[var(--radix-select-trigger-width)] rounded-2xl border border-[#DCEAD2] bg-white p-1.5 shadow-xl shadow-[#173D32]/10"
                  >
                    {options.map((opt) => (
                      <SelectItem
                        key={opt.value}
                        value={opt.value}
                        className="rounded-xl py-2 pl-3 pr-8 text-xs font-medium text-[#173D32] cursor-pointer focus:bg-[#EAF3E2] focus:text-[#173D32] data-[state=checked]:bg-[#EAF3E2] data-[state=checked]:text-[#173D32] data-[state=checked]:font-semibold"
                      >
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            );
          })}
        </div>

        {/* 4. Active Filters Tray */}
        {hasActiveFilters && (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-border">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider mr-1">
                Active:
              </span>

              {searchQuery.trim() && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-100 text-navy text-xs font-medium border border-border">
                  Search: &ldquo;{searchQuery}&rdquo;
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    className="hover:text-danger ml-0.5 cursor-pointer"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              )}

              {selectedDomain !== "All" && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-teal-50 text-teal-800 text-xs font-semibold border border-teal-200">
                  Domain: {JOB_DOMAINS.find((d) => d.id === selectedDomain)?.shortLabel || selectedDomain}
                  <button
                    type="button"
                    onClick={() => setSelectedDomain("All")}
                    className="hover:text-danger ml-0.5 cursor-pointer"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              )}

              {selectedPosition !== "All" && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-50 text-blue-800 text-xs font-semibold border border-blue-200">
                  Position: {getPositionLabel(selectedPosition)}
                  <button
                    type="button"
                    onClick={() => setSelectedPosition("All")}
                    className="hover:text-danger ml-0.5 cursor-pointer"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              )}

              {selectedGradYear !== "All" && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-800 text-xs font-semibold border border-indigo-200">
                  Class of {selectedGradYear}
                  <button
                    type="button"
                    onClick={() => setSelectedGradYear("All")}
                    className="hover:text-danger ml-0.5 cursor-pointer"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              )}

              {selectedDegree !== "All" && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-purple-50 text-purple-800 text-xs font-semibold border border-purple-200">
                  Degree: {DEGREE_LEVELS.find((d) => d.value === selectedDegree)?.label.split(" (")[0] || selectedDegree}
                  <button
                    type="button"
                    onClick={() => setSelectedDegree("All")}
                    className="hover:text-danger ml-0.5 cursor-pointer"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={resetAllFilters}
              className="text-xs text-primary hover:underline font-semibold cursor-pointer shrink-0"
            >
              Reset all filters
            </button>
          </div>
        )}
      </div>

      {/* Results Header */}
      <div className="flex items-center justify-between text-xs text-[#173D32]/70 px-1">
        <span>
          Showing <strong className="text-[#173D32]">{opportunities.length}</strong> of{" "}
          <strong className="text-[#173D32]">{totalCount}</strong> opportunities
          {totalPages > 1 && (
            <span className="text-[#173D32]/50 ml-1.5">(Page {currentPage} of {totalPages})</span>
          )}
        </span>
        {hasActiveFilters && (
          <button
            type="button"
            onClick={resetAllFilters}
            className="text-primary hover:underline cursor-pointer font-medium"
          >
            Clear filters
          </button>
        )}
      </div>

      {/* Opportunities Card Grid */}
      {loading ? (
        <div className="space-y-6">
          <div className="flex items-center gap-2.5 text-sm text-muted-foreground px-1">
            <div className="size-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            <span>Loading verified opportunities...</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 animate-pulse">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="p-6 sm:p-7 rounded-3xl bg-card border border-border space-y-4">
                <div className="flex items-center justify-between">
                  <div className="h-4 w-32 bg-slate-200/80 rounded-lg" />
                  <div className="h-6 w-20 bg-slate-200/70 rounded-full" />
                </div>
                <div className="h-6 w-3/4 bg-slate-200/90 rounded-lg" />
                <div className="h-4 w-full bg-slate-100 rounded-lg" />
                <div className="h-4 w-2/3 bg-slate-100 rounded-lg" />
                <div className="flex gap-2 pt-2">
                  <div className="h-6 w-16 bg-slate-200/60 rounded-lg" />
                  <div className="h-6 w-20 bg-slate-200/60 rounded-lg" />
                  <div className="h-6 w-14 bg-slate-200/60 rounded-lg" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : error ? (
        <div className="p-16 text-center bg-card rounded-3xl border border-danger/30 space-y-4">
          <AlertCircle className="size-12 text-danger mx-auto" />
          <h3 className="font-heading font-bold text-foreground text-lg">Unable to load opportunities</h3>
          <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">{error}</p>
          <div>
            <button
              type="button"
              onClick={() => fetchOpportunities(currentPage)}
              className="px-5 py-2.5 rounded-xl bg-primary text-primary-foreground font-semibold text-xs hover:bg-primary/90 transition-all cursor-pointer shadow-xs inline-flex items-center gap-1.5"
            >
              Retry
            </button>
          </div>
        </div>
      ) : opportunities.length === 0 ? (
        <div className="p-16 text-center bg-card rounded-3xl border border-border space-y-4">
          <Briefcase className="size-12 text-muted-foreground mx-auto stroke-1" />
          <h3 className="font-heading font-bold text-foreground text-lg">No matching opportunities found</h3>
          <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
            No opportunities currently match this specific combination of domain, position type, graduating year, and degree. Try expanding your search or clearing filters.
          </p>
          <div>
            <button
              type="button"
              onClick={resetAllFilters}
              className="px-5 py-2.5 rounded-xl bg-primary text-primary-foreground font-semibold text-xs hover:bg-primary/90 transition-all cursor-pointer shadow-xs inline-flex items-center gap-1.5"
            >
              Reset all filters
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {opportunities.map((opp) => {
            const isBookmarked = bookmarkedIds.has(opp.id);
            const enriched = (opp as any).enrichment;
            const oppDomain = (opp as any).domain || enriched?.domain;
            const oppPosition = (opp as any).positionType || (opp as any).type || opp.category;
            const oppDegrees = (opp as any).degreeLevels || enriched?.degreeLevels || opp.eligibility?.degrees || [];
            const oppYears = (opp as any).graduationYears || enriched?.graduationYears || opp.eligibility?.graduationYears || [];

            return (
              <Link
                key={opp.id}
                href={`/opportunities/${opp.id}`}
                className="group block p-6 sm:p-7 rounded-3xl bg-card border border-border hover:border-teal-600/60 hover:shadow-md transition-all flex flex-col justify-between space-y-5"
              >
                <div className="space-y-4">
                  {/* Top line: Org, Position / Domain Badges & Bookmark */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="size-11 rounded-2xl bg-sky-100 flex items-center justify-center font-heading font-bold text-navy text-sm shrink-0 border border-border">
                        {opp.org ? opp.org.substring(0, 2).toUpperCase() : "OP"}
                      </div>
                      <div>
                        <h4 className="font-semibold text-xs text-foreground">{opp.org}</h4>
                        <div className="flex flex-wrap items-center gap-1.5 mt-1">
                          <span className="px-2 py-0.5 rounded-md bg-teal-50 border border-teal-200 text-[10px] text-teal-800 font-semibold">
                            {getDomainLabel(oppDomain)}
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-sky-50 border border-border text-[10px] text-navy font-medium">
                            {getPositionLabel(oppPosition)}
                          </span>
                          <span className="text-[11px] text-muted-foreground capitalize">• {opp.workMode}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {getUrgencyBadge(opp.deadline)}
                      <button
                        type="button"
                        onClick={(e) => toggleBookmark(e, opp.id)}
                        className={cn(
                          "p-2 rounded-xl border transition-colors cursor-pointer",
                          isBookmarked
                            ? "bg-primary border-primary text-primary-foreground"
                            : "border-border text-muted-foreground hover:text-foreground hover:bg-sky-50"
                        )}
                        title="Bookmark opportunity"
                      >
                        <Bookmark className={cn("size-4", isBookmarked && "fill-current")} />
                      </button>
                    </div>
                  </div>

                  {/* Title & Description */}
                  <div>
                    <h3 className="font-heading text-lg sm:text-xl font-bold text-foreground group-hover:text-link transition-colors">
                      {opp.title}
                    </h3>
                    <p className="text-xs text-muted-foreground mt-1 line-clamp-2 leading-relaxed">
                      {(opp as any).summary || opp.description}
                    </p>
                  </div>

                  {/* Skills tags - Required vs Preferred */}
                  <div className="space-y-1.5 pt-1">
                    {(opp as any).required_skills?.length > 0 ? (
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] uppercase font-bold text-muted-foreground">Required:</span>
                          {(opp as any).required_skills.slice(0, 4).map((skill: string) => (
                            <span
                              key={skill}
                              className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-[10px] text-emerald-800 font-semibold"
                            >
                              {skill}
                            </span>
                          ))}
                          {(opp as any).required_skills.length > 4 && (
                            <span className="text-[10px] text-muted-foreground">
                              +{(opp as any).required_skills.length - 4} more
                            </span>
                          )}
                        </div>

                        {(opp as any).preferred_skills?.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[10px] uppercase font-medium text-muted-foreground">Preferred:</span>
                            {(opp as any).preferred_skills.slice(0, 3).map((skill: string) => (
                              <span
                                key={skill}
                                className="px-2 py-0.5 rounded-md bg-purple-50 border border-purple-200 text-[10px] text-purple-700 font-medium"
                              >
                                {skill}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {(opp.skills || []).slice(0, 4).map((skill) => (
                          <span
                            key={skill}
                            className="px-2 py-0.5 rounded-md bg-sky-50 border border-border text-[10px] text-foreground/85 font-medium"
                          >
                            {skill}
                          </span>
                        ))}
                        {(opp.skills || []).length > 4 && (
                          <span className="px-2 py-0.5 rounded-md bg-sky-50 text-[10px] text-muted-foreground">
                            +{(opp.skills || []).length - 4} more
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Bottom line: Compensation + Location + Details */}
                <div className="border-t border-border pt-3 space-y-2 mt-auto">
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <div className="flex items-center gap-3">
                      {(opp as any).sourceName && (
                        <span>Source: <strong className="text-foreground">{(opp as any).sourceName}</strong></span>
                      )}
                    </div>

                    {(opp as any).applicationUrl && (
                      <span
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          window.open((opp as any).applicationUrl, "_blank", "noopener,noreferrer");
                        }}
                        className="inline-flex items-center gap-1 text-primary hover:underline font-semibold cursor-pointer"
                      >
                        Apply Directly
                        <ExternalLink className="size-3" />
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground pt-1">
                    <div className="flex items-center gap-2 min-w-0">
                      {opp.stipendSalary && !/competitive/i.test(opp.stipendSalary) && (
                        <>
                          <span className="font-bold text-foreground whitespace-nowrap shrink-0">
                            {opp.stipendSalary}
                          </span>
                          <span className="shrink-0">•</span>
                        </>
                      )}
                      <span className="flex items-center gap-1 text-muted-foreground min-w-0" title={opp.location}>
                        <MapPin className="size-3 shrink-0" />
                        <span className="truncate">
                          {(opp.location || "").split(",")[0].trim() || opp.location}
                        </span>
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          router.push(`/student/skill-gap?opportunityId=${encodeURIComponent(opp.id)}`);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            e.stopPropagation();
                            router.push(`/student/skill-gap?opportunityId=${encodeURIComponent(opp.id)}`);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#EAF3E2] border border-[#C8DDB8] text-[#173D32] hover:bg-[#DCEAD2] text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                      >
                        <Target className="size-3 shrink-0 text-[#4E8C2B]" />
                        Skill Gap
                      </span>

                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          router.push(`/student/interview-prep?opportunityId=${encodeURIComponent(opp.id)}`);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            e.stopPropagation();
                            router.push(`/student/interview-prep?opportunityId=${encodeURIComponent(opp.id)}`);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FAFAF5] border border-[#DCEAD2] text-[#173D32] hover:bg-[#EAF3E2] hover:border-[#C8DDB8] text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                      >
                        <MessageSquare className="size-3 shrink-0 text-[#4E8C2B]" />
                        Interview Prep
                      </span>

                      <span className="text-link font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 group-hover:translate-x-0.5 transition-transform">
                        View Details
                        <ArrowRight className="size-3.5 shrink-0" />
                      </span>
                    </div>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}

      {/* Pagination Controls */}
      {totalPages > 1 && (
        <div className="pt-4 border-t border-[#DCEAD2] flex flex-col sm:flex-row items-center justify-between gap-3">
          <span className="text-xs text-[#173D32]/65 font-medium">
            Page {currentPage} of {totalPages} ({totalCount} total)
          </span>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={currentPage <= 1 || loading}
              onClick={() => {
                setCurrentPage((p) => Math.max(1, p - 1));
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full border border-[#DCEAD2] bg-white hover:bg-[#EAF3E2] text-xs font-semibold text-[#173D32] disabled:opacity-40 cursor-pointer disabled:cursor-default transition-colors"
            >
              <ChevronLeft className="size-3.5" />
              Previous
            </button>

            {Array.from({ length: totalPages }, (_, i) => i + 1)
              .filter((p) => p === 1 || p === totalPages || Math.abs(p - currentPage) <= 1)
              .map((page, idx, arr) => {
                const prev = arr[idx - 1];
                const showEllipsis = prev && page - prev > 1;
                return (
                  <React.Fragment key={page}>
                    {showEllipsis && (
                      <span className="px-1.5 text-xs text-[#173D32]/50">...</span>
                    )}
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => {
                        setCurrentPage(page);
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }}
                      className={cn(
                        "size-8 rounded-full text-xs font-bold transition-colors cursor-pointer disabled:cursor-default",
                        page === currentPage
                          ? "bg-[#173D32] text-white"
                          : "bg-white border border-[#DCEAD2] text-[#173D32] hover:bg-[#EAF3E2]"
                      )}
                    >
                      {page}
                    </button>
                  </React.Fragment>
                );
              })}

            <button
              type="button"
              disabled={currentPage >= totalPages || loading}
              onClick={() => {
                setCurrentPage((p) => Math.min(totalPages, p + 1));
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full border border-[#DCEAD2] bg-white hover:bg-[#EAF3E2] text-xs font-semibold text-[#173D32] disabled:opacity-40 cursor-pointer disabled:cursor-default transition-colors"
            >
              Next
              <ChevronRight className="size-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function OpportunitiesPage() {
  return (
    <div data-theme="light" className="min-h-screen bg-background text-foreground">
      <React.Suspense
        fallback={
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8 animate-pulse">
            <div className="space-y-3 max-w-3xl">
              <div className="h-5 w-40 bg-slate-200/80 rounded-full" />
              <div className="h-9 w-80 bg-slate-200/90 rounded-xl" />
              <div className="h-4 w-96 bg-slate-200/60 rounded-lg" />
            </div>
            <div className="h-44 w-full bg-slate-100 border border-border rounded-3xl" />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="h-52 bg-slate-100 border border-border rounded-3xl" />
              ))}
            </div>
          </div>
        }
      >
        <OpportunitiesExplorerContent />
      </React.Suspense>
    </div>
  );
}
