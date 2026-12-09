"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import {
  MessageSquare,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  RefreshCw,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  Lightbulb,
  Target,
  Send,
  Award,
  Plus,
  RotateCcw,
  Copy,
  Check,
} from "lucide-react";
import { PillButton } from "@/components/ui/pill-button";
import { cn } from "@/lib/utils";
import {
  cachedFetchJson,
  getCachedJsonSnapshot,
  prefetchJson,
  setCachedJsonSnapshot,
} from "@/lib/client/fastCache";
import {
  TargetRoleSwitcher,
  getLastTargetRoleId,
  setLastTargetRoleId,
  type SelectableRoleJob,
} from "@/components/student/target-role-switcher";

type SelectableJob = SelectableRoleJob;

type QuestionCategory = "technical" | "project_deep_dive" | "behavioral";

interface InterviewQuestionItem {
  id: string;
  category: QuestionCategory;
  difficulty: "easy" | "medium" | "hard";
  question: string;
  whyAsked: string;
  talkingPoints: string[];
  sampleOutline: string;
}

interface InterviewPrepKit {
  opportunityId: string;
  title: string;
  employer: string;
  poweredBy: "groq" | "deterministic";
  focusTopics: string[];
  questions: InterviewQuestionItem[];
}

interface InterviewAnswerEvaluation {
  score: number;
  verdict?: string;
  rubric?: {
    clarity: number;
    technicalDepth: number;
    specificity: number;
  };
  strengths: string[];
  missingPoints?: string[];
  improvements: string[];
  improvedAnswer: string;
  followUpQuestion?: string;
  poweredBy: "groq" | "deterministic";
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-foreground">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={idx}
          className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-800 font-mono text-[11px]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function FormattedAnswer({ text }: { text: string }) {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd());
  return (
    <div className="space-y-1.5 text-xs text-foreground/90 leading-relaxed">
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) return <div key={idx} className="h-1" />;

        const bulletMatch = line.match(/^[*•-]\s+(.*)$/);
        if (bulletMatch) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-3">
              <span className="size-1.5 rounded-full bg-teal-600 shrink-0 mt-1.5" />
              <span>{renderInlineMarkdown(bulletMatch[1])}</span>
            </div>
          );
        }

        const numMatch = line.match(/^(\d+\.)\s+(.*)$/);
        if (numMatch) {
          return (
            <div key={idx} className="flex items-start gap-2 pt-0.5">
              <span className="font-bold text-teal-800 shrink-0">{numMatch[1]}</span>
              <span>{renderInlineMarkdown(numMatch[2])}</span>
            </div>
          );
        }

        return <p key={idx}>{renderInlineMarkdown(line)}</p>;
      })}
    </div>
  );
}

function InterviewPrepContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const preselectedId = searchParams.get("opportunityId") || "";

  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [jobsLoading, setJobsLoading] = React.useState(!preselectedId);
  const [recommendedJobs, setRecommendedJobs] = React.useState<SelectableJob[]>([]);
  const [savedJobs, setSavedJobs] = React.useState<SelectableJob[]>([]);
  const [exploreJobs, setExploreJobs] = React.useState<SelectableJob[]>([]);
  const jobsLoadedRef = React.useRef(false);

  const [selectedJobId, setSelectedJobId] = React.useState<string>(preselectedId);
  const latestPrepJobIdRef = React.useRef<string>(preselectedId);
  const [loadingPrep, setLoadingPrep] = React.useState(false);
  const [enhancingAi, setEnhancingAi] = React.useState(false);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [pendingAiKit, setPendingAiKit] = React.useState<InterviewPrepKit | null>(null);
  const [prepError, setPrepError] = React.useState<string | null>(null);
  const [prepKit, setPrepKit] = React.useState<InterviewPrepKit | null>(null);

  const [categoryFilter, setCategoryFilter] = React.useState<"all" | "unpracticed" | QuestionCategory>("all");
  const [revealedHints, setRevealedHints] = React.useState<Record<string, boolean>>({});
  const [answers, setAnswers] = React.useState<Record<string, string>>({});
  const answersRef = React.useRef<Record<string, string>>({});
  const [evaluatingId, setEvaluatingId] = React.useState<string | null>(null);
  const [evaluations, setEvaluations] = React.useState<Record<string, InterviewAnswerEvaluation>>({});
  const evaluationsRef = React.useRef<Record<string, InterviewAnswerEvaluation>>({});
  const [evalErrors, setEvalErrors] = React.useState<Record<string, string>>({});
  const [copiedAnswerId, setCopiedAnswerId] = React.useState<string | null>(null);
  const autoSelectedRef = React.useRef(false);

  const persistPracticeState = React.useCallback(
    (
      jobId: string,
      nextAnswers: Record<string, string>,
      nextEvaluations: Record<string, InterviewAnswerEvaluation>
    ) => {
      if (!jobId || typeof window === "undefined") return;
      try {
        localStorage.setItem(
          `cl_prep_practice_${jobId}`,
          JSON.stringify({ answers: nextAnswers, evaluations: nextEvaluations })
        );
      } catch {
        // ignore storage quota errors
      }
    },
    []
  );

  const loadPrepKit = React.useCallback(
    async (opportunityId: string) => {
      if (!opportunityId) return;
      latestPrepJobIdRef.current = opportunityId;
      setSelectedJobId(opportunityId);
      setLastTargetRoleId(opportunityId);
      setPrepError(null);
      setPendingAiKit(null);
      setRevealedHints({});
      setEvalErrors({});

      // Hydrate saved practice answers & feedback from localStorage for this role
      let savedAnswers: Record<string, string> = {};
      let savedEvaluations: Record<string, InterviewAnswerEvaluation> = {};
      if (typeof window !== "undefined") {
        try {
          const raw = localStorage.getItem(`cl_prep_practice_${opportunityId}`);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed?.answers && typeof parsed.answers === "object") savedAnswers = parsed.answers;
            if (parsed?.evaluations && typeof parsed.evaluations === "object") savedEvaluations = parsed.evaluations;
          }
        } catch {
          // ignore malformed localStorage
        }
      }
      answersRef.current = savedAnswers;
      evaluationsRef.current = savedEvaluations;
      setAnswers(savedAnswers);
      setEvaluations(savedEvaluations);

      const baseUrl = `/api/student/interview-prep?opportunityId=${encodeURIComponent(opportunityId)}`;
      const fastUrl = `${baseUrl}&mode=fast`;
      const cachedFull = getCachedJsonSnapshot<any>(baseUrl, 10 * 60 * 1000);
      const cachedFast = getCachedJsonSnapshot<any>(fastUrl, 10 * 60 * 1000);
      const initialSnap =
        cachedFull?.success && cachedFull.prepKit
          ? cachedFull
          : cachedFast?.success && cachedFast.prepKit
          ? cachedFast
          : null;

      if (initialSnap?.prepKit) {
        setPrepKit(initialSnap.prepKit);
        setLoadingPrep(false);
      } else {
        setLoadingPrep(true);
      }
      setEnhancingAi(false);

      let painted = Boolean(initialSnap?.prepKit);

      try {
        // Phase 1: Instant 9-question starter kit tailored to role + skills + projects (<150ms)
        if (!cachedFull?.success) {
          const fastRes = await cachedFetchJson<any>(fastUrl, {
            staleTimeMs: 45_000,
            ttlMs: 10 * 60 * 1000,
          });
          if (latestPrepJobIdRef.current !== opportunityId) return;
          if (fastRes.status === 401) {
            router.push(`/login?redirect=${encodeURIComponent(`/student/interview-prep?opportunityId=${opportunityId}`)}`);
            return;
          }
          if (fastRes.ok && fastRes.data?.success && fastRes.data.prepKit) {
            painted = true;
            setPrepKit(fastRes.data.prepKit);
            setLoadingPrep(false);
            if (fastRes.data.prepKit.poweredBy === "groq") {
              setCachedJsonSnapshot(baseUrl, fastRes.data, 10 * 60 * 1000);
              return;
            }
            setEnhancingAi(true);
          }
        }

        // Phase 2: Single fast Groq pass generating deeper tailored AI questions
        const res = await cachedFetchJson<any>(baseUrl, {
          staleTimeMs: 60_000,
          ttlMs: 10 * 60 * 1000,
          onRevalidate: (fresh) => {
            if (fresh?.success && fresh.prepKit && latestPrepJobIdRef.current === opportunityId) {
              const hasActiveDrafts = Object.values(answersRef.current).some((v) => v.trim().length > 0);
              if (!hasActiveDrafts) setPrepKit(fresh.prepKit);
            }
          },
        });
        if (latestPrepJobIdRef.current !== opportunityId) return;
        if (res.status === 401) {
          router.push(`/login?redirect=${encodeURIComponent(`/student/interview-prep?opportunityId=${opportunityId}`)}`);
          return;
        }
        const data = res.data;
        if (!res.ok || !data?.success) {
          if (!painted) {
            setPrepError(data?.error || "Failed to generate interview prep kit.");
            setPrepKit(null);
          }
          return;
        }
        setCachedJsonSnapshot(baseUrl, data, 10 * 60 * 1000);
        setCachedJsonSnapshot(fastUrl, data, 10 * 60 * 1000);

        const hasActiveDrafts = Object.values(answersRef.current).some((v) => v.trim().length > 0);
        if (!painted || !hasActiveDrafts) {
          setPrepKit(data.prepKit);
        } else if (data.prepKit?.poweredBy === "groq") {
          setPendingAiKit(data.prepKit);
        }
      } catch {
        if (!painted) {
          setPrepError("Network error while loading interview prep. Please try again.");
        }
      } finally {
        if (latestPrepJobIdRef.current === opportunityId) {
          setLoadingPrep(false);
          setEnhancingAi(false);
        }
      }
    },
    [router]
  );

  React.useEffect(() => {
    if (jobsLoadedRef.current) return;

    let mounted = true;
    const mapRecommended = (d: any): SelectableJob[] =>
      (d?.items || d?.opportunities || []).map((item: any) => ({
        id: item.opportunityId || item.id,
        title: item.title || "Opportunity",
        org: item.company || item.org || item.employer || "Company",
        location: item.location,
        matchScore: typeof item.matchScore === "number" ? item.matchScore : undefined,
        sourceTab: "recommended" as const,
      }));

    // Seed synchronously from client cache if recommended feed was already visited or prefetched
    const warmRec =
      getCachedJsonSnapshot<any>("/api/student/recommended?limit=24", 10 * 60 * 1000) ||
      getCachedJsonSnapshot<any>("/api/student/recommended?limit=10", 10 * 60 * 1000);
    const warmItems = warmRec ? mapRecommended(warmRec) : [];
    if (warmItems.length > 0) {
      setRecommendedJobs(warmItems);
    }

    const rememberedId = !preselectedId ? getLastTargetRoleId() : "";
    const immediateId = !preselectedId ? rememberedId || warmItems[0]?.id || "" : "";
    if (immediateId && !autoSelectedRef.current) {
      autoSelectedRef.current = true;
      loadPrepKit(immediateId);
    }

    const loadJobs = async () => {
      setJobsLoading(true);
      let recDone = false;
      let savedDone = false;
      let firstRecId = warmItems[0]?.id || "";
      let firstSavedId = "";
      let firstExpId = "";

      const maybeAutoSelect = () => {
        if (!mounted || preselectedId || autoSelectedRef.current) return;
        const candidateId =
          firstRecId ||
          (recDone ? firstSavedId : "") ||
          (recDone && savedDone ? firstExpId : "");
        if (candidateId) {
          autoSelectedRef.current = true;
          loadPrepKit(candidateId);
        }
      };

      const pRec = cachedFetchJson<any>("/api/student/recommended?limit=24", {
        staleTimeMs: 45_000,
        ttlMs: 10 * 60 * 1000,
      })
        .then((res) => {
          if (!mounted) return;
          if (res.ok && res.data) {
            const items = mapRecommended(res.data);
            setRecommendedJobs(items);
            if (items[0]?.id) firstRecId = items[0].id;
          }
        })
        .catch(() => {})
        .finally(() => {
          recDone = true;
          maybeAutoSelect();
        });

      const pSaved = cachedFetchJson<any>("/api/student/saved", {
        staleTimeMs: 30_000,
        ttlMs: 10 * 60 * 1000,
      })
        .then((res) => {
          if (!mounted) return;
          if (res.ok && res.data) {
            const items: SelectableJob[] = (res.data.saved || [])
              .map((entry: any) => entry.opportunity)
              .filter(Boolean)
              .map((opp: any) => ({
                id: opp.id,
                title: opp.title,
                org: opp.org || opp.employer || "Company",
                location: opp.location,
                sourceTab: "saved" as const,
              }));
            setSavedJobs(items);
            if (items[0]?.id) firstSavedId = items[0].id;
          }
        })
        .catch(() => {})
        .finally(() => {
          savedDone = true;
          maybeAutoSelect();
        });

      const pExp = cachedFetchJson<any>("/api/opportunities?page=1&limit=20", {
        staleTimeMs: 45_000,
        ttlMs: 10 * 60 * 1000,
      })
        .then((res) => {
          if (!mounted) return;
          if (res.ok && res.data) {
            const items: SelectableJob[] = (res.data.opportunities || []).map((opp: any) => ({
              id: opp.id,
              title: opp.title,
              org: opp.org || opp.employer || "Company",
              location: opp.location,
              sourceTab: "explore" as const,
            }));
            setExploreJobs(items);
            if (items[0]?.id) firstExpId = items[0].id;
          }
        })
        .catch(() => {})
        .finally(() => {
          maybeAutoSelect();
        });

      try {
        await Promise.allSettled([pRec, pSaved, pExp]);
        if (mounted) {
          jobsLoadedRef.current = true;
        }
      } finally {
        if (mounted) setJobsLoading(false);
      }
    };

    loadJobs();
    return () => {
      mounted = false;
    };
  }, [preselectedId, loadPrepKit]);

  React.useEffect(() => {
    if (preselectedId) {
      autoSelectedRef.current = true;
      loadPrepKit(preselectedId);
    }
  }, [preselectedId, loadPrepKit]);

  const handleSelectRole = (jobId: string) => {
    setPickerOpen(false);
    router.replace(`/student/interview-prep?opportunityId=${encodeURIComponent(jobId)}`);
    loadPrepKit(jobId);
  };

  const handleEvaluateAnswer = async (q: InterviewQuestionItem) => {
    const userAnswer = (answers[q.id] || "").trim();
    if (userAnswer.length < 10) {
      setEvalErrors((prev) => ({
        ...prev,
        [q.id]: "Please write at least a couple of sentences (10+ characters) before evaluating.",
      }));
      return;
    }

    setEvaluatingId(q.id);
    setEvalErrors((prev) => {
      const next = { ...prev };
      delete next[q.id];
      return next;
    });

    try {
      const res = await fetch("/api/student/interview-prep", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          opportunityId: selectedJobId,
          question: q.question,
          category: q.category,
          userAnswer,
          whyAsked: q.whyAsked,
          talkingPoints: q.talkingPoints,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setEvalErrors((prev) => ({
          ...prev,
          [q.id]: data?.error || "Could not evaluate your answer.",
        }));
        return;
      }
      setEvaluations((prev) => {
        const next = { ...prev, [q.id]: data.evaluation };
        evaluationsRef.current = next;
        persistPracticeState(selectedJobId, answersRef.current, next);
        return next;
      });
    } catch {
      setEvalErrors((prev) => ({
        ...prev,
        [q.id]: "Network error while evaluating your answer. Please try again.",
      }));
    } finally {
      setEvaluatingId(null);
    }
  };

  const handleLoadMoreQuestions = async () => {
    if (!selectedJobId || !prepKit || loadingMore) return;
    setLoadingMore(true);
    try {
      const existing = prepKit.questions.map((q) => q.question).slice(0, 12).join("||");
      const url = `/api/student/interview-prep?opportunityId=${encodeURIComponent(selectedJobId)}&more=1&exclude=${encodeURIComponent(existing)}`;
      const res = await fetch(url, { cache: "no-store" });
      const data = await res.json();
      if (res.ok && data?.success && data.prepKit?.questions?.length > 0) {
        const existingNorm = new Set(prepKit.questions.map((q) => q.question.trim().toLowerCase()));
        const additions = (data.prepKit.questions as InterviewQuestionItem[]).filter(
          (q) => !existingNorm.has(q.question.trim().toLowerCase())
        );
        if (additions.length > 0) {
          const updatedKit: InterviewPrepKit = {
            ...prepKit,
            poweredBy: data.prepKit.poweredBy === "groq" ? "groq" : prepKit.poweredBy,
            questions: [...prepKit.questions, ...additions],
          };
          setPrepKit(updatedKit);
          setCachedJsonSnapshot(
            `/api/student/interview-prep?opportunityId=${encodeURIComponent(selectedJobId)}`,
            {
              success: true,
              opportunity: { id: selectedJobId, title: prepKit.title, org: prepKit.employer },
              prepKit: updatedKit,
            },
            10 * 60 * 1000
          );
        }
      }
    } catch {
      // keep existing questions silently on transient error
    } finally {
      setLoadingMore(false);
    }
  };

  const handleInsertScaffold = (q: InterviewQuestionItem) => {
    const template =
      q.category === "behavioral"
        ? "Situation: \nTask: \nAction (what I specifically did): \nResult (measurable outcome): "
        : "1. Core design & assumptions: \n2. Trade-off considered: \n3. Edge cases & testing: ";
    setAnswers((prev) => {
      const next = { ...prev, [q.id]: template };
      answersRef.current = next;
      persistPracticeState(selectedJobId, next, evaluationsRef.current);
      return next;
    });
  };

  const handleCopyModelAnswer = async (qId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedAnswerId(qId);
      setTimeout(() => setCopiedAnswerId((curr) => (curr === qId ? null : curr)), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleResetPractice = () => {
    answersRef.current = {};
    evaluationsRef.current = {};
    setAnswers({});
    setEvaluations({});
    persistPracticeState(selectedJobId, {}, {});
  };

  const practicedStats = React.useMemo(() => {
    const qs = prepKit?.questions || [];
    const evalList = Object.values(evaluations);
    const practicedCount = qs.filter(
      (q) => Boolean(evaluations[q.id]) || (answers[q.id] || "").trim().length >= 20
    ).length;
    const avgScore =
      evalList.length > 0
        ? Math.round((evalList.reduce((acc, e) => acc + e.score, 0) / evalList.length) * 10) / 10
        : null;
    return { practicedCount, total: qs.length, avgScore, evaluatedCount: evalList.length };
  }, [prepKit, evaluations, answers]);

  const filteredQuestions = React.useMemo(() => {
    if (!prepKit) return [];
    if (categoryFilter === "all") return prepKit.questions;
    if (categoryFilter === "unpracticed") {
      return prepKit.questions.filter((q) => !evaluations[q.id]);
    }
    return prepKit.questions.filter((q) => q.category === categoryFilter);
  }, [prepKit, categoryFilter, evaluations]);

  const categoryLabel = (cat: QuestionCategory) => {
    if (cat === "technical") return "Technical";
    if (cat === "project_deep_dive") return "Project Deep-Dive";
    return "Behavioral";
  };

  const difficultyBadgeClass = (diff: InterviewQuestionItem["difficulty"]) => {
    if (diff === "hard") return "bg-danger/10 text-danger border-danger/25";
    if (diff === "easy") return "bg-[#EAF3E2] text-[#173D32] border-[#C8DDB8]";
    return "bg-[#FAFAF5] text-[#173D32] border-[#DCEAD2]";
  };

  return (
    <div className="space-y-8 pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="font-heading text-2xl sm:text-3xl font-extrabold tracking-tight text-[#173D32]">
            Role-Specific Interview Prep
          </h1>
          <p className="text-xs sm:text-sm text-[#173D32]/75 max-w-2xl">
            Practice likely technical, project deep-dive, and behavioral questions tailored to a specific job and get instant AI feedback on your answers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {selectedJobId && (
            <Link href={`/student/skill-gap?opportunityId=${encodeURIComponent(selectedJobId)}`}>
              <PillButton variant="secondary" size="sm">
                <Target className="size-3.5 mr-1.5 text-[#4E8C2B]" />
                Skill Gap Analysis
              </PillButton>
            </Link>
          )}
        </div>
      </div>

      {/* Quick Role Switcher Bar + Modal */}
      <TargetRoleSwitcher
        selectedJobId={selectedJobId}
        recommendedJobs={recommendedJobs}
        savedJobs={savedJobs}
        exploreJobs={exploreJobs}
        jobsLoading={jobsLoading}
        pickerOpen={pickerOpen}
        onPickerOpenChange={setPickerOpen}
        onSelectRole={handleSelectRole}
        onPrefetchRole={(id) =>
          prefetchJson(
            `/api/student/interview-prep?opportunityId=${encodeURIComponent(id)}&mode=fast`,
            45_000
          )
        }
        modalTitle="Select Target Role for Interview Prep"
        modalSubtitle="Choose any opportunity from Recommended, Saved, or Explore."
      />

      {/* Main Content */}
      {loadingPrep || (jobsLoading && !prepKit && !prepError) ? (
        <div className="bg-white border border-[#DCEAD2] rounded-3xl p-8 space-y-6 shadow-xs">
          <div className="flex items-center gap-3 text-sm font-medium text-[#173D32]/75">
            <RefreshCw className="size-5 animate-spin text-[#4E8C2B]" />
            <span>Generating role-specific interview questions from your profile &amp; job description...</span>
          </div>
          <div className="animate-pulse space-y-4">
            <div className="h-28 rounded-2xl bg-[#FAFAF5] border border-[#DCEAD2]" />
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-44 rounded-3xl bg-[#FAFAF5] border border-[#DCEAD2]" />
            ))}
          </div>
        </div>
      ) : prepError ? (
        <div className="bg-white border border-[#DCEAD2] rounded-3xl p-10 text-center space-y-4 shadow-xs">
          <AlertCircle className="size-10 text-danger mx-auto" />
          <h3 className="font-heading font-bold text-lg text-[#173D32]">
            Interview Prep Unavailable
          </h3>
          <p className="text-xs text-[#173D32]/75 max-w-md mx-auto">{prepError}</p>
          <div className="flex justify-center gap-3">
            {selectedJobId && (
              <PillButton variant="primary" size="sm" onClick={() => loadPrepKit(selectedJobId)}>
                Retry
              </PillButton>
            )}
            <PillButton variant="secondary" size="sm" onClick={() => setPickerOpen(true)}>
              Choose Another Role
            </PillButton>
          </div>
        </div>
      ) : !prepKit ? (
        <div className="bg-white border border-[#DCEAD2] rounded-3xl p-12 text-center space-y-4 shadow-xs">
          <div className="size-14 rounded-2xl bg-[#EAF3E2] border border-[#C8DDB8] flex items-center justify-center mx-auto">
            <MessageSquare className="size-7 text-[#4E8C2B]" />
          </div>
          <h3 className="font-heading font-bold text-lg text-[#173D32]">
            Select a Role to Start Practicing
          </h3>
          <p className="text-xs sm:text-sm text-[#173D32]/75 max-w-md mx-auto">
            Choose any opportunity from your Recommended, Saved, or Explore lists to generate tailored interview questions.
          </p>
          <div>
            <PillButton variant="primary" size="sm" onClick={() => setPickerOpen(true)}>
              Select Target Role
            </PillButton>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Role Summary & Focus Topics */}
          <div className="bg-white border border-[#DCEAD2] rounded-3xl p-6 space-y-4 shadow-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-0.5 rounded-full bg-[#FAFAF5] border border-[#DCEAD2] text-[11px] font-semibold text-[#173D32]">
                    {prepKit.employer}
                  </span>
                  {prepKit.poweredBy === "groq" ? (
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-[#EAF3E2] text-[#173D32] border border-[#C8DDB8] text-[10px] font-semibold">
                      <Sparkles className="size-3 mr-1 text-[#4E8C2B]" />
                      Groq AI Tailored
                    </span>
                  ) : enhancingAi ? (
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-[#FAFAF5] text-[#173D32]/75 border border-[#DCEAD2] text-[10px] font-medium">
                      <RefreshCw className="size-3 mr-1 animate-spin text-[#4E8C2B]" />
                      Personalizing AI questions...
                    </span>
                  ) : null}
                  <Link
                    href={`/opportunities/${prepKit.opportunityId}`}
                    className="text-[11px] font-semibold text-[#4E8C2B] hover:text-[#173D32] hover:underline inline-flex items-center gap-1"
                  >
                    View Job Details
                    <ExternalLink className="size-3" />
                  </Link>
                </div>
                <h2 className="font-heading text-xl sm:text-2xl font-extrabold text-[#173D32]">
                  {prepKit.title}
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-[#173D32]/80 font-semibold px-3 py-1 rounded-full bg-[#FAFAF5] border border-[#DCEAD2]">
                  {practicedStats.practicedCount} / {practicedStats.total} practiced
                </span>
                {practicedStats.avgScore !== null && (
                  <span className="text-xs font-bold px-3 py-1 rounded-full bg-[#EAF3E2] text-[#173D32] border border-[#C8DDB8]">
                    Avg Score: {practicedStats.avgScore} / 10
                  </span>
                )}
                {practicedStats.practicedCount > 0 && (
                  <button
                    type="button"
                    onClick={handleResetPractice}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#173D32]/65 hover:text-[#173D32] cursor-pointer px-2 py-1"
                    title="Clear saved practice answers for this role"
                  >
                    <RotateCcw className="size-3" />
                    Reset
                  </button>
                )}
              </div>
            </div>

            {pendingAiKit && (
              <div className="p-3 rounded-2xl bg-[#EAF3E2] border border-[#A3D977] flex flex-wrap items-center justify-between gap-2 text-xs text-[#173D32]">
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  <Sparkles className="size-3.5 text-[#4E8C2B]" />
                  Deep AI-personalized questions for {prepKit.title} are ready.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setPrepKit(pendingAiKit);
                    setPendingAiKit(null);
                  }}
                  className="px-3 py-1 rounded-full bg-[#173D32] text-white text-[11px] font-bold hover:opacity-90 cursor-pointer"
                >
                  Switch to AI Questions
                </button>
              </div>
            )}

            {prepKit.focusTopics.length > 0 && (
              <div className="space-y-2 pt-3 border-t border-[#DCEAD2]">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#173D32]/70">
                  Key Topics to Revise
                </span>
                <div className="flex flex-wrap gap-2">
                  {prepKit.focusTopics.map((topic, idx) => (
                    <span
                      key={idx}
                      className="px-3 py-1 rounded-full bg-[#EAF3E2] border border-[#C8DDB8] text-xs font-medium text-[#173D32]"
                    >
                      {topic}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Category Filter Tabs */}
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: "all", label: `All (${prepKit.questions.length})` },
                {
                  id: "unpracticed",
                  label: `Unpracticed (${prepKit.questions.filter((q) => !evaluations[q.id]).length})`,
                },
                {
                  id: "technical",
                  label: `Technical (${prepKit.questions.filter((q) => q.category === "technical").length})`,
                },
                {
                  id: "project_deep_dive",
                  label: `Project Deep-Dive (${prepKit.questions.filter((q) => q.category === "project_deep_dive").length})`,
                },
                {
                  id: "behavioral",
                  label: `Behavioral (${prepKit.questions.filter((q) => q.category === "behavioral").length})`,
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategoryFilter(tab.id)}
                className={cn(
                  "px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer",
                  categoryFilter === tab.id
                    ? "bg-[#173D32] text-white shadow-xs"
                    : "bg-white border border-[#DCEAD2] text-[#173D32]/75 hover:text-[#173D32] hover:bg-[#EAF3E2]/60"
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Question Cards */}
          <div className="space-y-5">
            {filteredQuestions.map((q, idx) => {
              const hintsOpen = Boolean(revealedHints[q.id]);
              const evalResult = evaluations[q.id];
              const evalError = evalErrors[q.id];
              const isEvaluating = evaluatingId === q.id;

              return (
                <div
                  key={q.id}
                  className="bg-white border border-[#DCEAD2] rounded-3xl p-6 space-y-4 shadow-xs"
                >
                  {/* Question Header */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-[#173D32]/65">
                          Q{idx + 1}
                        </span>
                        <span className="px-2.5 py-0.5 rounded-full bg-[#FAFAF5] border border-[#DCEAD2] text-[10px] font-semibold text-[#173D32]">
                          {categoryLabel(q.category)}
                        </span>
                        <span
                          className={cn(
                            "px-2.5 py-0.5 rounded-full border text-[10px] font-semibold capitalize",
                            difficultyBadgeClass(q.difficulty)
                          )}
                        >
                          {q.difficulty}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          setRevealedHints((prev) => ({ ...prev, [q.id]: !prev[q.id] }))
                        }
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#4E8C2B] hover:text-[#173D32] hover:underline cursor-pointer"
                      >
                        <Lightbulb className="size-3.5" />
                        <span>{hintsOpen ? "Hide Hints & Outline" : "Show Hints & Outline"}</span>
                        {hintsOpen ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                      </button>
                    </div>

                    <h3 className="font-heading text-base sm:text-lg font-bold text-[#173D32] leading-snug">
                      {q.question}
                    </h3>
                    <p className="text-xs text-[#173D32]/75">
                      <strong className="text-[#173D32]">What they&apos;re testing:</strong> {q.whyAsked}
                    </p>
                  </div>

                  {/* Collapsible Hints & Sample Outline */}
                  {hintsOpen && (
                    <div className="p-4 rounded-2xl bg-[#FAFAF5] border border-[#DCEAD2] space-y-3 text-xs">
                      {q.talkingPoints.length > 0 && (
                        <div className="space-y-1.5">
                          <span className="font-bold text-[#173D32] uppercase tracking-wider text-[10px]">
                            Talking Points
                          </span>
                          <ul className="space-y-1 text-[#173D32]/75">
                            {q.talkingPoints.map((tp, i) => (
                              <li key={i} className="flex items-start gap-2">
                                <CheckCircle2 className="size-3.5 text-[#4E8C2B] shrink-0 mt-0.5" />
                                <span>{tp}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      <div className="space-y-1 pt-2 border-t border-[#DCEAD2]">
                        <span className="font-bold text-[#173D32] uppercase tracking-wider text-[10px]">
                          Strong Answer Outline
                        </span>
                        <p className="text-[#173D32]/75 leading-relaxed">{q.sampleOutline}</p>
                      </div>
                    </div>
                  )}

                  {/* Practice Answer Input */}
                  <div className="space-y-2.5 pt-2 border-t border-[#DCEAD2]">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[11px] font-bold uppercase tracking-wider text-[#173D32]/70 block">
                        Practice Your Answer
                      </label>
                      {!(answers[q.id] || "").trim() && (
                        <button
                          type="button"
                          onClick={() => handleInsertScaffold(q)}
                          className="text-[11px] font-semibold text-[#4E8C2B] hover:text-[#173D32] hover:underline cursor-pointer"
                        >
                          {q.category === "behavioral" ? "+ Insert STAR Outline" : "+ Insert Structure Hint"}
                        </button>
                      )}
                    </div>
                    <textarea
                      value={answers[q.id] || ""}
                      onChange={(e) => {
                        const val = e.target.value;
                        setAnswers((prev) => {
                          const next = { ...prev, [q.id]: val };
                          answersRef.current = next;
                          persistPracticeState(selectedJobId, next, evaluationsRef.current);
                          return next;
                        });
                      }}
                      placeholder="Draft your answer here as you would say it in the interview..."
                      rows={3}
                      className="w-full p-3.5 rounded-2xl border border-[#DCEAD2] bg-[#FAFAF5] text-xs sm:text-sm text-[#173D32] placeholder:text-[#173D32]/45 focus:outline-none focus:ring-2 focus:ring-[#A3D977] focus:border-[#4E8C2B] resize-y"
                    />
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[11px] text-[#173D32]/65">
                        {(answers[q.id] || "").trim().split(/\s+/).filter(Boolean).length} words
                      </span>
                      <PillButton
                        variant="primary"
                        size="sm"
                        disabled={isEvaluating}
                        onClick={() => handleEvaluateAnswer(q)}
                        icon={
                          isEvaluating ? (
                            <RefreshCw className="size-3.5 animate-spin" />
                          ) : (
                            <Send className="size-3.5" />
                          )
                        }
                      >
                        {isEvaluating ? "Evaluating..." : "Get AI Feedback"}
                      </PillButton>
                    </div>

                    {evalError && (
                      <div className="p-3 rounded-xl bg-danger/10 border border-danger/30 text-xs text-danger">
                        {evalError}
                      </div>
                    )}

                    {/* Detailed AI Answer Feedback */}
                    {evalResult && (
                      <div className="p-5 rounded-2xl bg-[#EAF3E2]/65 border border-[#C8DDB8] space-y-4 mt-2">
                        {/* Header & Overall Score */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-[#173D32]">
                            <Award className="size-4 text-[#4E8C2B]" />
                            <span>Detailed Interview Coaching Feedback</span>
                            {evalResult.poweredBy === "groq" ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-white border border-[#C8DDB8] text-[10px] font-semibold text-[#173D32]">
                                <Sparkles className="size-2.5 mr-1 text-[#4E8C2B]" />
                                Groq AI Coach
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#FAFAF5] border border-[#DCEAD2] text-[10px] font-medium text-[#173D32]/70">
                                Structured Rubric
                              </span>
                            )}
                          </div>
                          <span
                            className={cn(
                              "px-3 py-0.5 rounded-full text-xs font-bold",
                              evalResult.score >= 7
                                ? "bg-[#173D32] text-[#A3D977]"
                                : evalResult.score >= 4
                                ? "bg-[#173D32] text-white"
                                : "bg-danger text-white"
                            )}
                          >
                            Score: {evalResult.score} / 10
                          </span>
                        </div>

                        {/* Coach Verdict */}
                        {evalResult.verdict && (
                          <div className="p-3.5 rounded-xl bg-white/90 border border-[#C8DDB8] text-xs text-[#173D32] leading-relaxed">
                            <strong className="font-semibold">Coach Verdict: </strong>
                            {evalResult.verdict}
                          </div>
                        )}

                        {/* 3-Dimension Rubric Breakdown */}
                        {evalResult.rubric && (
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            {[
                              { label: "Clarity & Structure", score: evalResult.rubric.clarity },
                              { label: "Technical / Role Depth", score: evalResult.rubric.technicalDepth },
                              { label: "Specificity & Impact", score: evalResult.rubric.specificity },
                            ].map((dim) => (
                              <div
                                key={dim.label}
                                className="p-3 rounded-xl bg-white border border-[#DCEAD2] space-y-1.5"
                              >
                                <div className="flex items-center justify-between text-[11px] font-semibold text-[#173D32]">
                                  <span>{dim.label}</span>
                                  <span className="font-bold">{dim.score}/10</span>
                                </div>
                                <div className="h-1.5 w-full rounded-full bg-[#EAF3E2] overflow-hidden">
                                  <div
                                    className={cn(
                                      "h-full rounded-full transition-all",
                                      dim.score >= 7
                                        ? "bg-[#4E8C2B]"
                                        : dim.score >= 4
                                        ? "bg-[#173D32]"
                                        : "bg-danger"
                                    )}
                                    style={{ width: `${Math.min(100, Math.max(10, dim.score * 10))}%` }}
                                  />
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {/* Strengths, Missing Key Points & Actionable Improvements */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                          <div className="p-3.5 rounded-xl bg-white/80 border border-[#DCEAD2] space-y-1.5">
                            <span className="font-bold text-[#173D32] uppercase tracking-wider text-[10px]">
                              What Worked Well
                            </span>
                            {evalResult.strengths.length > 0 ? (
                              <ul className="space-y-1 text-[#173D32]/85">
                                {evalResult.strengths.map((s, i) => (
                                  <li key={i} className="flex items-start gap-1.5">
                                    <CheckCircle2 className="size-3.5 text-[#4E8C2B] shrink-0 mt-0.5" />
                                    <span>{s}</span>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="text-[11px] text-[#173D32]/65 italic">
                                No answer substance demonstrated yet—review the missed key points and model answer below before re-trying.
                              </p>
                            )}
                          </div>

                          <div className="p-3.5 rounded-xl bg-white/80 border border-[#DCEAD2] space-y-1.5">
                            <span className="font-bold text-[#173D32] uppercase tracking-wider text-[10px]">
                              How to Improve
                            </span>
                            <ul className="space-y-1 text-[#173D32]/85">
                              {evalResult.improvements.map((imp, i) => (
                                <li key={i} className="flex items-start gap-1.5">
                                  <AlertTriangle className="size-3.5 text-[#173D32] shrink-0 mt-0.5" />
                                  <span>{imp}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        </div>

                        {evalResult.missingPoints && evalResult.missingPoints.length > 0 && (
                          <div className="p-3.5 rounded-xl bg-white/80 border border-[#DCEAD2] space-y-1.5 text-xs">
                            <span className="font-bold text-[#173D32] uppercase tracking-wider text-[10px] block">
                              Key Concepts / Details Missing From Your Answer
                            </span>
                            <ul className="space-y-1 text-[#173D32]/85">
                              {evalResult.missingPoints.map((mp, i) => (
                                <li key={i} className="flex items-start gap-1.5">
                                  <Target className="size-3.5 text-[#4E8C2B] shrink-0 mt-0.5" />
                                  <span>{mp}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {/* Personalized Model Interview Answer */}
                        <div className="p-4 rounded-xl bg-white border border-[#C8DDB8] space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-[#173D32] uppercase tracking-wider text-[10px]">
                              Strong Model Answer Example (Personalized to Your Profile)
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopyModelAnswer(q.id, evalResult.improvedAnswer)}
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#4E8C2B] hover:text-[#173D32] cursor-pointer"
                            >
                              {copiedAnswerId === q.id ? (
                                <>
                                  <Check className="size-3" />
                                  Copied
                                </>
                              ) : (
                                <>
                                  <Copy className="size-3" />
                                  Copy
                                </>
                              )}
                            </button>
                          </div>
                          <FormattedAnswer text={evalResult.improvedAnswer} />
                        </div>

                        {/* Likely Follow-Up Question */}
                        {evalResult.followUpQuestion && (
                          <div className="p-3.5 rounded-xl bg-[#FAFAF5] border border-[#DCEAD2] text-xs text-[#173D32] flex items-start gap-2">
                            <MessageSquare className="size-3.5 text-[#4E8C2B] shrink-0 mt-0.5" />
                            <div>
                              <span className="font-bold">Likely Follow-Up Question: </span>
                              <span className="text-[#173D32]/85">{evalResult.followUpQuestion}</span>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex justify-center pt-2">
            <PillButton
              variant="secondary"
              size="sm"
              disabled={loadingMore}
              onClick={handleLoadMoreQuestions}
              icon={
                loadingMore ? (
                  <RefreshCw className="size-3.5 animate-spin" />
                ) : (
                  <Plus className="size-3.5" />
                )
              }
            >
              {loadingMore ? "Generating more questions..." : "Generate 6 More Tailored Questions"}
            </PillButton>
          </div>
        </div>
      )}
    </div>
  );
}

export default function InterviewPrepPage() {
  return (
    <React.Suspense
      fallback={
        <div className="space-y-6 animate-pulse">
          <div className="h-9 w-64 bg-[#EAF3E2] rounded-xl" />
          <div className="h-32 bg-[#FAFAF5] border border-[#DCEAD2] rounded-3xl" />
          <div className="h-44 bg-[#FAFAF5] border border-[#DCEAD2] rounded-3xl" />
        </div>
      }
    >
      <InterviewPrepContent />
    </React.Suspense>
  );
}
