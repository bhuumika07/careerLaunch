export const dynamic = "force-dynamic";

import { NextRequest } from "next/server";
import { requireRole, handleAuthError } from "@/lib/auth/authorization";
import { matchingService } from "@/lib/services/matching/matchingService";
import { opportunityQueryService } from "@/lib/services/opportunities/opportunityQueryService";
import { analyzeSkillGapWithGroq } from "@/lib/services/ai/skillGapAnalyzer";
import { loadUnifiedStudentAiBundle } from "@/lib/services/ai/studentAiContextLoader";
import { OBSERVED_CAREER_ROLES } from "@/lib/services/career-roles/roleCatalogueService";
import { personalizedJsonResponse } from "@/lib/api/response";

export async function GET(req: NextRequest) {
  try {
    const { user } = await requireRole(["student"], req);
    const { searchParams } = new URL(req.url);
    const opportunityId = searchParams.get("opportunityId")?.trim();
    const mode = searchParams.get("mode")?.trim() === "fast" ? "fast" : "full";

    if (!opportunityId) {
      return personalizedJsonResponse(
        { success: false, error: "opportunityId query parameter is required." },
        { status: 400 }
      );
    }

    const [opp, bundle] = await Promise.all([
      opportunityQueryService.getOpportunityById(opportunityId),
      loadUnifiedStudentAiBundle(user.id, { includeResume: true }),
    ]);

    if (!opp) {
      return personalizedJsonResponse(
        { success: false, error: "Opportunity not found." },
        { status: 404 }
      );
    }

    const baseMatch = await matchingService.matchOpportunity(user.id, opp, OBSERVED_CAREER_ROLES, {
      profile: bundle.profile,
      studentSkills: bundle.studentSkills,
      careerInterests: bundle.careerInterests,
      preferences: bundle.preferences,
    });

    const analysis = await analyzeSkillGapWithGroq(
      baseMatch,
      bundle.groqContext,
      {
        id: opp.id,
        title: opp.title,
        employer: opp.org || "Company",
        description: opp.description,
        location: opp.location,
        workMode: opp.workMode,
        skills: opp.skills || [],
        requiredSkills: Array.isArray(opp.enrichment?.requiredSkills)
          ? opp.enrichment.requiredSkills
          : [],
        preferredSkills: Array.isArray(opp.enrichment?.preferredSkills)
          ? opp.enrichment.preferredSkills
          : [],
      },
      { mode }
    );

    return personalizedJsonResponse({
      success: true,
      opportunity: {
        id: opp.id,
        title: opp.title,
        org: opp.org || "Company",
        location: opp.location,
        workMode: opp.workMode,
        category: opp.category,
        deadline: opp.deadline,
        sourceUrl: opp.sourceUrl,
      },
      analysis,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
