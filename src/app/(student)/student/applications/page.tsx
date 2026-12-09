"use client";

import * as React from "react";
import Link from "next/link";
import {
  Send,
  Clock,
  CheckCircle2,
  AlertCircle,
  Calendar,
  Building2,
  ExternalLink,
  MapPin,
  LayoutGrid,
  List,
  Download,
  AlertTriangle,
  ChevronRight,
  RotateCcw,
  Plus,
  Search,
  MessageSquare,
  Target,
  Sparkles,
  Trophy,
  X,
  Save,
} from "lucide-react";
import { PillButton } from "@/components/ui/pill-button";
import { cachedFetchJson, getCachedJsonSnapshot, invalidateClientCache } from "@/lib/client/fastCache";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

export type ApplicationLifecycleStatus =
  | "SUBMITTED"
  | "UNDER_REVIEW"
  | "INTERVIEWING"
  | "OFFERED"
  | "REJECTED"
  | "WITHDRAWN";

export interface ApplicationHistoryEvent {
  status: ApplicationLifecycleStatus | string;
  timestamp: string;
  note?: string;
}

export interface ApplicationOpportunitySnapshot {
  id: string;
  title: string;
  employer?: string;
  org?: string;
  location?: string;
  workplaceType?: string | null;
  status?: string;
  applicationUrl?: string;
  sourceUrl?: string;
  deadline?: string | null;
  category?: string;
}

export interface HydratedApplication {
  id: string;
  studentId: string;
  opportunityId: string;
  status: ApplicationLifecycleStatus | string;
  appliedAt: string;
  updatedAt?: string;
  coverNote?: string | null;
  followUpDate?: string | null;
  isExternal?: boolean;
  resumeId?: string | null;
  history?: ApplicationHistoryEvent[];
  opportunity?: ApplicationOpportunitySnapshot | null;
  isExpiredOrClosed?: boolean;
}

function normalizeStatus(raw: string): ApplicationLifecycleStatus {
  if (!raw) return "SUBMITTED";
  const s = raw.toUpperCase().replace(/[\s-]+/g, "_");
  if (s === "APPLIED" || s === "SUBMIT" || s === "SAVED") return "SUBMITTED";
  if (s === "IN_REVIEW" || s === "UNDER_REVIEW") return "UNDER_REVIEW";
  if (s === "INTERVIEW" || s === "SHORTLISTED") return "INTERVIEWING";
  if (s === "SELECTED") return "OFFERED";
  if (s === "WITHDRAWN") return "WITHDRAWN";
  if (s === "REJECTED") return "REJECTED";
  return (s as ApplicationLifecycleStatus) || "SUBMITTED";
}

function getStatusBadgeConfig(status: ApplicationLifecycleStatus) {
  switch (status) {
    case "SUBMITTED":
      return {
        label: "Submitted",
        className: "bg-[#FAFAF5] border-[#DCEAD2] text-[#173D32]",
      };
    case "UNDER_REVIEW":
      return {
        label: "In Review",
        className: "bg-[#EAF3E2]/70 border-[#C8DDB8] text-[#173D32]",
      };
    case "INTERVIEWING":
      return {
        label: "Interviewing",
        className: "bg-[#EAF3E2] border-[#A3D977] text-[#173D32]",
      };
    case "OFFERED":
      return {
        label: "Offered",
        className: "bg-[#173D32] border-[#173D32] text-[#A3D977]",
      };
    case "WITHDRAWN":
      return {
        label: "Withdrawn",
        className: "bg-[#FAFAF5] border-[#DCEAD2] text-[#173D32]/60",
      };
    case "REJECTED":
      return {
        label: "Closed",
        className: "bg-[#FAFAF5] border-[#DCEAD2] text-[#173D32]/60",
      };
    default:
      return {
        label: status,
        className: "bg-[#FAFAF5] border-[#DCEAD2] text-[#173D32]",
      };
  }
}

const BOARD_COLUMNS: { id: string; label: string }[] = [
  { id: "SUBMITTED", label: "Submitted" },
  { id: "UNDER_REVIEW", label: "In Review" },
  { id: "INTERVIEWING", label: "Interviewing" },
  { id: "OFFERED", label: "Offered" },
  { id: "ARCHIVED", label: "Closed / Withdrawn" },
];

const STAGE_OPTIONS: { value: ApplicationLifecycleStatus; label: string }[] = [
  { value: "SUBMITTED", label: "Submitted" },
  { value: "UNDER_REVIEW", label: "In Review" },
  { value: "INTERVIEWING", label: "Interviewing" },
  { value: "OFFERED", label: "Offered" },
  { value: "REJECTED", label: "Closed / Rejected" },
];

