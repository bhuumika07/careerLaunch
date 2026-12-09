import { prisma } from "@/lib/prisma";
import { readDb } from "@/lib/db";
import { getCachedValue, setCachedValue } from "@/lib/cache/serverCache";

export interface StoredResumePayload {
  fileName: string;
  fileSize?: number;
  mimeType?: string;
  uploadedAt?: string;
  dataUrl: string;
}

export interface ExtractedResumeText {
  text: string;
  wordCount: number;
  extractor: "pdf" | "docx" | "text";
}

const RESUME_TEXT_TTL_MS = 30 * 60 * 1000;

function detectExtractor(fileName?: string, mimeType?: string): "pdf" | "docx" | "text" {
  const lowerName = (fileName || "").toLowerCase();
  const lowerMime = (mimeType || "").toLowerCase();
  if (lowerMime.includes("pdf") || lowerName.endsWith(".pdf")) return "pdf";
  if (
    lowerMime.includes("wordprocessingml") ||
    lowerMime.includes("msword") ||
    lowerName.endsWith(".docx")
  ) {
    return "docx";
  }
  return "text";
}

export interface LoadedResumeTextResult {
  resumeMeta: StoredResumePayload;
  extracted: ExtractedResumeText;
}

/**
 * Fast cached loader returning the student's active resume metadata + extracted plain text.
 * Checks globalThis cache first, then PostgreSQL extractedText (without downloading parsedData.dataUrl),
 * and only parses base64 PDF/DOCX once before persisting extractedText back to ResumeVersion.
 */
export async function loadStudentResumeText(userId: string): Promise<LoadedResumeTextResult | null> {
  const isRealPrisma = typeof (prisma as any)?.$disconnect === "function";
  if (isRealPrisma) {
    const cached = getCachedValue<LoadedResumeTextResult>("resume_text", userId);
    if (cached) return cached;
  }

  try {
    const activeVer = await prisma.resumeVersion.findFirst({
      where: {
        resume: { studentId: userId },
        isActive: true,
      },
      orderBy: [{ uploadedAt: "desc" }, { versionNumber: "desc" }],
      select: {
        id: true,
        originalFileName: true,
        fileSize: true,
        mimeType: true,
        uploadedAt: true,
        extractedText: true,
      },
    });
    if (activeVer) {
      const meta: StoredResumePayload = {
        fileName: activeVer.originalFileName,
        fileSize: activeVer.fileSize,
        mimeType: activeVer.mimeType,
        uploadedAt: activeVer.uploadedAt?.toISOString?.() || undefined,
        dataUrl: "",
      };

      const savedText = (activeVer.extractedText || "").trim();
      const savedWordCount = savedText ? savedText.split(/\s+/).filter(Boolean).length : 0;
      if (savedWordCount >= 15) {
        const result: LoadedResumeTextResult = {
          resumeMeta: meta,
          extracted: {
            text: savedText,
            wordCount: savedWordCount,
            extractor: detectExtractor(activeVer.originalFileName, activeVer.mimeType),
          },
        };
        if (isRealPrisma) setCachedValue("resume_text", userId, result, RESUME_TEXT_TTL_MS);
        return result;
      }

      // Need one-time extraction from parsedData.dataUrl
      const verWithData = await prisma.resumeVersion
        .findUnique({
          where: { id: activeVer.id },
          select: { parsedData: true },
        })
        .catch(() => null);
      const parsedObj = (verWithData?.parsedData as Record<string, unknown> | null) || null;
      const dataUrl = typeof parsedObj?.dataUrl === "string" ? parsedObj.dataUrl : "";
      if (dataUrl) {
        meta.dataUrl = dataUrl;
        const extracted = await extractTextFromResumePayload(meta);
        if (extracted.wordCount >= 15 && isRealPrisma) {
          prisma.resumeVersion
            .update({
              where: { id: activeVer.id },
              data: { extractedText: extracted.text },
            })
            .catch(() => {});
        }
        const result: LoadedResumeTextResult = {
          resumeMeta: { ...meta, dataUrl: "" },
          extracted,
        };
        if (isRealPrisma) setCachedValue("resume_text", userId, result, RESUME_TEXT_TTL_MS);
        return result;
      }
    }
  } catch {
    // Fall back to db.json below
  }

  try {
    const db = readDb();
    const legacyProfile = (db.studentProfiles || []).find((p) => p.userId === userId) as
      | { resume?: StoredResumePayload | null }
      | undefined;
    if (legacyProfile?.resume?.dataUrl) {
      const extracted = await extractTextFromResumePayload(legacyProfile.resume);
      const result: LoadedResumeTextResult = {
        resumeMeta: {
          fileName: legacyProfile.resume.fileName,
          fileSize: legacyProfile.resume.fileSize,
          mimeType: legacyProfile.resume.mimeType,
          uploadedAt: legacyProfile.resume.uploadedAt,
          dataUrl: "",
        },
        extracted,
      };
      if (isRealPrisma) setCachedValue("resume_text", userId, result, RESUME_TEXT_TTL_MS);
      return result;
    }
  } catch {
    // ignore
  }

  return null;
}

