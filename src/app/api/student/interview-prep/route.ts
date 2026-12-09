export const dynamic = "force-dynamic";

import { NextRequest } from "next/server";
import { z } from "zod";
import { requireRole, handleAuthError } from "@/lib/auth/authorization";
import { opportunityQueryService } from "@/lib/services/opportunities/opportunityQueryService";
import { loadUnifiedStudentAiBundle } from "@/lib/services/ai/studentAiContextLoader";
import {
  generateInterviewPrepWithGroq,
  evaluateInterviewAnswerWithGroq,
} from "@/lib/services/ai/interviewPrepService";
import { personalizedJsonResponse } from "@/lib/api/response";

const EvaluateAnswerBodySchema = z.object({
  opportunityId: z.string().min(1),
  question: z.string().min(3),
  category: z.enum(["technical", "project_deep_dive", "behavioral"]).default("technical"),
  userAnswer: z.string().min(10, "Please write at least 10 characters before requesting feedback."),
  whyAsked: z.string().optional(),
  talkingPoints: z.array(z.string()).optional(),
});

async function loadStudentAndOppContext(userId: string, opportunityId: string) {
  const [opp, bundle] = await Promise.all([
    opportunityQueryService.getOpportunityById(opportunityId),
    loadUnifiedStudentAiBundle(userId, { includeResume: false }),
  ]);

  return {
    opp,
    studentCtx: bundle.groqContext,
  };
}

export async function GET(req: NextRequest) {
  try {
    const { user } = await requireRole(["student"], req);
    const { searchParams } = new URL(req.url);
    const opportunityId = searchParams.get("opportunityId")?.trim();
    const mode = searchParams.get("mode")?.trim() === "fast" ? "fast" : "full";
    const more = searchParams.get("more") === "1";
    const excludeParam = searchParams.get("exclude")?.trim() || "";
    const excludeQuestions = excludeParam
      ? excludeParam.split("||").map((s) => s.trim()).filter(Boolean)
      : [];

    if (!opportunityId) {
      return personalizedJsonResponse(
        { success: false, error: "opportunityId query parameter is required." },
        { status: 400 }
      );
    }

    const { opp, studentCtx } = await loadStudentAndOppContext(user.id, opportunityId);
    if (!opp) {
      return personalizedJsonResponse(
        { success: false, error: "Opportunity not found." },
        { status: 404 }
      );
    }

    const kit = await generateInterviewPrepWithGroq(
      studentCtx,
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
      { mode: more ? "full" : mode, extraBatch: more, excludeQuestions }
    );

    return personalizedJsonResponse({
      success: true,
      opportunity: {
        id: opp.id,
        title: opp.title,
        org: opp.org || "Company",
        location: opp.location,
        workMode: opp.workMode,
      },
      prepKit: kit,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { user } = await requireRole(["student"], req);
    const body = await req.json();
    const parsed = EvaluateAnswerBodySchema.safeParse(body);

    if (!parsed.success) {
      return personalizedJsonResponse(
        {
          success: false,
          error: parsed.error.issues[0]?.message || "Invalid request payload.",
        },
        { status: 400 }
      );
    }

    const { opportunityId, question, category, userAnswer, whyAsked, talkingPoints } = parsed.data;
    const { opp, studentCtx } = await loadStudentAndOppContext(user.id, opportunityId);

    if (!opp) {
      return personalizedJsonResponse(
        { success: false, error: "Opportunity not found." },
        { status: 404 }
      );
    }

    const evaluation = await evaluateInterviewAnswerWithGroq({
      question,
      category,
      userAnswer,
      whyAsked,
      talkingPoints,
      opp: {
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
      },
      student: studentCtx,
    });

    return personalizedJsonResponse({
      success: true,
      evaluation,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