export default function StudentApplicationsPage() {
  const initialApps = getCachedJsonSnapshot<any>("/api/student/applications");
  const [applications, setApplications] = React.useState<HydratedApplication[]>(
    initialApps?.applications || []
  );
  const [loading, setLoading] = React.useState(!initialApps);
  const [viewMode, setViewMode] = React.useState<"board" | "table">("board");
  const [searchQuery, setSearchQuery] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<string>("ALL");

  const [selectedApp, setSelectedApp] = React.useState<HydratedApplication | null>(null);
  const [detailNote, setDetailNote] = React.useState("");
  const [detailFollowUp, setDetailFollowUp] = React.useState("");
  const [savingDetails, setSavingDetails] = React.useState(false);
  const [updatingStatus, setUpdatingStatus] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{ text: string; type: "success" | "error" } | null>(null);

  // Log external application modal state
  const [showLogModal, setShowLogModal] = React.useState(false);
  const [extTitle, setExtTitle] = React.useState("");
  const [extCompany, setExtCompany] = React.useState("");
  const [extLocation, setExtLocation] = React.useState("");
  const [extUrl, setExtUrl] = React.useState("");
  const [extStatus, setExtStatus] = React.useState<ApplicationLifecycleStatus>("SUBMITTED");
  const [extFollowUp, setExtFollowUp] = React.useState("");
  const [extNote, setExtNote] = React.useState("");
  const [loggingExternal, setLoggingExternal] = React.useState(false);

  // Withdraw modal state
  const [withdrawModalApp, setWithdrawModalApp] = React.useState<HydratedApplication | null>(null);
  const [withdrawReason, setWithdrawReason] = React.useState("");
  const [withdrawLoading, setWithdrawLoading] = React.useState(false);
  const [withdrawError, setWithdrawError] = React.useState<string | null>(null);

  const fetchApplications = React.useCallback(async () => {
    const snap = getCachedJsonSnapshot<any>("/api/student/applications");
    if (!snap) setLoading(true);
    try {
      const res = await cachedFetchJson<any>("/api/student/applications", {
        staleTimeMs: 25_000,
        onRevalidate: (fresh) => {
          if (fresh?.success) setApplications(fresh.applications || []);
        },
      });
      const data = res.data;
      if (data?.success) {
        setApplications(data.applications || []);
      }
    } catch {
      setFeedback({ text: "Failed to load applications.", type: "error" });
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    fetchApplications();
  }, [fetchApplications]);

  React.useEffect(() => {
    if (selectedApp) {
      setDetailNote(selectedApp.coverNote || "");
      setDetailFollowUp(selectedApp.followUpDate || "");
    }
  }, [selectedApp]);

  const updateStatus = async (appId: string, newStatus: string) => {
    setUpdatingStatus(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/student/applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: appId, status: newStatus }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        invalidateClientCache("/api/student/applications");
        const updated = data.application;
        setApplications((prev) =>
          prev.map((a) => (a.id === appId ? { ...a, ...updated } : a))
        );
        if (selectedApp && selectedApp.id === appId) {
          setSelectedApp((prev) => (prev ? { ...prev, ...updated } : null));
        }
        setFeedback({ text: "Application stage updated.", type: "success" });
      } else {
        setFeedback({ text: data.error || "Could not update application stage.", type: "error" });
      }
    } catch {
      setFeedback({ text: "Network error while updating stage.", type: "error" });
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleSaveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedApp) return;
    setSavingDetails(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/student/applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: selectedApp.id,
          coverNote: detailNote.trim() || null,
          followUpDate: detailFollowUp.trim() || null,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        invalidateClientCache("/api/student/applications");
        const updated = data.application;
        setApplications((prev) =>
          prev.map((a) => (a.id === selectedApp.id ? { ...a, ...updated } : a))
        );
        setSelectedApp((prev) => (prev ? { ...prev, ...updated } : null));
        setFeedback({ text: "Notes & follow-up saved.", type: "success" });
      } else {
        setFeedback({ text: data.error || "Could not save details.", type: "error" });
      }
    } catch {
      setFeedback({ text: "Network error while saving notes.", type: "error" });
    } finally {
      setSavingDetails(false);
    }
  };

  const handleLogExternal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!extTitle.trim() || !extCompany.trim()) return;
    setLoggingExternal(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/student/applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          external: true,
          title: extTitle.trim(),
          employer: extCompany.trim(),
          location: extLocation.trim() || undefined,
          applicationUrl: extUrl.trim() || undefined,
          status: extStatus,
          followUpDate: extFollowUp.trim() || null,
          coverNote: extNote.trim() || null,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success && data.application) {
        invalidateClientCache("/api/student/applications");
        setApplications((prev) => [data.application, ...prev]);
        setShowLogModal(false);
        setExtTitle("");
        setExtCompany("");
        setExtLocation("");
        setExtUrl("");
        setExtStatus("SUBMITTED");
        setExtFollowUp("");
        setExtNote("");
        setFeedback({ text: "Application logged to your tracker.", type: "success" });
      } else {
        setFeedback({ text: data.error || "Failed to log application.", type: "error" });
      }
    } catch {
      setFeedback({ text: "Network error while logging application.", type: "error" });
    } finally {
      setLoggingExternal(false);
    }
  };

  const handleWithdraw = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!withdrawModalApp) return;

    setWithdrawLoading(true);
    setWithdrawError(null);

    try {
      const res = await fetch(`/api/student/applications/${withdrawModalApp.id}/withdraw`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: withdrawReason.trim() || undefined }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to withdraw application.");
      }

      const updated = data.application;
      invalidateClientCache("/api/student/applications");
      setApplications((prev) =>
        prev.map((a) => (a.id === withdrawModalApp.id ? { ...a, ...updated } : a))
      );

      if (selectedApp && selectedApp.id === withdrawModalApp.id) {
        setSelectedApp((prev) => (prev ? { ...prev, ...updated } : null));
      }

      setWithdrawModalApp(null);
      setWithdrawReason("");
      setFeedback({ text: "Application withdrawn.", type: "success" });
    } catch (err: any) {
      setWithdrawError(err.message || "An unexpected error occurred.");
    } finally {
      setWithdrawLoading(false);
    }
  };

  const exportCsv = () => {
    const headers = [
      "Title",
      "Company",
      "Status",
      "Applied Date",
      "Follow-Up Date",
      "Notes",
      "URL",
    ];
    const rows = applications.map((a) => [
      `"${(a.opportunity?.title || "N/A").replace(/"/g, '""')}"`,
      `"${(a.opportunity?.employer || a.opportunity?.org || "N/A").replace(/"/g, '""')}"`,
      `"${normalizeStatus(a.status as string)}"`,
      `"${new Date(a.appliedAt).toLocaleDateString()}"`,
      `"${a.followUpDate || ""}"`,
      `"${(a.coverNote || "").replace(/"/g, '""')}"`,
      `"${a.opportunity?.applicationUrl || a.opportunity?.sourceUrl || ""}"`,
    ]);

    const csvContent =
      "data:text/csv;charset=utf-8," +
      [headers.join(","), ...rows.map((e) => e.join(","))].join("\n");
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute(
      "download",
      `careerlaunch_applications_${new Date().toISOString().slice(0, 10)}.csv`
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const filteredApps = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return applications.filter((app) => {
      const norm = normalizeStatus(app.status as string);
      if (statusFilter !== "ALL") {
        if (statusFilter === "ARCHIVED") {
          if (norm !== "REJECTED" && norm !== "WITHDRAWN") return false;
        } else if (norm !== statusFilter) {
          return false;
        }
      }
      if (!q) return true;
      const title = (app.opportunity?.title || "").toLowerCase();
      const company = (app.opportunity?.employer || app.opportunity?.org || "").toLowerCase();
      const note = (app.coverNote || "").toLowerCase();
      return title.includes(q) || company.includes(q) || note.includes(q);
    });
  }, [applications, searchQuery, statusFilter]);

  const stats = React.useMemo(() => {
    let active = 0;
    let interviewing = 0;
    let offers = 0;
    for (const app of applications) {
      const norm = normalizeStatus(app.status as string);
      if (norm !== "REJECTED" && norm !== "WITHDRAWN") active++;
      if (norm === "INTERVIEWING") interviewing++;
      if (norm === "OFFERED") offers++;
    }
    return { total: applications.length, active, interviewing, offers };
  }, [applications]);

  if (loading) {
    return (
      <div className="space-y-6 pb-10">
        <div className="flex items-center gap-2.5 text-sm text-[#173D32]/70">
          <div className="size-4 border-2 border-[#4E8C2B] border-t-transparent rounded-full animate-spin" />
          <span>Loading your applications...</span>
        </div>
        <div className="animate-pulse space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-24 bg-white border border-[#DCEAD2] rounded-2xl" />
            ))}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-64 bg-white border border-[#DCEAD2] rounded-3xl" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-10">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#DCEAD2]">
        <div className="space-y-1">
          <h1 className="font-heading text-2xl sm:text-3xl font-extrabold text-[#173D32] tracking-tight">
            Application Tracker
          </h1>
          <p className="text-xs sm:text-sm text-[#173D32]/70">
            Log CareerLaunch and external job applications, manage interview stages, and keep follow-up notes in one place.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <PillButton
            type="button"
            variant="primary"
            size="sm"
            onClick={() => setShowLogModal(true)}
            icon={<Plus className="size-3.5" />}
            className="text-xs"
          >
            Log Application
          </PillButton>

          <PillButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={exportCsv}
            disabled={applications.length === 0}
            icon={<Download className="size-3.5" />}
            className="text-xs"
          >
            Export CSV
          </PillButton>
        </div>
      </div>

      {feedback && (
        <div
          className={cn(
            "p-3.5 rounded-xl border text-xs flex items-center justify-between gap-2",
            feedback.type === "success"
              ? "border-[#A3D977] bg-[#EAF3E2] text-[#173D32]"
              : "border-[#C8DDB8] bg-[#FAFAF5] text-[#173D32]"
          )}
        >
          <div className="flex items-center gap-2">
            {feedback.type === "success" ? (
              <CheckCircle2 className="size-4 text-[#4E8C2B] shrink-0" />
            ) : (
              <AlertCircle className="size-4 text-[#173D32] shrink-0" />
            )}
            <span className="font-medium">{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-[#173D32]/60 hover:text-[#173D32] cursor-pointer"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {/* Pipeline Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: "Total Tracked", value: stats.total, icon: Send },
          { label: "Active Pipeline", value: stats.active, icon: Clock },
          { label: "Interviewing", value: stats.interviewing, icon: Sparkles },
          { label: "Offers Received", value: stats.offers, icon: Trophy },
        ].map((tile) => {
          const Icon = tile.icon;
          return (
            <div
              key={tile.label}
              className="p-4 sm:p-5 rounded-2xl bg-white border border-[#DCEAD2] shadow-xs flex items-center justify-between gap-3"
            >
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-[#173D32]/60">
                  {tile.label}
                </div>
                <div className="font-heading text-2xl font-bold text-[#173D32] mt-1">
                  {tile.value}
                </div>
              </div>
              <div className="size-9 rounded-xl bg-[#EAF3E2] border border-[#C8DDB8] text-[#4E8C2B] flex items-center justify-center shrink-0">
                <Icon className="size-4" />
              </div>
            </div>
          );
        })}
      </div>

      {/* Filter & View Controls */}
      <div className="p-3.5 rounded-2xl bg-white border border-[#DCEAD2] shadow-xs flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="flex flex-1 flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-[#173D32]/45" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search company, role, or notes..."
              className="pl-9 h-9 bg-[#FAFAF5] border-[#DCEAD2] text-xs"
            />
          </div>

          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-full sm:w-44 h-9 rounded-full border-[#DCEAD2] bg-[#FAFAF5] text-xs font-semibold text-[#173D32]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" sideOffset={6} className="rounded-2xl border-[#DCEAD2] bg-white shadow-lg">
              <SelectItem value="ALL">All Stages</SelectItem>
              <SelectItem value="SUBMITTED">Submitted</SelectItem>
              <SelectItem value="UNDER_REVIEW">In Review</SelectItem>
              <SelectItem value="INTERVIEWING">Interviewing</SelectItem>
              <SelectItem value="OFFERED">Offered</SelectItem>
              <SelectItem value="ARCHIVED">Closed / Withdrawn</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* View Toggle */}
        <div className="flex items-center gap-1 self-end sm:self-auto bg-[#FAFAF5] border border-[#DCEAD2] rounded-full p-1">
          <button
            type="button"
            onClick={() => setViewMode("board")}
            className={cn(
              "inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold transition-colors cursor-pointer",
              viewMode === "board"
                ? "bg-[#173D32] text-white"
                : "text-[#173D32]/70 hover:text-[#173D32]"
            )}
          >
            <LayoutGrid className="size-3.5" />
            <span>Board</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode("table")}
            className={cn(
              "inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold transition-colors cursor-pointer",
              viewMode === "table"
                ? "bg-[#173D32] text-white"
                : "text-[#173D32]/70 hover:text-[#173D32]"
            )}
          >
            <List className="size-3.5" />
            <span>List</span>
          </button>
        </div>
      </div>

      {/* Empty State when 0 applications exist */}
      {applications.length === 0 ? (
        <div className="p-10 rounded-3xl bg-white border border-[#DCEAD2] text-center space-y-3 shadow-xs">
          <div className="size-12 rounded-2xl bg-[#EAF3E2] border border-[#C8DDB8] text-[#4E8C2B] flex items-center justify-center mx-auto">
            <Send className="size-5" />
          </div>
          <h3 className="font-heading text-base font-bold text-[#173D32]">
            No applications tracked yet
          </h3>
          <p className="text-xs text-[#173D32]/65 max-w-md mx-auto">
            Apply to roles on CareerLaunch or click <strong>Log Application</strong> to track jobs you applied to on LinkedIn, company career pages, or referrals.
          </p>
          <div className="pt-2 flex flex-wrap justify-center gap-2.5">
            <PillButton
              type="button"
              variant="primary"
              size="sm"
              onClick={() => setShowLogModal(true)}
              icon={<Plus className="size-3.5" />}
            >
              Log Application
            </PillButton>
            <Link href="/opportunities">
              <PillButton variant="secondary" size="sm">
                Explore Opportunities
              </PillButton>
            </Link>
          </div>
        </div>
      ) : viewMode === "board" ? (
        /* Board View */
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4 items-start">
          {BOARD_COLUMNS.map((col) => {
            const colApps = filteredApps.filter((a) => {
              const norm = normalizeStatus(a.status as string);
              if (col.id === "ARCHIVED") {
                return norm === "REJECTED" || norm === "WITHDRAWN";
              }
              return norm === col.id;
            });

            return (
              <div
                key={col.id}
                className="p-3.5 rounded-3xl bg-white border border-[#DCEAD2] shadow-xs flex flex-col gap-3 h-[380px]"
              >
                <div className="flex items-center justify-between pb-2.5 border-b border-[#DCEAD2] shrink-0">
                  <span className="font-heading text-xs font-bold text-[#173D32]">
                    {col.label}
                  </span>
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#EAF3E2] border border-[#C8DDB8] text-[#173D32] font-bold">
                    {colApps.length}
                  </span>
                </div>

                <div className="flex-1 overflow-y-auto space-y-2.5 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
                  {colApps.map((app) => {
                    const statusNorm = normalizeStatus(app.status as string);
                    const badge = getStatusBadgeConfig(statusNorm);
                    const employer =
                      app.opportunity?.employer || app.opportunity?.org || "Company";

                    return (
                      <div
                        key={app.id}
                        onClick={() => setSelectedApp(app)}
                        className="p-3.5 rounded-2xl bg-[#FAFAF5] border border-[#DCEAD2] hover:border-[#A3D977] hover:bg-[#EAF3E2]/35 cursor-pointer space-y-2.5 transition-all"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={cn(
                              "text-[10px] uppercase font-bold px-2 py-0.5 rounded-full border",
                              badge.className
                            )}
                          >
                            {badge.label}
                          </span>
                          {app.isExternal ? (
                            <span className="text-[10px] font-semibold text-[#173D32]/55">
                              External
                            </span>
                          ) : app.isExpiredOrClosed ? (
                            <span className="text-[10px] text-[#173D32]/70 flex items-center gap-1 font-semibold">
                              <AlertTriangle className="size-3" /> Closed
                            </span>
                          ) : null}
                        </div>

                        <div className="space-y-1">
                          <h4 className="font-heading text-xs font-bold text-[#173D32] line-clamp-2">
                            {app.opportunity?.title || "Tracked Role"}
                          </h4>
                          <div className="text-[11px] text-[#173D32]/70 flex items-center gap-1">
                            <Building2 className="size-3 text-[#4E8C2B] shrink-0" />
                            <span className="truncate">{employer}</span>
                          </div>
                        </div>

                        {app.followUpDate && (
                          <div className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#4E8C2B] bg-white border border-[#DCEAD2] px-2 py-0.5 rounded-full">
                            <Calendar className="size-2.5" />
                            Follow up: {app.followUpDate}
                          </div>
                        )}

                        <div className="pt-2 flex items-center justify-between text-[10px] text-[#173D32]/60 border-t border-[#DCEAD2]">
                          <span>
                            {new Date(app.appliedAt).toLocaleDateString(undefined, {
                              month: "short",
                              day: "numeric",
                            })}
                          </span>
                          <span className="text-[#4E8C2B] font-semibold flex items-center gap-0.5">
                            Manage <ChevronRight className="size-3" />
                          </span>
                        </div>
                      </div>
                    );
                  })}

                  {colApps.length === 0 && (
                    <div className="py-10 text-center text-xs text-[#173D32]/45">
                      No applications
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Table View */
        <div className="rounded-3xl bg-white border border-[#DCEAD2] shadow-xs overflow-x-auto">
          <table className="w-full text-left text-xs text-[#173D32]/75">
            <thead className="bg-[#FAFAF5] text-[#173D32] uppercase text-[10px] tracking-wider border-b border-[#DCEAD2]">
              <tr>
                <th className="py-3.5 px-4 font-bold">Role &amp; Company</th>
                <th className="py-3.5 px-4 font-bold">Stage</th>
                <th className="py-3.5 px-4 font-bold">Applied</th>
                <th className="py-3.5 px-4 font-bold">Follow-Up</th>
                <th className="py-3.5 px-4 font-bold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#DCEAD2]/70">
              {filteredApps.map((app) => {
                const statusNorm = normalizeStatus(app.status as string);
                const badge = getStatusBadgeConfig(statusNorm);
                const employer =
                  app.opportunity?.employer || app.opportunity?.org || "Company";
                return (
                  <tr
                    key={app.id}
                    onClick={() => setSelectedApp(app)}
                    className="hover:bg-[#FAFAF5] cursor-pointer transition-colors"
                  >
                    <td className="py-3.5 px-4">
                      <div className="font-bold text-[#173D32]">
                        {app.opportunity?.title || "Tracked Role"}
                      </div>
                      <div className="text-[11px] text-[#173D32]/65">{employer}</div>
                    </td>
                    <td className="py-3.5 px-4">
                      <span
                        className={cn(
                          "text-[10px] uppercase font-bold px-2.5 py-0.5 rounded-full border",
                          badge.className
                        )}
                      >
                        {badge.label}
                      </span>
                    </td>
                    <td className="py-3.5 px-4">
                      {new Date(app.appliedAt).toLocaleDateString()}
                    </td>
                    <td className="py-3.5 px-4">
                      {app.followUpDate || "—"}
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <span className="text-[#4E8C2B] font-semibold">Manage →</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* LOG EXTERNAL APPLICATION MODAL */}
      {showLogModal && (
        <div
          className="fixed inset-0 z-50 bg-[#173D32]/40 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowLogModal(false)}
        >
          <div
            className="w-full max-w-lg bg-white border border-[#DCEAD2] rounded-3xl shadow-2xl p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#DCEAD2] pb-3">
              <div>
                <h3 className="font-heading text-lg font-bold text-[#173D32]">
                  Log Job Application
                </h3>
                <p className="text-xs text-[#173D32]/65">
                  Track applications submitted outside CareerLaunch (LinkedIn, referrals, company sites).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowLogModal(false)}
                className="size-8 rounded-full flex items-center justify-center text-[#173D32]/60 hover:bg-[#FAFAF5] cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>

            <form onSubmit={handleLogExternal} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-[#173D32]">Role Title *</Label>
                  <Input
                    required
                    value={extTitle}
                    onChange={(e) => setExtTitle(e.target.value)}
                    placeholder="e.g. Software Engineer Intern"
                    className="bg-[#FAFAF5] border-[#DCEAD2]"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-[#173D32]">Company *</Label>
                  <Input
                    required
                    value={extCompany}
                    onChange={(e) => setExtCompany(e.target.value)}
                    placeholder="e.g. Google, Stripe"
                    className="bg-[#FAFAF5] border-[#DCEAD2]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-[#173D32]">Location</Label>
                  <Input
                    value={extLocation}
                    onChange={(e) => setExtLocation(e.target.value)}
                    placeholder="e.g. Bengaluru / Remote"
                    className="bg-[#FAFAF5] border-[#DCEAD2]"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-[#173D32]">Current Stage</Label>
                  <Select
                    value={extStatus}
                    onValueChange={(v) => setExtStatus(v as ApplicationLifecycleStatus)}
                  >
                    <SelectTrigger className="h-10 rounded-full border-[#DCEAD2] bg-[#FAFAF5] text-xs font-semibold text-[#173D32]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper" sideOffset={6} className="rounded-2xl border-[#DCEAD2] bg-white shadow-lg">
                      {STAGE_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-[#173D32]">Job Posting URL</Label>
                  <Input
                    value={extUrl}
                    onChange={(e) => setExtUrl(e.target.value)}
                    placeholder="https://..."
                    className="bg-[#FAFAF5] border-[#DCEAD2]"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-[#173D32]">Follow-Up Date</Label>
                  <Input
                    type="date"
                    value={extFollowUp}
                    onChange={(e) => setExtFollowUp(e.target.value)}
                    className="bg-[#FAFAF5] border-[#DCEAD2]"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-[#173D32]">Notes / Referral Contact</Label>
                <Textarea
                  rows={2}
                  value={extNote}
                  onChange={(e) => setExtNote(e.target.value)}
                  placeholder="e.g. Applied via referral, OA expected next week..."
                  className="bg-[#FAFAF5] border-[#DCEAD2]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <PillButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowLogModal(false)}
                >
                  Cancel
                </PillButton>
                <PillButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={loggingExternal}
                  icon={<Plus className="size-3.5" />}
                >
                  {loggingExternal ? "Saving..." : "Log Application"}
                </PillButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* APPLICATION DETAIL & MANAGEMENT MODAL */}
      {selectedApp && (
        <div
          className="fixed inset-0 z-50 bg-[#173D32]/40 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setSelectedApp(null)}
        >
          <div
            className="w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden bg-white border border-[#DCEAD2] rounded-3xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-4 border-b border-[#DCEAD2] px-6 pt-6 pb-4 shrink-0">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      "text-[10px] uppercase font-bold px-2.5 py-0.5 rounded-full border",
                      getStatusBadgeConfig(normalizeStatus(selectedApp.status as string)).className
                    )}
                  >
                    {getStatusBadgeConfig(normalizeStatus(selectedApp.status as string)).label}
                  </span>
                  {selectedApp.isExternal && (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#FAFAF5] border border-[#DCEAD2] text-[#173D32]/70">
                      External Application
                    </span>
                  )}
                </div>
                <h3 className="font-heading text-xl font-bold text-[#173D32]">
                  {selectedApp.opportunity?.title || "Tracked Role"}
                </h3>
                <div className="flex flex-wrap items-center gap-3 text-xs text-[#173D32]/70">
                  <span className="inline-flex items-center gap-1 font-semibold text-[#173D32]">
                    <Building2 className="size-3.5 text-[#4E8C2B]" />
                    {selectedApp.opportunity?.employer || selectedApp.opportunity?.org || "Company"}
                  </span>
                  {selectedApp.opportunity?.location && (
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="size-3.5" />
                      {selectedApp.opportunity.location}
                    </span>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedApp(null)}
                className="size-8 rounded-full flex items-center justify-center text-[#173D32]/60 hover:bg-[#FAFAF5] cursor-pointer shrink-0"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Scrollable Modal Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {/* Stage Switcher */}
            <div className="space-y-2">
              <div className="text-xs font-bold uppercase tracking-wider text-[#173D32]/65">
                Update Stage
              </div>
              <div className="flex flex-wrap gap-2">
                {STAGE_OPTIONS.map((stage) => {
                  const isCurrent = normalizeStatus(selectedApp.status as string) === stage.value;
                  return (
                    <button
                      key={stage.value}
                      type="button"
                      disabled={updatingStatus || isCurrent}
                      onClick={() => updateStatus(selectedApp.id, stage.value)}
                      className={cn(
                        "px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer disabled:cursor-default",
                        isCurrent
                          ? "bg-[#173D32] border-[#173D32] text-white"
                          : "bg-[#FAFAF5] border-[#DCEAD2] text-[#173D32] hover:bg-[#EAF3E2]"
                      )}
                    >
                      {stage.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Notes & Follow-Up Form */}
            <form onSubmit={handleSaveDetails} className="p-4 rounded-2xl bg-[#FAFAF5] border border-[#DCEAD2] space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs font-semibold text-[#173D32]">Next Follow-Up Date</Label>
                  <Input
                    type="date"
                    value={detailFollowUp}
                    onChange={(e) => setDetailFollowUp(e.target.value)}
                    className="bg-white border-[#DCEAD2] text-xs"
                  />
                </div>
                <div className="flex items-end gap-2">
                  {selectedApp.opportunity?.applicationUrl && (
                    <a
                      href={selectedApp.opportunity.applicationUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 h-10 px-4 rounded-full border border-[#DCEAD2] bg-white hover:bg-[#EAF3E2] text-xs font-semibold text-[#173D32] transition-colors"
                    >
                      <ExternalLink className="size-3.5 text-[#4E8C2B]" />
                      Open Job Post
                    </a>
                  )}
                </div>
              </div>

              <div className="space-y-1">
                <Label className="text-xs font-semibold text-[#173D32]">Application Notes</Label>
                <Textarea
                  rows={3}
                  value={detailNote}
                  onChange={(e) => setDetailNote(e.target.value)}
                  placeholder="Recruiter name, interview rounds, OA deadline, or key takeaways..."
                  className="bg-white border-[#DCEAD2] text-xs"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-2">
                  <Link
                    href="/student/interview-prep"
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-white border border-[#DCEAD2] hover:bg-[#EAF3E2] text-xs font-semibold text-[#173D32]"
                  >
                    <MessageSquare className="size-3.5 text-[#4E8C2B]" />
                    Interview Prep
                  </Link>
                  <Link
                    href="/student/skill-gap"
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-white border border-[#DCEAD2] hover:bg-[#EAF3E2] text-xs font-semibold text-[#173D32]"
                  >
                    <Target className="size-3.5 text-[#4E8C2B]" />
                    Skill Gap &amp; ATS
                  </Link>
                </div>

                <PillButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={savingDetails}
                  icon={<Save className="size-3.5" />}
                >
                  {savingDetails ? "Saving..." : "Save Notes"}
                </PillButton>
              </div>
            </form>

            {/* Timeline History */}
            <div className="space-y-2.5">
              <div className="text-xs font-bold uppercase tracking-wider text-[#173D32]/65">
                Activity History
              </div>
              <div className="space-y-2">
                {(selectedApp.history || []).map((ev, idx) => (
                  <div
                    key={idx}
                    className="flex items-start justify-between gap-3 p-3 rounded-xl bg-[#FAFAF5] border border-[#DCEAD2] text-xs"
                  >
                    <div>
                      <span className="font-bold text-[#173D32]">
                        {getStatusBadgeConfig(normalizeStatus(String(ev.status))).label}
                      </span>
                      {ev.note && (
                        <p className="text-[#173D32]/70 mt-0.5">{ev.note}</p>
                      )}
                    </div>
                    <span className="text-[10px] text-[#173D32]/55 shrink-0">
                      {new Date(ev.timestamp).toLocaleDateString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Footer Withdraw */}
            {normalizeStatus(selectedApp.status as string) !== "WITHDRAWN" &&
              normalizeStatus(selectedApp.status as string) !== "REJECTED" && (
                <div className="pt-3 border-t border-[#DCEAD2] flex justify-end">
                  <button
                    type="button"
                    onClick={() => setWithdrawModalApp(selectedApp)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full border border-[#DCEAD2] bg-[#FAFAF5] hover:bg-[#EAF3E2] text-xs font-semibold text-[#173D32] cursor-pointer"
                  >
                    <RotateCcw className="size-3.5" />
                    Withdraw Application
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* WITHDRAW CONFIRMATION MODAL */}
      {withdrawModalApp && (
        <div
          className="fixed inset-0 z-[60] bg-[#173D32]/40 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setWithdrawModalApp(null)}
        >
          <div
            className="w-full max-w-md bg-white border border-[#DCEAD2] rounded-3xl shadow-2xl p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-heading text-lg font-bold text-[#173D32]">
              Withdraw Application
            </h3>
            <p className="text-xs text-[#173D32]/70">
              Mark your application for{" "}
              <strong>{withdrawModalApp.opportunity?.title}</strong> as withdrawn?
              Your history will be preserved.
            </p>
            {withdrawError && (
              <div className="p-3 rounded-xl bg-[#FAFAF5] border border-[#DCEAD2] text-xs text-[#173D32]">
                {withdrawError}
              </div>
            )}
            <form onSubmit={handleWithdraw} className="space-y-3">
              <Textarea
                rows={2}
                value={withdrawReason}
                onChange={(e) => setWithdrawReason(e.target.value)}
                placeholder="Optional reason (e.g. Accepted another offer)"
                className="bg-[#FAFAF5] border-[#DCEAD2] text-xs"
              />
              <div className="flex justify-end gap-2">
                <PillButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setWithdrawModalApp(null)}
                >
                  Cancel
                </PillButton>
                <PillButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={withdrawLoading}
                >
                  {withdrawLoading ? "Withdrawing..." : "Confirm Withdraw"}
                </PillButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
