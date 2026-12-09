"use client";

import * as React from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  Bookmark,
  Briefcase,
  Building2,
  MapPin,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { PillButton } from "@/components/ui/pill-button";
import { cn } from "@/lib/utils";

export interface SelectableRoleJob {
  id: string;
  title: string;
  org: string;
  location?: string;
  workMode?: string;
  category?: string;
  matchScore?: number;
  sourceTab: "recommended" | "saved" | "explore";
}

const LAST_ROLE_STORAGE_KEY = "cl_last_target_role_id";

export function getLastTargetRoleId(): string {
  if (typeof window === "undefined") return "";
  try {
    return sessionStorage.getItem(LAST_ROLE_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

export function setLastTargetRoleId(jobId: string): void {
  if (typeof window === "undefined" || !jobId) return;
  try {
    sessionStorage.setItem(LAST_ROLE_STORAGE_KEY, jobId);
  } catch {
    // ignore storage errors
  }
}

interface TargetRoleSwitcherProps {
  selectedJobId: string;
  recommendedJobs: SelectableRoleJob[];
  savedJobs: SelectableRoleJob[];
  exploreJobs: SelectableRoleJob[];
  jobsLoading: boolean;
  pickerOpen: boolean;
  onPickerOpenChange: (open: boolean) => void;
  onSelectRole: (jobId: string) => void;
  onPrefetchRole?: (jobId: string) => void;
  modalTitle?: string;
  modalSubtitle?: string;
}

export function TargetRoleSwitcher({
  selectedJobId,
  recommendedJobs,
  savedJobs,
  exploreJobs,
  jobsLoading,
  pickerOpen,
  onPickerOpenChange,
  onSelectRole,
  onPrefetchRole,
  modalTitle = "Select Target Role",
  modalSubtitle = "Pick any opportunity from Recommended, Saved, or Explore.",
}: TargetRoleSwitcherProps) {
  const [stripTab, setStripTab] = React.useState<"recommended" | "saved">("recommended");
  const [modalTab, setModalTab] = React.useState<"recommended" | "saved" | "explore">("recommended");
  const [searchQuery, setSearchQuery] = React.useState("");

  // Switch quick strip automatically to Saved if recommended is empty but saved has items
  const effectiveStripTab =
    stripTab === "recommended" && recommendedJobs.length === 0 && savedJobs.length > 0
      ? "saved"
      : stripTab === "saved" && savedJobs.length === 0 && recommendedJobs.length > 0
      ? "recommended"
      : stripTab;

  const stripJobs = React.useMemo(() => {
    const source =
      effectiveStripTab === "saved"
        ? savedJobs
        : recommendedJobs.length > 0
        ? recommendedJobs
        : exploreJobs;
    return source.slice(0, 8);
  }, [effectiveStripTab, savedJobs, recommendedJobs, exploreJobs]);

  const tabJobs =
    modalTab === "recommended"
      ? recommendedJobs
      : modalTab === "saved"
      ? savedJobs
      : exploreJobs;

  const filteredModalJobs = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return tabJobs;
    return tabJobs.filter(
      (j) =>
        j.title.toLowerCase().includes(q) ||
        j.org.toLowerCase().includes(q) ||
        (j.location || "").toLowerCase().includes(q)
    );
  }, [tabJobs, searchQuery]);

  return (
    <>
      {/* Always-visible Instant Role Quick-Switcher Bar */}
      <div className="bg-white border border-[#DCEAD2] rounded-2xl p-2.5 sm:p-3 shadow-xs space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#173D32]/65 px-1">
              Quick Switch Role:
            </span>
            <button
              type="button"
              onClick={() => setStripTab("recommended")}
              className={cn(
                "px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer inline-flex items-center gap-1",
                effectiveStripTab === "recommended"
                  ? "bg-[#EAF3E2] text-[#173D32] border border-[#C8DDB8]"
                  : "text-[#173D32]/65 hover:text-[#173D32]"
              )}
            >
              <Sparkles className="size-3 text-[#4E8C2B]" />
              <span>Recommended ({recommendedJobs.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setStripTab("saved")}
              className={cn(
                "px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer inline-flex items-center gap-1",
                effectiveStripTab === "saved"
                  ? "bg-[#EAF3E2] text-[#173D32] border border-[#C8DDB8]"
                  : "text-[#173D32]/65 hover:text-[#173D32]"
              )}
            >
              <Bookmark className="size-3 text-[#4E8C2B]" />
              <span>Saved ({savedJobs.length})</span>
            </button>
          </div>

          <PillButton
            variant="secondary"
            size="sm"
            onClick={() => onPickerOpenChange(true)}
            icon={<ArrowLeftRight className="size-3.5" />}
          >
            Browse All Roles
          </PillButton>
        </div>

        <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-thin">
          {jobsLoading && stripJobs.length === 0 ? (
            <div className="flex items-center gap-2 animate-pulse">
              {[1, 2, 3, 4].map((n) => (
                <div
                  key={n}
                  className="h-9 w-44 rounded-xl bg-[#FAFAF5] border border-[#DCEAD2] shrink-0"
                />
              ))}
            </div>
          ) : stripJobs.length === 0 ? (
            <span className="text-xs text-[#173D32]/60 px-1 py-1">
              No roles loaded yet — click Browse All Roles to pick any opportunity.
            </span>
          ) : (
            stripJobs.map((job) => {
              const active = selectedJobId === job.id;
              return (
                <button
                  key={job.id}
                  type="button"
                  onClick={() => onSelectRole(job.id)}
                  onMouseEnter={() => onPrefetchRole?.(job.id)}
                  onFocus={() => onPrefetchRole?.(job.id)}
                  className={cn(
                    "shrink-0 px-3 py-1.5 rounded-xl border text-left transition-all cursor-pointer flex items-center gap-2 max-w-[260px]",
                    active
                      ? "bg-[#173D32] text-white border-[#173D32] shadow-xs"
                      : "bg-[#FAFAF5] text-[#173D32] border-[#DCEAD2] hover:bg-[#EAF3E2] hover:border-[#A3D977]"
                  )}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold truncate">{job.title}</div>
                    <div
                      className={cn(
                        "text-[10px] truncate",
                        active ? "text-white/75" : "text-[#173D32]/65"
                      )}
                    >
                      {job.org}
                    </div>
                  </div>
                  {typeof job.matchScore === "number" && (
                    <span
                      className={cn(
                        "shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-bold",
                        active
                          ? "bg-[#A3D977] text-[#173D32]"
                          : "bg-[#EAF3E2] text-[#173D32] border border-[#C8DDB8]"
                      )}
                    >
                      {job.matchScore}%
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Full Searchable Modal */}
      {pickerOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => onPickerOpenChange(false)}
        >
          <div
            className="w-full max-w-2xl bg-white border border-[#DCEAD2] rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-5 border-b border-[#DCEAD2] flex items-center justify-between gap-4">
              <div>
                <h2 className="font-heading text-lg font-bold text-[#173D32]">
                  {modalTitle}
                </h2>
                <p className="text-xs text-[#173D32]/70">{modalSubtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => onPickerOpenChange(false)}
                aria-label="Close modal"
                className="size-8 rounded-full flex items-center justify-center text-[#173D32]/65 hover:text-[#173D32] hover:bg-[#EAF3E2] cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="p-4 border-b border-[#DCEAD2] space-y-3 bg-[#FAFAF5]">
              <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#EAF3E2]/70 border border-[#DCEAD2] text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setModalTab("recommended")}
                  className={cn(
                    "py-2 px-3 rounded-lg flex items-center justify-center gap-1.5 transition-all cursor-pointer",
                    modalTab === "recommended"
                      ? "bg-[#173D32] text-white shadow-xs"
                      : "text-[#173D32]/75 hover:text-[#173D32]"
                  )}
                >
                  <Sparkles className="size-3.5" />
                  <span>Recommended ({recommendedJobs.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setModalTab("saved")}
                  className={cn(
                    "py-2 px-3 rounded-lg flex items-center justify-center gap-1.5 transition-all cursor-pointer",
                    modalTab === "saved"
                      ? "bg-[#173D32] text-white shadow-xs"
                      : "text-[#173D32]/75 hover:text-[#173D32]"
                  )}
                >
                  <Bookmark className="size-3.5" />
                  <span>Saved ({savedJobs.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setModalTab("explore")}
                  className={cn(
                    "py-2 px-3 rounded-lg flex items-center justify-center gap-1.5 transition-all cursor-pointer",
                    modalTab === "explore"
                      ? "bg-[#173D32] text-white shadow-xs"
                      : "text-[#173D32]/75 hover:text-[#173D32]"
                  )}
                >
                  <Briefcase className="size-3.5" />
                  <span>Explore ({exploreJobs.length})</span>
                </button>
              </div>

              <div className="relative">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-[#173D32]/50" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by job title, company, or location..."
                  className="w-full pl-10 pr-3 py-2.5 rounded-xl border border-[#DCEAD2] bg-white text-xs text-[#173D32] placeholder:text-[#173D32]/45 focus:outline-none focus:ring-2 focus:ring-[#A3D977]"
                />
              </div>
            </div>

            <div className="p-4 space-y-2 overflow-y-auto flex-1">
              {jobsLoading && tabJobs.length === 0 ? (
                <div className="space-y-2.5 animate-pulse">
                  {[1, 2, 3, 4].map((n) => (
                    <div key={n} className="h-16 rounded-2xl bg-[#FAFAF5] border border-[#DCEAD2]" />
                  ))}
                </div>
              ) : filteredModalJobs.length === 0 ? (
                <div className="p-8 text-center rounded-2xl bg-[#FAFAF5] border border-[#DCEAD2] text-xs text-[#173D32]/70 space-y-1.5">
                  <p className="font-semibold text-[#173D32]">No matching roles found</p>
                  <p>Try another tab or clear your search filter.</p>
                </div>
              ) : (
                filteredModalJobs.map((job) => {
                  const isSelected = selectedJobId === job.id;
                  return (
                    <button
                      key={job.id}
                      type="button"
                      onClick={() => {
                        onPickerOpenChange(false);
                        onSelectRole(job.id);
                      }}
                      onMouseEnter={() => onPrefetchRole?.(job.id)}
                      className={cn(
                        "w-full text-left p-4 rounded-2xl border transition-all cursor-pointer flex items-center justify-between gap-3",
                        isSelected
                          ? "border-[#4E8C2B] bg-[#EAF3E2]/70 ring-1 ring-[#A3D977]"
                          : "border-[#DCEAD2] bg-white hover:border-[#A3D977] hover:bg-[#FAFAF5]"
                      )}
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="text-xs sm:text-sm font-bold text-[#173D32] truncate">
                          {job.title}
                        </div>
                        <div className="flex items-center gap-3 text-[11px] text-[#173D32]/65">
                          <span className="inline-flex items-center gap-1 truncate">
                            <Building2 className="size-3 shrink-0" />
                            {job.org}
                          </span>
                          {job.location && (
                            <span className="inline-flex items-center gap-1 truncate">
                              <MapPin className="size-3 shrink-0" />
                              {job.location}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {typeof job.matchScore === "number" && (
                          <Badge
                            variant="outline"
                            className="text-[10px] bg-[#EAF3E2] text-[#173D32] border-[#C8DDB8]"
                          >
                            {job.matchScore}%
                          </Badge>
                        )}
                        <ArrowRight className="size-4 text-[#4E8C2B]" />
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