/**
 * Loads the student's active uploaded resume payload from Prisma (or db.json fallback).
 */
export async function loadStudentResume(userId: string): Promise<StoredResumePayload | null> {
  try {
    const activeVer = await prisma.resumeVersion.findFirst({
      where: {
        resume: { studentId: userId },
        isActive: true,
      },
      orderBy: [{ uploadedAt: "desc" }, { versionNumber: "desc" }],
    });

    const parsedObj = (activeVer?.parsedData as Record<string, unknown> | null) || null;
    const dataUrl = typeof parsedObj?.dataUrl === "string" ? parsedObj.dataUrl : "";
    if (activeVer && dataUrl) {
      return {
        fileName: activeVer.originalFileName,
        fileSize: activeVer.fileSize,
        mimeType: activeVer.mimeType,
        uploadedAt: activeVer.uploadedAt?.toISOString?.() || undefined,
        dataUrl,
      };
    }
  } catch {
    // Fall back to db.json below
  }

  try {
    const db = readDb();
    const legacyProfile = (db.studentProfiles || []).find((p) => p.userId === userId) as
      | { resume?: StoredResumePayload | null }
      | undefined;
    if (legacyProfile?.resume?.dataUrl) {
      return legacyProfile.resume;
    }
  } catch {
    // ignore
  }

  return null;
}

function decodeDataUrlToBuffer(dataUrl: string): Buffer {
  const commaIdx = dataUrl.indexOf(",");
  const raw = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  return Buffer.from(raw, "base64");
}

/**
 * Extracts plain text from a base64-encoded PDF, DOCX, or text resume payload.
 */
export async function extractTextFromResumePayload(
  resume: StoredResumePayload
): Promise<ExtractedResumeText> {
  const buffer = decodeDataUrlToBuffer(resume.dataUrl);
  const lowerName = (resume.fileName || "").toLowerCase();
  const lowerMime = (resume.mimeType || "").toLowerCase();

  let rawText = "";
  let extractor: "pdf" | "docx" | "text" = "text";

  if (lowerMime.includes("pdf") || lowerName.endsWith(".pdf")) {
    extractor = "pdf";
    // Import internal parser directly to avoid pdf-parse/index.js reading ./test/data/05-versions-space.pdf in bundled runtimes
    // @ts-expect-error pdf-parse/lib/pdf-parse.js has no bundled type declarations
    const pdfMod = await import("pdf-parse/lib/pdf-parse.js");
    const pdfParse = (pdfMod as { default?: (buf: Buffer) => Promise<{ text?: string }> }).default ??
      (pdfMod as unknown as (buf: Buffer) => Promise<{ text?: string }>);
    const parsed = await pdfParse(buffer);
    rawText = parsed?.text || "";
  } else if (
    lowerMime.includes("wordprocessingml") ||
    lowerMime.includes("msword") ||
    lowerName.endsWith(".docx")
  ) {
    extractor = "docx";
    const mammothMod = await import("mammoth");
    const mammoth = mammothMod.default ?? mammothMod;
    const parsed = await mammoth.extractRawText({ buffer });
    rawText = parsed?.value || "";
  } else {
    rawText = buffer.toString("utf8");
  }

  const text = rawText.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  const wordCount = text ? text.split(/\s+/).filter(Boolean).length : 0;

  return { text, wordCount, extractor };
}
