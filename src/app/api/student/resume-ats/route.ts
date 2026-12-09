export const dynamic = "force-dynamic";

import { NextRequest } from "next/server";
import { requireRole, handleAuthError } from "@/lib/auth/authorization";
import { opportunityQueryService } from "@/lib/services/opportunities/opportunityQueryService";
import { loadStudentResumeText } from "@/lib/services/ai/resumeTextExtractor";
import { analyzeResumeAts } from "@/lib/services/ai/resumeAtsAnalyzer";
import { getFixedJobRequirements } from "@/lib/services/ai/skillGapAnalyzer";
import { personalizedJsonResponse } from "@/lib/api/response";

export async function GET(req: NextRequest) {
  try {
    const { user } = await requireRole(["student"], req);
    const { searchParams } = new URL(req.url);
    const opportunityId = searchParams.get("opportunityId")?.trim();
    const mode = searchParams.get("mode")?.trim() === "fast" ? "fast" : "full";
    const forceRefresh = searchParams.get("refresh") === "1";

    if (!opportunityId) {
      return personalizedJsonResponse(
        { success: false, error: "opportunityId query parameter is required." },
        { status: 400 }
      );
    }

    const [opp, loadedResume] = await Promise.all([
      opportunityQueryService.getOpportunityById(opportunityId),
      loadStudentResumeText(user.id).catch(() => null),
    ]);

    if (!opp) {
      return personalizedJsonResponse(
        { success: false, error: "Opportunity not found." },
        { status: 404 }
      );
    }

    if (!loadedResume) {
      return personalizedJsonResponse({
        success: true,
        hasResume: false,
        opportunity: { id: opp.id, title: opp.title, org: opp.org },
      });
    }

    const { resumeMeta: resume, extracted } = loadedResume;
    if (extracted.wordCount < 15) {
      return personalizedJsonResponse(
        {
          success: false,
          error:
            "Could not extract readable text from your uploaded resume (it may be a scanned image PDF). Please upload a text-based PDF or DOCX file.",
        },
        { status: 422 }
      );
    }

    const rawRequired: unknown[] = [
      ...(Array.isArray(opp.enrichment?.requiredSkills) ? opp.enrichment.requiredSkills : []),
      ...(Array.isArray(opp.skills) ? opp.skills : []),
    ];
    const rawPreferred: unknown[] = Array.isArray(opp.enrichment?.preferredSkills)
      ? opp.enrichment.preferredSkills
      : [];

    const fallbackRequired: string[] = Array.from(
      new Set(
        rawRequired.filter((s: unknown): s is string => typeof s === "string" && s.trim().length > 0)
      )
    );
    const fallbackPreferred: string[] = Array.from(
      new Set(
        rawPreferred.filter((s: unknown): s is string => typeof s === "string" && s.trim().length > 0)
      )
    );

    const cleanDesc = (opp.description || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 4500);

    const canonicalReqs = await getFixedJobRequirements(
      {
        id: opp.id,
        title: opp.title,
        employer: opp.org || "Company",
        description: opp.description,
        location: opp.location,
        workMode: opp.workMode,
        skills: fallbackRequired,
        requiredSkills: Array.isArray(opp.enrichment?.requiredSkills)
          ? opp.enrichment.requiredSkills
          : [],
        preferredSkills: fallbackPreferred,
      },
      null,
      cleanDesc,
      { fastOnly: mode === "fast" }
    );

    const requiredSkills =
      canonicalReqs.requiredSkills.length > 0 ? canonicalReqs.requiredSkills : fallbackRequired;
    const preferredSkills =
      canonicalReqs.preferredSkills.length > 0 ? canonicalReqs.preferredSkills : fallbackPreferred;

    const ats = await analyzeResumeAts({
      userId: user.id,
      opportunity: {
        id: opp.id,
        title: opp.title,
        org: opp.org,
        description: opp.description || "",
        requiredSkills,
        preferredSkills,
      },
      resumeMeta: resume,
      resumeText: extracted.text,
      wordCount: extracted.wordCount,
      extractor: extracted.extractor,
      mode,
      forceRefresh,
    });

    return personalizedJsonResponse({
      success: true,
      hasResume: true,
      opportunity: { id: opp.id, title: opp.title, org: opp.org },
      ats,
    });
  } catch (err) {
    return handleAuthError(err);
  }
}
