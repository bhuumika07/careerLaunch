"use client";

import * as React from "react";
import Link from "next/link";
import {
  Bookmark,
  Building2,
  MapPin,
  Clock,
  Trash2,
  ExternalLink,
  RefreshCw,
  Target,
} from "lucide-react";
import { PillButton } from "@/components/ui/pill-button";
import { Tooltip } from "@/components/ui/tooltip";
import { cachedFetchJson, getCachedJsonSnapshot, invalidateClientCache } from "@/lib/client/fastCache";

interface SavedItemDto {
  bookmarkId: string;
  savedAt: string;
  opportunity: {
    id: string;
    title: string;
    employer: string;
    location: string;
    workplaceType: string | null;
    status: string;
    applicationUrl: string;
    deadline: string | null;
    deadlineAlert: string;
    isExpired: boolean;
  };
}

export default function StudentSavedOpportunitiesPage() {
  const initialSaved = getCachedJsonSnapshot<any>("/api/student/saved");
  const [savedItems, setSavedItems] = React.useState<SavedItemDto[]>(initialSaved?.saved || []);
  const [loading, setLoading] = React.useState(!initialSaved);

  const fetchSaved = React.useCallback(async () => {
    const snap = getCachedJsonSnapshot<any>("/api/student/saved");
    if (!snap) setLoading(true);
    try {
      const res = await cachedFetchJson<any>("/api/student/saved", {
        staleTimeMs: 25_000,
        onRevalidate: (fresh) => {
          if (fresh?.success) setSavedItems(fresh.saved || []);
        },
      });
      const data = res.data;
      if (res.ok && data?.success) {
        setSavedItems(data.saved || []);
      }
    } catch (err) {
      console.error("Failed to load saved opportunities:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    fetchSaved();
  }, [fetchSaved]);

  const handleRemoveBookmark = async (opportunityId: string) => {
    try {
      const res = await fetch(`/api/opportunities/${opportunityId}/bookmark`, {
        method: "DELETE",
      });
      if (res.ok) {
        invalidateClientCache("/api/student/saved");
        setSavedItems((prev) => prev.filter((item) => item.opportunity.id !== opportunityId));
      }
    } catch (err) {
      console.error("Failed removing bookmark:", err);
    }
  };

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#DCEAD2] pb-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <h1 className="font-heading text-2xl sm:text-3xl font-extrabold text-[#173D32] tracking-tight">
              Saved Opportunities
            </h1>
            <span className="px-2.5 py-0.5 rounded-full bg-[#EAF3E2] border border-[#C8DDB8] text-xs font-bold text-[#173D32]">
              {savedItems.length}
            </span>
          </div>
          <p className="text-xs sm:text-sm text-[#173D32]/75">
            Your bookmarked roles with deadline tracking and quick access to Skill Gap analysis.
          </p>
        </div>

        <Link href="/opportunities">
          <PillButton variant="primary" size="sm">
            Explore Opportunities
          </PillButton>
        </Link>
      </div>

      {loading ? (
        <div className="p-12 text-center text-[#173D32]/75 bg-white rounded-3xl border border-[#DCEAD2] flex flex-col items-center gap-3 shadow-xs">
          <RefreshCw className="size-5 animate-spin text-[#4E8C2B]" />
          <span className="text-xs sm:text-sm font-medium">Loading saved bookmarks...</span>
        </div>
      ) : savedItems.length === 0 ? (
        <div className="p-12 text-center bg-white rounded-3xl border border-[#DCEAD2] space-y-4 shadow-xs">
          <div className="size-12 rounded-2xl bg-[#EAF3E2] border border-[#C8DDB8] flex items-center justify-center mx-auto">
            <Bookmark className="size-6 text-[#4E8C2B]" />
          </div>
          <h3 className="font-heading font-bold text-[#173D32] text-base">
            No saved opportunities yet
          </h3>
          <p className="text-xs text-[#173D32]/75 max-w-sm mx-auto leading-relaxed">
            Click the bookmark icon on any job or internship card to save it here for later review.
          </p>
          <div className="pt-1">
            <Link href="/opportunities">
              <PillButton variant="secondary" size="sm">
                Browse Active Opportunities
              </PillButton>
            </Link>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {savedItems.map(({ bookmarkId, opportunity: opp }) => (
            <div
              key={bookmarkId}
              className="p-5 rounded-3xl bg-white border border-[#DCEAD2] shadow-xs flex flex-col justify-between space-y-4 hover:border-[#A3D977] transition-colors"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="size-10 rounded-2xl bg-[#EAF3E2] border border-[#C8DDB8] flex items-center justify-center font-heading font-bold text-[#173D32] text-xs shrink-0">
                      {opp.employer.substring(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#173D32] flex items-center gap-1.5 truncate">
                        <Building2 className="size-3.5 text-[#4E8C2B] shrink-0" />
                        <span className="truncate">{opp.employer}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                        <span className="text-xs text-[#173D32]/70 flex items-center gap-1">
                          <MapPin className="size-3 text-[#173D32]/55" />
                          {opp.location}
                        </span>
                        {opp.workplaceType && (
                          <span className="px-2 py-0.5 rounded-full bg-[#FAFAF5] border border-[#DCEAD2] text-[10px] uppercase font-semibold text-[#173D32]">
                            {opp.workplaceType}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <Tooltip content="Remove bookmark">
                    <button
                      type="button"
                      onClick={() => handleRemoveBookmark(opp.id)}
                      className="p-2 rounded-xl text-[#173D32]/55 hover:text-danger hover:bg-[#FAFAF5] transition-colors cursor-pointer shrink-0"
                      aria-label="Remove Bookmark"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </Tooltip>
                </div>

                <Link href={`/opportunities/${opp.id}`} className="block">
                  <h3 className="font-heading font-bold text-base sm:text-lg text-[#173D32] hover:text-[#4E8C2B] transition-colors leading-snug">
                    {opp.title}
                  </h3>
                </Link>

                {/* Deadline Status Badge */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                      opp.isExpired
                        ? "bg-[#FAFAF5] text-[#173D32]/60 border-[#DCEAD2]"
                        : opp.deadlineAlert.includes("today") || opp.deadlineAlert.includes("days")
                        ? "bg-[#EAF3E2] text-[#173D32] border-[#A3D977]"
                        : "bg-[#FAFAF5] text-[#173D32] border-[#DCEAD2]"
                    }`}
                  >
                    <Clock className="size-3 text-[#4E8C2B]" />
                    {opp.deadlineAlert}
                  </span>
                  {opp.deadline && (
                    <span className="text-[11px] text-[#173D32]/65">
                      ({new Date(opp.deadline).toLocaleDateString()})
                    </span>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#DCEAD2]">
                <div className="flex items-center gap-2">
                  <Link href={`/opportunities/${opp.id}`}>
                    <PillButton variant="secondary" size="sm" className="text-xs">
                      View Details
                    </PillButton>
                  </Link>
                  <Link href={`/student/skill-gap?opportunityId=${encodeURIComponent(opp.id)}`}>
                    <PillButton
                      variant="secondary"
                      size="sm"
                      className="text-xs"
                      icon={<Target className="size-3.5 text-[#4E8C2B]" />}
                    >
                      Skill Gap
                    </PillButton>
                  </Link>
                </div>

                <a
                  href={opp.applicationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <PillButton
                    variant="primary"
                    size="sm"
                    className="text-xs"
                    icon={<ExternalLink className="size-3.5" />}
                  >
                    Apply on Site
                  </PillButton>
                </a>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
