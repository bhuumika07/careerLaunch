// src/app/api/student/recommended/route.ts
export const dynamic = "force-dynamic";

import type { NextRequest } from "next/server";
import { requireRole, handleAuthError } from "@/lib/auth/authorization";
import { matchingService, invalidateRecommendedCache } from "@/lib/services/matching/matchingService";
import { invalidateStudentDataCaches } from "@/lib/cache/serverCache";
import { personalizedJsonResponse } from "@/lib/api/response";

/**
 * GET /api/student/recommended
 * Retrieves personalized, verified opportunity recommendations strictly filtered
 * by hard eligibility criteria (active status, graduation cohort, degree, minimum CGPA).
 */
export async function GET(req: NextRequest) {
  try {
    const { user } = await requireRole(["student"], req);
    const { searchParams } = new URL(req.url);

    const refresh = searchParams.get("refresh") === "1";
    if (refresh) {
      invalidateStudentDataCaches(user.id);
      invalidateRecommendedCache(user.id);
    }

    const minScoreStr = searchParams.get("minScore");
    const minScore = minScoreStr ? parseInt(minScoreStr, 10) : undefined;
    const workplaceType = searchParams.get("workplaceType") || undefined;
    const bagFilter = (searchParams.get("bagFilter") || searchParams.get("filter") || undefined) as any;
    const limitStr = searchParams.get("limit");
    const parsedLimit = limitStr ? parseInt(limitStr, 10) : 30;
    const limit = !isNaN(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 50) : 30;
    const offsetStr = searchParams.get("offset");
    const parsedOffset = offsetStr ? parseInt(offsetStr, 10) : 0;
    const offset = !isNaN(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

    const feed = await matchingService.getRecommendedFeed(user.id, {
      minScore: !isNaN(minScore as number) ? minScore : undefined,
      workplaceType,
      bagFilter,
      limit,
      offset,
    });

    return personalizedJsonResponse({
      success: true,
      userId: user.id,
      ...feed,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
