// src/lib/services/applications/applicationTrackingService.ts
/**
 * Application Tracking & Student Actions Service (Phase 7 - Chunk 7.1 & 7.2)
 *
 * Rules & Invariants:
 * 1. State machine: SUBMITTED -> UNDER_REVIEW -> INTERVIEWING -> OFFERED / REJECTED / WITHDRAWN.
 * 2. Invariant: Duplicate applications to the same opportunity by the same student are strictly rejected.
 * 3. Invariant: Opportunity must be ACTIVE to accept new applications.
 * 4. Invariant: Never delete application data. Withdrawing transitions status to WITHDRAWN with an audit entry.
 * 5. Invariant: Strict student ownership isolation. Students can only access their own applications.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";

export type ApplicationLifecycleStatus =
  | "SUBMITTED"
  | "UNDER_REVIEW"
  | "INTERVIEWING"
  | "OFFERED"
  | "REJECTED"
  | "WITHDRAWN";

export interface ApplicationHistoryEntry {
  status: ApplicationLifecycleStatus;
  timestamp: string;
  note: string;
}

export interface ApplicationOpportunitySnapshot {
  id: string;
  title: string;
  employer: string;
  location: string;
  workplaceType: string | null;
  status: string;
  applicationUrl: string;
  deadline: string | null;
}

export interface ApplicationDto {
  id: string;
  studentId: string;
  opportunityId: string;
  status: ApplicationLifecycleStatus;
  appliedAt: string;
  updatedAt: string;
  coverNote: string | null;
  followUpDate?: string | null;
  isExternal?: boolean;
  resumeId: string | null;
  history: ApplicationHistoryEntry[];
  opportunity?: ApplicationOpportunitySnapshot;
}

const ALLOWED_TRANSITIONS: Record<ApplicationLifecycleStatus, ApplicationLifecycleStatus[]> = {
  SUBMITTED: ["UNDER_REVIEW", "INTERVIEWING", "OFFERED", "REJECTED", "WITHDRAWN"],
  UNDER_REVIEW: ["SUBMITTED", "INTERVIEWING", "OFFERED", "REJECTED", "WITHDRAWN"],
  INTERVIEWING: ["SUBMITTED", "UNDER_REVIEW", "OFFERED", "REJECTED", "WITHDRAWN"],
  OFFERED: ["SUBMITTED", "UNDER_REVIEW", "INTERVIEWING", "REJECTED", "WITHDRAWN"],
  REJECTED: ["SUBMITTED", "UNDER_REVIEW", "INTERVIEWING"],
  WITHDRAWN: ["SUBMITTED"],
};

let appsDbCache: { data: any; mtimeMs: number } | null = null;

function readDbStore(): any {
  try {
    const dbPath = path.resolve(process.cwd(), "src/data/db.json");
    if (fs.existsSync(dbPath)) {
      const mtimeMs = fs.statSync(dbPath).mtimeMs;
      if (appsDbCache && appsDbCache.mtimeMs === mtimeMs) {
        return appsDbCache.data;
      }
      const data = JSON.parse(fs.readFileSync(dbPath, "utf-8"));
      appsDbCache = { data, mtimeMs };
      return data;
    }
  } catch (err) {
    console.error("[applicationTrackingService] Failed reading db.json", err);
  }
  return {};
}

function writeDbStore(data: any): void {
  try {
    const dbPath = path.resolve(process.cwd(), "src/data/db.json");
    fs.writeFileSync(dbPath, JSON.stringify(data, null, 2), "utf-8");
  } catch (err) {
    console.error("[applicationTrackingService] Failed writing db.json", err);
  }
}

export class ApplicationTrackingService {
  private customDbStore?: any;

  constructor(customDbStore?: any) {
    this.customDbStore = customDbStore;
  }

  private getStore(): any {
    if (this.customDbStore) return this.customDbStore;
    return readDbStore();
  }

  private saveStore(data: any): void {
    if (this.customDbStore) return;
    writeDbStore(data);
  }

  /**
   * Submits a new student application for an active opportunity.
   *
   * Invariants:
   * - Opportunity must be ACTIVE.
   * - Rejects duplicate active applications.
   */
  async submitApplication(
    studentId: string,
    opportunityId: string,
    payload?: { resumeId?: string | null; coverNote?: string | null }
  ): Promise<ApplicationDto> {
    if (!studentId || !opportunityId) {
      throw new Error("studentId and opportunityId are required to submit an application.");
    }

    const db = this.getStore();
    db.applications = db.applications || [];
    db.opportunities = db.opportunities || [];

    // Find opportunity
    const opportunity = db.opportunities.find((o: any) => o.id === opportunityId);
    if (!opportunity) {
      throw new Error("Opportunity not found.");
    }

    const oppStatus = (opportunity.status || "ACTIVE").toUpperCase();
    if (oppStatus !== "ACTIVE") {
      throw new Error(`Cannot apply to opportunity with status '${oppStatus}'. Only ACTIVE listings accept applications.`);
    }

    // Check for existing active application (INVARIANT: Duplicate prevention)
    const existing = db.applications.find(
      (a: any) =>
        (a.studentId === studentId || a.userId === studentId) &&
        a.opportunityId === opportunityId &&
        a.status !== "WITHDRAWN"
    );

    if (existing) {
      throw new Error("You have already submitted an active application for this opportunity.");
    }

    const nowIso = new Date().toISOString();
    const newApp: ApplicationDto = {
      id: `app_${randomUUID().substring(0, 8)}`,
      studentId,
      opportunityId,
      status: "SUBMITTED",
      appliedAt: nowIso,
      updatedAt: nowIso,
      coverNote: payload?.coverNote || null,
      resumeId: payload?.resumeId || null,
      history: [
        {
          status: "SUBMITTED",
          timestamp: nowIso,
          note: "Application submitted by student via CareerLaunch.",
        },
      ],
      opportunity: {
        id: opportunity.id,
        title: opportunity.title,
        employer: opportunity.employer || opportunity.org || opportunity.company || "Company",
        location: opportunity.location,
        workplaceType: opportunity.workplaceType || null,
        status: opportunity.status || "ACTIVE",
        applicationUrl: opportunity.applicationUrl || opportunity.sourceUrl || "",
        deadline: opportunity.deadline || null,
      },
    };

    // Increment applicant count on opportunity
    opportunity.applicantCount = (opportunity.applicantCount || 0) + 1;

    db.applications.push(newApp);
    this.saveStore(db);

    return newApp;
  }

  /**
   * Logs an external job application (e.g., LinkedIn, company career portal) into the tracker.
   */
  async submitExternalApplication(
    studentId: string,
    payload: {
      title: string;
      employer: string;
      location?: string;
      applicationUrl?: string;
      status?: ApplicationLifecycleStatus;
      coverNote?: string | null;
      followUpDate?: string | null;
    }
  ): Promise<ApplicationDto> {
    if (!studentId || !payload.title.trim() || !payload.employer.trim()) {
      throw new Error("Role title and company name are required.");
    }

    const db = this.getStore();
    db.applications = db.applications || [];

    const nowIso = new Date().toISOString();
    const initialStatus: ApplicationLifecycleStatus = payload.status || "SUBMITTED";
    const extId = `ext_${randomUUID().substring(0, 8)}`;

    const newApp: ApplicationDto = {
      id: `app_${randomUUID().substring(0, 8)}`,
      studentId,
      opportunityId: extId,
      status: initialStatus,
      appliedAt: nowIso,
      updatedAt: nowIso,
      coverNote: payload.coverNote?.trim() || null,
      followUpDate: payload.followUpDate?.trim() || null,
      isExternal: true,
      resumeId: null,
      history: [
        {
          status: initialStatus,
          timestamp: nowIso,
          note: `Logged external application for ${payload.title.trim()} at ${payload.employer.trim()}.`,
        },
      ],
      opportunity: {
        id: extId,
        title: payload.title.trim(),
        employer: payload.employer.trim(),
        location: payload.location?.trim() || "Remote / Unspecified",
        workplaceType: null,
        status: "ACTIVE",
        applicationUrl: payload.applicationUrl?.trim() || "",
        deadline: null,
      },
    };

    db.applications.push(newApp);
    this.saveStore(db);

    return newApp;
  }

  /**
   * Retrieves all applications submitted by the student, hydrated with opportunity snapshots.
   */
  async getStudentApplications(studentId: string): Promise<ApplicationDto[]> {
    if (!studentId) return [];

    const db = this.getStore();
    const applications: any[] = db.applications || [];
    const opportunities: any[] = db.opportunities || [];

    const studentApps = applications.filter(
      (a: any) => a.studentId === studentId || a.userId === studentId
    );

    return studentApps.map((a: any) => {
      const opp = opportunities.find((o: any) => o.id === a.opportunityId);
      const snapshot: ApplicationOpportunitySnapshot | undefined = opp
        ? {
            id: opp.id,
            title: opp.title,
            employer: opp.employer || opp.org || opp.company || "Company",
            location: opp.location,
            workplaceType: opp.workplaceType || null,
            status: opp.status || "ACTIVE",
            applicationUrl: opp.applicationUrl || opp.sourceUrl || "",
            deadline: opp.deadline || null,
          }
        : a.opportunity;

      return {
        id: a.id,
        studentId: a.studentId || a.userId,
        opportunityId: a.opportunityId,
        status: (a.status as ApplicationLifecycleStatus) || "SUBMITTED",
        appliedAt: a.appliedAt || a.createdAt || new Date().toISOString(),
        updatedAt: a.updatedAt || a.appliedAt || new Date().toISOString(),
        coverNote: a.coverNote || null,
        followUpDate: a.followUpDate || null,
        isExternal: Boolean(a.isExternal),
        resumeId: a.resumeId || null,
        history: a.history || [
          {
            status: a.status || "SUBMITTED",
            timestamp: a.appliedAt || new Date().toISOString(),
            note: "Application recorded.",
          },
        ],
        opportunity: snapshot,
      };
    }).sort((a, b) => new Date(b.appliedAt).getTime() - new Date(a.appliedAt).getTime());
  }

  /**
   * Retrieves a single application by ID with ownership verification.
   */
  async getApplicationById(
    studentId: string,
    applicationId: string
  ): Promise<ApplicationDto | null> {
    const apps = await this.getStudentApplications(studentId);
    return apps.find((a) => a.id === applicationId) || null;
  }

  /**
   * Updates application status following state machine transition rules.
   */
  async updateApplicationStatus(
    studentId: string,
    applicationId: string,
    newStatus: ApplicationLifecycleStatus,
    note?: string
  ): Promise<ApplicationDto> {
    const db = this.getStore();
    db.applications = db.applications || [];

    const app = db.applications.find(
      (a: any) =>
        a.id === applicationId &&
        (a.studentId === studentId || a.userId === studentId)
    );

    if (!app) {
      throw new Error(`Application '${applicationId}' not found for authenticated student.`);
    }

    const currentStatus = (app.status as ApplicationLifecycleStatus) || "SUBMITTED";
    const allowed = ALLOWED_TRANSITIONS[currentStatus] || [];

    if (!allowed.includes(newStatus)) {
      throw new Error(
        `Invalid status transition from '${currentStatus}' to '${newStatus}'. Allowed: ${allowed.join(", ") || "None (Terminal State)"}`
      );
    }

    const nowIso = new Date().toISOString();
    app.status = newStatus;
    app.updatedAt = nowIso;
    app.history = app.history || [];
    app.history.push({
      status: newStatus,
      timestamp: nowIso,
      note: note || `Status transitioned to ${newStatus}.`,
    });

    this.saveStore(db);

    const fullApp = await this.getApplicationById(studentId, applicationId);
    return fullApp!;
  }

  /**
   * Updates notes and follow-up date on an existing application.
   */
  async updateApplicationDetails(
    studentId: string,
    applicationId: string,
    updates: { coverNote?: string | null; followUpDate?: string | null }
  ): Promise<ApplicationDto> {
    const db = this.getStore();
    db.applications = db.applications || [];

    const app = db.applications.find(
      (a: any) =>
        a.id === applicationId &&
        (a.studentId === studentId || a.userId === studentId)
    );

    if (!app) {
      throw new Error(`Application '${applicationId}' not found for authenticated student.`);
    }

    const nowIso = new Date().toISOString();
    if (updates.coverNote !== undefined) {
      app.coverNote = updates.coverNote;
    }
    if (updates.followUpDate !== undefined) {
      app.followUpDate = updates.followUpDate;
    }
    app.updatedAt = nowIso;

    this.saveStore(db);

    const fullApp = await this.getApplicationById(studentId, applicationId);
    return fullApp!;
  }

  /**
   * Withdraws a student's active application with an audit trail entry.
   *
   * Invariants:
   * - Cannot withdraw already terminal applications (WITHDRAWN, REJECTED).
   * - NEVER deletes application data!
   */
  async withdrawApplication(
    studentId: string,
    applicationId: string,
    reason?: string
  ): Promise<ApplicationDto> {
    const db = this.getStore();
    db.applications = db.applications || [];
    db.opportunities = db.opportunities || [];

    const app = db.applications.find(
      (a: any) =>
        a.id === applicationId &&
        (a.studentId === studentId || a.userId === studentId)
    );

    if (!app) {
      throw new Error("Application not found.");
    }

    const currentStatus = (app.status as ApplicationLifecycleStatus) || "SUBMITTED";
    if (currentStatus === "WITHDRAWN") {
      throw new Error("Application is already withdrawn.");
    }
    if (currentStatus === "REJECTED") {
      throw new Error("Cannot withdraw a closed or rejected application.");
    }

    const nowIso = new Date().toISOString();
    app.status = "WITHDRAWN";
    app.updatedAt = nowIso;
    app.history = app.history || [];
    app.history.push({
      status: "WITHDRAWN",
      timestamp: nowIso,
      note: reason || "Application voluntarily withdrawn by candidate.",
    });

    // Safely decrement applicant count on opportunity
    const opp = db.opportunities.find((o: any) => o.id === app.opportunityId);
    if (opp && opp.applicantCount > 0) {
      opp.applicantCount--;
    }

    this.saveStore(db);

    const fullApp = await this.getApplicationById(studentId, applicationId);
    return fullApp!;
  }
}

export const applicationTrackingService = new ApplicationTrackingService();
