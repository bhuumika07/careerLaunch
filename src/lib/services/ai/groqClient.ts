import Groq from "groq-sdk";

interface SharedGroqState {
  clients?: Map<string, Groq>;
  workingModel?: string | null;
  deadModels?: Set<string>;
}

const globalForGroq = globalThis as unknown as {
  __clGroqShared?: SharedGroqState;
};

function getSharedState(): Required<SharedGroqState> {
  if (!globalForGroq.__clGroqShared) {
    globalForGroq.__clGroqShared = {
      clients: new Map<string, Groq>(),
      workingModel: null,
      deadModels: new Set<string>(),
    };
  }
  const state = globalForGroq.__clGroqShared;
  if (!state.clients) state.clients = new Map<string, Groq>();
  if (!state.deadModels) state.deadModels = new Set<string>();
  if (state.workingModel === undefined) state.workingModel = null;
  return state as Required<SharedGroqState>;
}

export function getSharedGroqClient(apiKey: string): Groq {
  const state = getSharedState();
  const existing = state.clients.get(apiKey);
  if (existing) return existing;

  const instance = new Groq({
    apiKey,
    timeout: 10_000,
    maxRetries: 0,
  });
  state.clients.set(apiKey, instance);
  return instance;
}

export function getCandidateGroqModels(): string[] {
  const state = getSharedState();
  const candidates = [
    state.workingModel,
    process.env.GROQ_MODEL,
    "openai/gpt-oss-20b",
    "qwen/qwen3.8-27b",
    "openai/gpt-oss-120b",
  ].filter((m): m is string => Boolean(m && m.trim() && !state.deadModels.has(m.trim())));

  return Array.from(new Set(candidates));
}

export interface CallGroqJsonOptions {
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: "low" | "medium" | "high";
}

/**
 * Shared low-latency JSON completion helper across AI features:
 * - Reuses warm Groq HTTP client (10s timeout, fail-fast without retry backoff stalls)
 * - Memorizes dead/404 models globally so every caller skips them after the first miss
 * - Applies `reasoning_effort: "low"` for `openai/gpt-oss*` models to avoid multi-second reasoning overhead
 */
export async function callSharedGroqJson(
  systemPrompt: string,
  userPrompt: string,
  options: CallGroqJsonOptions = {}
): Promise<string | null> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey || apiKey === "gsk_your_groq_api_key_here") {
    return null;
  }

  const groq = getSharedGroqClient(apiKey);
  const state = getSharedState();
  let lastErr: unknown = null;

  for (const candidateModel of getCandidateGroqModels()) {
    try {
      const payload: Record<string, unknown> = {
        model: candidateModel,
        temperature: options.temperature ?? 0.2,
        max_tokens: options.maxTokens ?? 1800,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      };

      if (candidateModel.startsWith("openai/gpt-oss")) {
        payload.reasoning_effort = options.reasoningEffort ?? "low";
      }

      const completion = await groq.chat.completions.create(payload as any);
      state.workingModel = candidateModel;
      return completion.choices[0]?.message?.content || null;
    } catch (err: any) {
      lastErr = err;
      const msg = String(err?.message || "");
      if (
        err?.status === 404 ||
        msg.includes("model_not_found") ||
        msg.includes("does not exist") ||
        msg.includes("decommissioned")
      ) {
        state.deadModels.add(candidateModel);
        if (state.workingModel === candidateModel) state.workingModel = null;
        continue;
      }
      if (err?.status === 429 || err?.status === 400) {
        continue;
      }
      throw err;
    }
  }

  if (lastErr) {
    throw lastErr;
  }
  return null;
}
