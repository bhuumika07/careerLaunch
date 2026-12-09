"use client";

import * as React from "react";
import Link from "next/link";
import {
  GraduationCap,
  User,
  BookOpen,
  Code2,
  FolderGit2,
  Briefcase,
  Award,
  Trophy,
  ExternalLink,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Edit3,
  Eye,
  Save,
  ShieldCheck,
  Sparkles,
  FileText,
  Upload,
  Download,
  RefreshCw,
  X,
  GitBranch,
  Check,
} from "lucide-react";
import { PillButton } from "@/components/ui/pill-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CodingProfilesCard } from "@/components/profile/coding-profiles-card";
import {
  StudentProfile,
  SkillItem,
  ProjectItem,
  CertificationItem,
  ExperienceItem,
  AchievementItem,
} from "@/lib/db";
import { cn } from "@/lib/utils";
import {
  cachedFetchJson,
  getCachedJsonSnapshot,
  invalidateClientCache,
  setCachedJsonSnapshot,
} from "@/lib/client/fastCache";

interface ProfileApiResponse {
  success?: boolean;
  user?: { id: string; name: string; email: string; avatarUrl?: string };
  profile?: StudentProfile;
}

const PROFILE_CACHE_TTL_MS = 10 * 60 * 1000;

export default function StudentProfilePage() {
  const initialProfileSnap = React.useMemo(
    () => getCachedJsonSnapshot<ProfileApiResponse>("/api/profile/student", PROFILE_CACHE_TTL_MS),
    []
  );
  const [loading, setLoading] = React.useState(!initialProfileSnap?.profile);
  const [saving, setSaving] = React.useState(false);
  const [uploadingResume, setUploadingResume] = React.useState(false);
  const [syncingResume, setSyncingResume] = React.useState(false);
  const [editingSection, setEditingSection] = React.useState<string | null>(null);
  const [activeTab, setActiveTab] = React.useState("coding");
  const [resumePreviewUrl, setResumePreviewUrl] = React.useState<string | null>(null);
  const resumeInputRef = React.useRef<HTMLInputElement | null>(null);
  const [feedback, setFeedback] = React.useState<{ text: string; type: "success" | "error" } | null>(null);

  const [user, setUser] = React.useState<{ id: string; name: string; email: string; avatarUrl?: string } | null>(
    initialProfileSnap?.user ?? null
  );
  const [profile, setProfile] = React.useState<StudentProfile | null>(
    initialProfileSnap?.profile ?? null
  );

  // New skill input state & inline editing
  const [newSkillName, setNewSkillName] = React.useState("");
  const [newSkillCategory, setNewSkillCategory] = React.useState<"technical" | "non-technical">("technical");
  const [editingSkillId, setEditingSkillId] = React.useState<string | null>(null);
  const [editingSkillName, setEditingSkillName] = React.useState("");
  const [editingSkillCategory, setEditingSkillCategory] = React.useState<"technical" | "non-technical">("technical");

  // New experience input state
  const [newExpRole, setNewExpRole] = React.useState("");
  const [newExpCompany, setNewExpCompany] = React.useState("");
  const [newExpLocation, setNewExpLocation] = React.useState("");
  const [newExpStart, setNewExpStart] = React.useState("");
  const [newExpEnd, setNewExpEnd] = React.useState("");
  const [newExpCurrent, setNewExpCurrent] = React.useState(false);
  const [newExpDesc, setNewExpDesc] = React.useState("");

  // New achievement input state
  const [newAchTitle, setNewAchTitle] = React.useState("");
  const [newAchDate, setNewAchDate] = React.useState("");
  const [newAchDesc, setNewAchDesc] = React.useState("");

  // New project input state
  const [newProjectTitle, setNewProjectTitle] = React.useState("");
  const [newProjectDesc, setNewProjectDesc] = React.useState("");
  const [newProjectTech, setNewProjectTech] = React.useState("");
  const [newProjectGithub, setNewProjectGithub] = React.useState("");
  const [newProjectDemo, setNewProjectDemo] = React.useState("");

  // New certification input state
  const [newCertName, setNewCertName] = React.useState("");
  const [newCertIssuer, setNewCertIssuer] = React.useState("");
  const [newCertLink, setNewCertLink] = React.useState("");

  const syncCachedProfile = React.useCallback(
    (updatedProfile: StudentProfile) => {
      invalidateClientCache("/api/profile");
      if (user) {
        setCachedJsonSnapshot(
          "/api/profile/student",
          { success: true, user, profile: updatedProfile },
          PROFILE_CACHE_TTL_MS
        );
      }
      invalidateClientCache("/api/student/recommended");
      invalidateClientCache("/api/student/skill-gap");
      invalidateClientCache("/api/student/resume-ats");
      invalidateClientCache("/api/student/interview-prep");
    },
    [user]
  );

  React.useEffect(() => {
    let mounted = true;
    const fetchProfile = async () => {
      try {
        const res = await cachedFetchJson<ProfileApiResponse>("/api/profile/student", {
          staleTimeMs: 30_000,
          ttlMs: PROFILE_CACHE_TTL_MS,
          onRevalidate: (fresh) => {
            if (mounted && fresh?.success) {
              if (fresh.user) setUser(fresh.user);
              if (fresh.profile) setProfile(fresh.profile);
            }
          },
        });
        if (mounted && res.ok && res.data?.success) {
          if (res.data.user) setUser(res.data.user);
          if (res.data.profile) setProfile(res.data.profile);
        } else if (mounted && !initialProfileSnap?.profile) {
          setFeedback({ text: "Failed to load student profile.", type: "error" });
        }
      } catch {
        if (mounted && !initialProfileSnap?.profile) {
          setFeedback({ text: "Failed to load student profile.", type: "error" });
        }
      } finally {
        if (mounted) setLoading(false);
      }
    };
    fetchProfile();
    return () => {
      mounted = false;
    };
  }, [initialProfileSnap]);

  // Compute profile completion percentage and missing items
  const completionDetails = React.useMemo(() => {
    if (!profile) return { percent: 0, missing: [] };

    const items = [
      { name: "Full Name", done: !!user?.name },
      { name: "Contact Phone", done: !!profile.phone },
      { name: "Bio & Headline", done: !!profile.bio },
      { name: "Degree & Institution", done: !!profile.degree && !!profile.institution },
      { name: "Department & CGPA", done: !!profile.department && profile.cgpa !== undefined },
      { name: "Technical Skills", done: profile.skills.some((s) => s.category === "technical") },
      { name: "Non-Technical Skills", done: profile.skills.some((s) => s.category === "non-technical") },
      { name: "Projects Portfolio", done: profile.projects.length > 0 },
      { name: "Certifications", done: profile.certifications.length > 0 },
    ];

    const completedCount = items.filter((i) => i.done).length;
    const percent = Math.round((completedCount / items.length) * 100);
    const missing = items.filter((i) => !i.done).map((i) => i.name);

    return { percent, missing };
  }, [profile, user]);

  const handleAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        setProfile((prev) => (prev ? { ...prev, avatarUrl: reader.result as string } : null));
      };
      reader.readAsDataURL(file);
    }
  };

  const handleSaveProfile = async () => {
    if (!profile) return;

    // Commit any open inline skill rename before saving so edits are never lost
    let nextProfile = profile;
    if (editingSkillId && editingSkillName.trim()) {
      const updatedSkills = profile.skills.map((s) =>
        s.id === editingSkillId
          ? { ...s, name: editingSkillName.trim(), category: editingSkillCategory }
          : s
      );
      nextProfile = { ...profile, skills: updatedSkills };
      setProfile(nextProfile);
    }
    setEditingSkillId(null);
    setEditingSkillName("");

    setSaving(true);
    setFeedback(null);

    // Scope PUT payload strictly to the section being saved so unrelated tables aren't wiped & rewritten
    const payloadBySection: Record<string, Record<string, unknown>> = {
      basic: {
        name: user?.name,
        phone: nextProfile.phone,
        bio: nextProfile.bio,
        location: nextProfile.location,
        avatarUrl: nextProfile.avatarUrl,
      },
      academic: {
        institution: nextProfile.institution,
        department: nextProfile.department,
        degree: nextProfile.degree,
        graduationYear: nextProfile.graduationYear,
        cgpa: nextProfile.cgpa,
      },
      coding: {
        portfolioUrl: nextProfile.portfolioUrl,
        githubUrl: nextProfile.githubUrl,
        leetcodeUrl: nextProfile.leetcodeUrl,
        linkedinUrl: nextProfile.linkedinUrl,
      },
      skills: {
        skills: nextProfile.skills,
      },
      projects: {
        projects: nextProfile.projects,
      },
      experience: {
        experience: nextProfile.experience,
      },
      certifications: {
        certifications: nextProfile.certifications,
        achievements: nextProfile.achievements,
      },
    };

    const requestBody =
      editingSection && payloadBySection[editingSection]
        ? payloadBySection[editingSection]
        : {
            name: user?.name,
            phone: nextProfile.phone,
            bio: nextProfile.bio,
            location: nextProfile.location,
            institution: nextProfile.institution,
            department: nextProfile.department,
            degree: nextProfile.degree,
            graduationYear: nextProfile.graduationYear,
            cgpa: nextProfile.cgpa,
            avatarUrl: nextProfile.avatarUrl,
            portfolioUrl: nextProfile.portfolioUrl,
            githubUrl: nextProfile.githubUrl,
            leetcodeUrl: nextProfile.leetcodeUrl,
            linkedinUrl: nextProfile.linkedinUrl,
            skills: nextProfile.skills,
            projects: nextProfile.projects,
            experience: nextProfile.experience,
            certifications: nextProfile.certifications,
            achievements: nextProfile.achievements,
          };

    try {
      const res = await fetch("/api/profile/student", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        setProfile(data.profile);
        syncCachedProfile(data.profile);
        setEditingSection(null);
        setFeedback({ text: "Profile updated successfully!", type: "success" });
      } else {
        setFeedback({ text: data.error || "Failed to update profile.", type: "error" });
      }
    } catch {
      setFeedback({ text: "Network error occurred.", type: "error" });
    } finally {
      setSaving(false);
    }
  };

  const renderSectionActions = (sectionKey: string) => {
    const isSectionEditing = editingSection === sectionKey;
    return isSectionEditing ? (
      <div className="flex items-center gap-2 shrink-0">
        <PillButton
          type="button"
          variant="secondary"
          size="sm"
          disabled={saving}
          onClick={() => {
            setEditingSection(null);
            setEditingSkillId(null);
            setEditingSkillName("");
          }}
        >
          Cancel
        </PillButton>
        <PillButton
          type="button"
          variant="primary"
          size="sm"
          disabled={saving}
          onClick={handleSaveProfile}
          icon={<Save className="size-3.5" />}
        >
          {saving ? "Saving..." : "Save"}
        </PillButton>
      </div>
    ) : (
      <PillButton
        type="button"
        variant="secondary"
        size="sm"
        onClick={() => setEditingSection(sectionKey)}
        icon={<Edit3 className="size-3.5" />}
        className="shrink-0"
      >
        Edit
      </PillButton>
    );
  };

  const handleAddSkill = () => {
    if (!newSkillName.trim() || !profile) return;
    const newSkill: SkillItem = {
      id: `sk_${Date.now()}`,
      name: newSkillName.trim(),
      category: newSkillCategory,
      level: "intermediate",
      status: "self_declared",
    };
    setProfile({
      ...profile,
      skills: [...profile.skills, newSkill],
    });
    setNewSkillName("");
  };

  const handleDeleteSkill = (skillId: string) => {
    if (!profile) return;
    setProfile({
      ...profile,
      skills: profile.skills.filter((s) => s.id !== skillId),
    });
  };

  const handleStartEditSkill = (skill: SkillItem) => {
    setEditingSkillId(skill.id);
    setEditingSkillName(skill.name);
    setEditingSkillCategory(skill.category === "non-technical" ? "non-technical" : "technical");
  };

  const handleSaveEditSkill = (skillId: string) => {
    if (!profile || !editingSkillName.trim()) return;
    setProfile({
      ...profile,
      skills: profile.skills.map((s) =>
        s.id === skillId
          ? { ...s, name: editingSkillName.trim(), category: editingSkillCategory }
          : s
      ),
    });
    setEditingSkillId(null);
    setEditingSkillName("");
  };

  const handleAddExperience = () => {
    if (!profile || !newExpRole.trim() || !newExpCompany.trim()) return;
    const item: ExperienceItem = {
      id: `exp_${Date.now()}`,
      role: newExpRole.trim(),
      company: newExpCompany.trim(),
      location: newExpLocation.trim() || undefined,
      startDate: newExpStart.trim() || "2025",
      endDate: newExpCurrent ? undefined : newExpEnd.trim() || undefined,
      current: newExpCurrent,
      description: newExpDesc.trim(),
    };
    setProfile({
      ...profile,
      experience: [item, ...(profile.experience || [])],
    });
    setNewExpRole("");
    setNewExpCompany("");
    setNewExpLocation("");
    setNewExpStart("");
    setNewExpEnd("");
    setNewExpCurrent(false);
    setNewExpDesc("");
  };

  const handleDeleteExperience = (expId: string) => {
    if (!profile) return;
    setProfile({
      ...profile,
      experience: profile.experience.filter((e) => e.id !== expId),
    });
  };

  const handleAddAchievement = () => {
    if (!profile || !newAchTitle.trim()) return;
    const item: AchievementItem = {
      id: `ach_${Date.now()}`,
      title: newAchTitle.trim(),
      date: newAchDate.trim() || String(new Date().getFullYear()),
      description: newAchDesc.trim(),
    };
    setProfile({
      ...profile,
      achievements: [item, ...(profile.achievements || [])],
    });
    setNewAchTitle("");
    setNewAchDate("");
    setNewAchDesc("");
  };

  const handleDeleteAchievement = (achId: string) => {
    if (!profile) return;
    setProfile({
      ...profile,
      achievements: profile.achievements.filter((a) => a.id !== achId),
    });
  };

  const handleResumeUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !profile) return;

    if (file.size > 5 * 1024 * 1024) {
      setFeedback({ text: "Resume file must be 5 MB or smaller.", type: "error" });
      return;
    }

    setUploadingResume(true);
    setFeedback(null);

    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Failed to read file"));
        reader.readAsDataURL(file);
      });

      const resumePayload = {
        fileName: file.name,
        fileSize: file.size,
        mimeType: file.type || "application/pdf",
        uploadedAt: new Date().toISOString(),
        dataUrl,
      };

      const res = await fetch("/api/profile/student", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resume: resumePayload }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setProfile(data.profile);
        syncCachedProfile(data.profile);
        setFeedback({ text: `Saved "${file.name}" to your profile.`, type: "success" });
      } else {
        setFeedback({ text: data?.error || "Failed to save resume.", type: "error" });
      }
    } catch {
      setFeedback({ text: "Could not upload resume. Please try again.", type: "error" });
    } finally {
      setUploadingResume(false);
    }
  };

  const handleViewResume = async () => {
    if (!profile?.resume?.dataUrl) {
      setFeedback({ text: "Resume preview unavailable. Please re-upload your resume.", type: "error" });
      return;
    }
    try {
      const res = await fetch(profile.resume.dataUrl);
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      setResumePreviewUrl(blobUrl);
    } catch {
      setFeedback({ text: "Could not open resume preview.", type: "error" });
    }
  };

  const closeResumePreview = () => {
    if (resumePreviewUrl) {
      URL.revokeObjectURL(resumePreviewUrl);
    }
    setResumePreviewUrl(null);
  };

  const handleRemoveResume = async () => {
    if (!profile) return;
    setUploadingResume(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/profile/student", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resume: null }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setProfile(data.profile);
        syncCachedProfile(data.profile);
        setFeedback({ text: "Resume removed from your profile.", type: "success" });
      }
    } catch {
      setFeedback({ text: "Failed to remove resume.", type: "error" });
    } finally {
      setUploadingResume(false);
    }
  };

  const handleRefillFromResume = async () => {
    if (!profile?.resume?.dataUrl) return;
    setSyncingResume(true);
    setFeedback(null);

    try {
      const blobRes = await fetch(profile.resume.dataUrl);
      const blob = await blobRes.blob();
      const file = new File([blob], profile.resume.fileName, {
        type: profile.resume.mimeType || "application/pdf",
      });

      const formData = new FormData();
      formData.append("file", file);

      const parseRes = await fetch("/api/onboarding/parse-resume", {
        method: "POST",
        body: formData,
      });
      const parseData = await parseRes.json();

      if (!parseRes.ok || !parseData.success || !parseData.parsed) {
        setFeedback({
          text: parseData?.error || "Could not parse details from this resume.",
          type: "error",
        });
        return;
      }

      const p = parseData.parsed;
      const existingSkillKeys = new Set(profile.skills.map((s) => s.name.trim().toLowerCase()));
      const mergedSkills = [...profile.skills];
      for (const sRaw of p.skills || []) {
        const clean =
          typeof sRaw === "string"
            ? sRaw.trim()
            : String(sRaw?.name || "").trim();
        const cat: "technical" | "non-technical" =
          sRaw && typeof sRaw === "object" && sRaw.category === "non-technical"
            ? "non-technical"
            : "technical";
        if (clean && !existingSkillKeys.has(clean.toLowerCase())) {
          existingSkillKeys.add(clean.toLowerCase());
          mergedSkills.push({
            id: `sk_res_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: clean,
            category: cat,
            level: "intermediate",
            status: "self_declared",
          });
        }
      }

      const existingProjTitles = new Set(profile.projects.map((pr) => pr.title.trim().toLowerCase()));
      const mergedProjects = [...profile.projects];
      for (const pr of p.projects || []) {
        const title = String(pr?.title || "").trim();
        if (title && !existingProjTitles.has(title.toLowerCase())) {
          existingProjTitles.add(title.toLowerCase());
          mergedProjects.push({
            id: `prj_res_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            title,
            description: pr.description || "",
            technologies: Array.isArray(pr.technologies) ? pr.technologies : [],
          });
        }
      }

      const existingExpKeys = new Set(
        profile.experience.map((e) => `${e.role.trim().toLowerCase()}|${e.company.trim().toLowerCase()}`)
      );
      const mergedExperience = [...profile.experience];
      for (const ex of p.experience || []) {
        const role = String(ex?.role || "").trim();
        const company = String(ex?.company || "").trim();
        if (role && company && !existingExpKeys.has(`${role.toLowerCase()}|${company.toLowerCase()}`)) {
          existingExpKeys.add(`${role.toLowerCase()}|${company.toLowerCase()}`);
          mergedExperience.push({
            id: `exp_res_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            role,
            company,
            location: ex.location || undefined,
            startDate: ex.startDate || "",
            endDate: ex.endDate || undefined,
            current: Boolean(ex.current),
            description: ex.description || "",
          });
        }
      }

      const updatedPayload = {
        phone: profile.phone || p.phone || undefined,
        location: profile.location || p.location || undefined,
        bio: profile.bio || p.bio || undefined,
        institution: profile.institution || p.college || undefined,
        degree: profile.degree || p.degree || undefined,
        department: profile.department || p.branch || undefined,
        graduationYear: profile.graduationYear || p.graduationYear || undefined,
        cgpa: profile.cgpa ?? p.cgpa ?? undefined,
        githubUrl: profile.githubUrl || p.githubUrl || undefined,
        linkedinUrl: profile.linkedinUrl || p.linkedinUrl || undefined,
        portfolioUrl: profile.portfolioUrl || p.portfolioUrl || undefined,
        skills: mergedSkills,
        projects: mergedProjects,
        experience: mergedExperience,
      };

      const saveRes = await fetch("/api/profile/student", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updatedPayload),
      });
      const saveData = await saveRes.json();
      if (saveRes.ok && saveData.success) {
        setProfile(saveData.profile);
        syncCachedProfile(saveData.profile);
        setFeedback({
          text: "Profile updated with details extracted from your resume!",
          type: "success",
        });
      } else {
        setFeedback({ text: saveData?.error || "Failed to save synced profile.", type: "error" });
      }
    } catch {
      setFeedback({ text: "Error while parsing resume.", type: "error" });
    } finally {
      setSyncingResume(false);
    }
  };

  const handleAddProject = () => {
    if (!newProjectTitle.trim() || !profile) return;
    const newProj: ProjectItem = {
      id: `prj_${Date.now()}`,
      title: newProjectTitle.trim(),
      description: newProjectDesc.trim(),
      technologies: newProjectTech.split(",").map((t) => t.trim()).filter(Boolean),
      githubUrl: newProjectGithub.trim() || undefined,
      deploymentUrl: newProjectDemo.trim() || undefined,
    };
    setProfile({
      ...profile,
      projects: [...profile.projects, newProj],
    });
    setNewProjectTitle("");
    setNewProjectDesc("");
    setNewProjectTech("");
    setNewProjectGithub("");
    setNewProjectDemo("");
  };

  const handleDeleteProject = (projId: string) => {
    if (!profile) return;
    setProfile({
      ...profile,
      projects: profile.projects.filter((p) => p.id !== projId),
    });
  };

  const handleAddCert = () => {
    if (!newCertName.trim() || !profile) return;
    const newCert: CertificationItem = {
      id: `cert_${Date.now()}`,
      name: newCertName.trim(),
      issuer: newCertIssuer.trim(),
      issueDate: new Date().getFullYear().toString(),
      verificationUrl: newCertLink.trim() || undefined,
    };
    setProfile({
      ...profile,
      certifications: [...profile.certifications, newCert],
    });
    setNewCertName("");
    setNewCertIssuer("");
    setNewCertLink("");
  };

  const handleDeleteCert = (certId: string) => {
    if (!profile) return;
    setProfile({
      ...profile,
      certifications: profile.certifications.filter((c) => c.id !== certId),
    });
  };

  if (loading) {
    return (
      <div className="p-8 flex items-center justify-center min-h-[60vh]">
        <div className="size-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const technicalSkills = profile?.skills.filter((s) => s.category === "technical") ?? [];
  const nonTechnicalSkills = profile?.skills.filter((s) => s.category === "non-technical") ?? [];

  return (
    <div className="space-y-6 w-full">
      {/* Profile Header Card */}
      <div className="p-6 sm:p-7 rounded-[24px] border border-[#DCEAD2] bg-white shadow-xs flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
        <div className="flex items-center gap-5">
          <div className="group relative size-20 rounded-2xl bg-[#EAF3E2] text-[#173D32] font-bold text-2xl flex items-center justify-center overflow-hidden border-2 border-[#C8DDB8] shadow-xs shrink-0">
            {profile?.avatarUrl ? (
              <img src={profile.avatarUrl} alt="Avatar" className="w-full h-full object-cover" />
            ) : (
              <span>{user?.name?.charAt(0) || "S"}</span>
            )}
            <label
              htmlFor="avatar-upload"
              className="absolute inset-0 bg-[#173D32]/75 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-[10px] text-white font-semibold cursor-pointer"
            >
              Change
            </label>
          </div>
          <input
            id="avatar-upload"
            type="file"
            accept="image/*"
            onChange={handleAvatarChange}
            className="hidden"
          />

          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="font-heading text-2xl sm:text-3xl font-bold tracking-tight text-[#173D32]">
                {user?.name || "Student"}
              </h1>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[#EAF3E2] text-[#173D32] border border-[#C8DDB8]">
                <ShieldCheck className="size-3.5 text-[#4E8C2B]" />
                Verified Student
              </span>
            </div>
            <p className="text-xs sm:text-sm text-[#173D32]/75">
              {profile?.degree || "Undergraduate Student"} • {profile?.institution || "Institution"}
              {profile?.graduationYear ? ` • Class of ${profile.graduationYear}` : ""}
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-[#173D32]/65">
              <span>{user?.email}</span>
              {profile?.githubUrl && (
                <a
                  href={profile.githubUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FAFAF5] border border-[#DCEAD2] hover:bg-[#EAF3E2] text-[11px] font-semibold text-[#173D32] transition-colors"
                >
                  <GitBranch className="size-3 text-[#4E8C2B]" /> GitHub
                </a>
              )}
              {profile?.leetcodeUrl && (
                <a
                  href={profile.leetcodeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FAFAF5] border border-[#DCEAD2] hover:bg-[#EAF3E2] text-[11px] font-semibold text-[#173D32] transition-colors"
                >
                  <Code2 className="size-3 text-[#4E8C2B]" /> LeetCode
                </a>
              )}
              {profile?.linkedinUrl && (
                <a
                  href={profile.linkedinUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FAFAF5] border border-[#DCEAD2] hover:bg-[#EAF3E2] text-[11px] font-semibold text-[#173D32] transition-colors"
                >
                  <ExternalLink className="size-3 text-[#4E8C2B]" /> LinkedIn
                </a>
              )}
            </div>
          </div>
        </div>
      </div>

      {feedback && (
        <div
          className={cn(
            "p-3.5 rounded-xl border text-xs flex items-center gap-2",
            feedback.type === "success"
              ? "border-[#A3D977] bg-[#EAF3E2] text-[#173D32]"
              : "border-[#C8DDB8] bg-[#FAFAF5] text-[#173D32]"
          )}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="size-4 text-[#4E8C2B] shrink-0" />
          ) : (
            <AlertCircle className="size-4 text-[#173D32] shrink-0" />
          )}
          <span className="font-medium">{feedback.text}</span>
        </div>
      )}

      {/* Resume Preview Modal */}
      {resumePreviewUrl && profile?.resume && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={closeResumePreview}
        >
          <div
            className="w-full max-w-4xl h-[85vh] bg-card border border-border rounded-3xl shadow-2xl overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 sm:px-6 border-b border-border flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h3 className="font-heading font-bold text-sm sm:text-base text-foreground truncate">
                  {profile.resume.fileName}
                </h3>
                <p className="text-[11px] text-muted-foreground">
                  {Math.max(1, Math.round(profile.resume.fileSize / 1024))} KB
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={resumePreviewUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full border border-border bg-background hover:bg-muted text-xs font-semibold text-foreground"
                >
                  <ExternalLink className="size-3.5" />
                  Open in Tab
                </a>
                <a
                  href={profile.resume.dataUrl}
                  download={profile.resume.fileName}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-semibold"
                >
                  <Download className="size-3.5" />
                  Download
                </a>
                <button
                  type="button"
                  onClick={closeResumePreview}
                  aria-label="Close resume preview"
                  className="size-8 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 bg-slate-100 overflow-hidden">
              {/pdf|text|plain/i.test(profile.resume.mimeType) || /\.(pdf|txt|md)$/i.test(profile.resume.fileName) ? (
                <iframe
                  src={resumePreviewUrl}
                  title={profile.resume.fileName}
                  className="w-full h-full border-0"
                />
              ) : (
                <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-3">
                  <FileText className="size-12 text-muted-foreground/60" />
                  <p className="text-sm font-semibold text-foreground">
                    In-browser preview is available for PDF and TXT files.
                  </p>
                  <p className="text-xs text-muted-foreground max-w-md">
                    Click <strong>Download</strong> above to open <strong>{profile.resume.fileName}</strong> in Word or your document viewer.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main 2-Column Portfolio Workspace */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT RAIL (3 cols): Navigation + Resume */}
        <aside className="lg:col-span-3 space-y-5">
          {/* Vertical Profile Sections Menu */}
          <div className="p-3 rounded-[24px] border border-[#DCEAD2] bg-white shadow-xs space-y-1">
            <div className="px-3 pt-1 pb-2 text-[11px] font-bold uppercase tracking-wider text-[#173D32]/55">
              Profile Sections
            </div>
            <nav className="flex flex-col gap-1" aria-label="Profile sections">
              {[
                { value: "coding", label: "GitHub & LeetCode", icon: GitBranch },
                { value: "personal", label: "Personal & Links", icon: User },
                { value: "academic", label: "Academic Details", icon: GraduationCap },
                { value: "skills", label: "Skills", icon: Code2, count: profile?.skills.length || 0 },
                { value: "projects", label: "Projects", icon: FolderGit2, count: profile?.projects.length || 0 },
                { value: "experience", label: "Experience", icon: Briefcase, count: profile?.experience.length || 0 },
                { value: "certifications", label: "Certifications", icon: Award, count: profile?.certifications.length || 0 },
                { value: "achievements", label: "Achievements", icon: Trophy, count: profile?.achievements.length || 0 },
              ].map((section) => {
                const Icon = section.icon;
                const isActive = activeTab === section.value;
                return (
                  <button
                    key={section.value}
                    type="button"
                    onClick={() => setActiveTab(section.value)}
                    className={cn(
                      "w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs sm:text-sm transition-all cursor-pointer border text-left",
                      isActive
                        ? "bg-[#EAF3E2] text-[#173D32] border-[#C8DDB8] font-semibold"
                        : "bg-transparent text-[#173D32]/75 border-transparent font-medium hover:text-[#173D32] hover:bg-[#FAFAF5]"
                    )}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon className="size-4 text-[#4E8C2B] shrink-0" />
                      <span className="truncate">{section.label}</span>
                    </span>
                    {typeof section.count === "number" && (
                      <span className="px-2 py-0.5 rounded-full bg-[#FAFAF5] border border-[#DCEAD2] text-[10px] font-bold text-[#173D32]/75 shrink-0">
                        {section.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Compact Resume Card */}
          <div className="p-5 rounded-[24px] border border-[#DCEAD2] bg-white shadow-xs space-y-4">
            <input
              ref={resumeInputRef}
              type="file"
              accept=".pdf,.docx,.txt,.md"
              onChange={handleResumeUpload}
              className="hidden"
            />
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="size-9 rounded-xl bg-[#EAF3E2] border border-[#C8DDB8] text-[#4E8C2B] flex items-center justify-center shrink-0">
                  <FileText className="size-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-heading font-bold text-sm text-[#173D32]">My Resume</h3>
                  <p className="text-[11px] text-[#173D32]/60">
                    {profile?.resume ? "Active document" : "PDF, DOCX, or TXT"}
                  </p>
                </div>
              </div>
              {profile?.resume && (
                <button
                  type="button"
                  disabled={uploadingResume}
                  onClick={handleRemoveResume}
                  title="Remove resume"
                  className="size-8 rounded-full border border-[#DCEAD2] bg-[#FAFAF5] text-[#173D32]/60 hover:text-[#173D32] hover:bg-[#EAF3E2] flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                >
                  <Trash2 className="size-3.5" />
                </button>
              )}
            </div>

            {profile?.resume ? (
              <>
                {/* File Bar with View & Download */}
                <div className="p-2.5 rounded-xl bg-[#FAFAF5] border border-[#DCEAD2] flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#173D32] truncate">
                      {profile.resume.fileName}
                    </div>
                    <div className="text-[10px] text-[#173D32]/60">
                      {Math.max(1, Math.round(profile.resume.fileSize / 1024))} KB
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={handleViewResume}
                      title="Preview resume"
                      className="size-7 rounded-lg border border-[#DCEAD2] bg-white hover:bg-[#EAF3E2] text-[#173D32] flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <Eye className="size-3.5" />
                    </button>
                    <a
                      href={profile.resume.dataUrl}
                      download={profile.resume.fileName}
                      title="Download resume"
                      className="size-7 rounded-lg border border-[#DCEAD2] bg-white hover:bg-[#EAF3E2] text-[#173D32] flex items-center justify-center transition-colors"
                    >
                      <Download className="size-3.5" />
                    </a>
                  </div>
                </div>

                {/* Primary 2-Action Row */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={syncingResume || uploadingResume}
                    onClick={handleRefillFromResume}
                    className="inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-full border border-[#DCEAD2] bg-[#FAFAF5] hover:bg-[#EAF3E2] text-xs font-semibold text-[#173D32] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={cn("size-3.5", syncingResume && "animate-spin")} />
                    <span>{syncingResume ? "Syncing..." : "Sync Fields"}</span>
                  </button>
                  <PillButton
                    variant="primary"
                    size="sm"
                    disabled={uploadingResume || syncingResume}
                    onClick={() => resumeInputRef.current?.click()}
                    icon={<Upload className="size-3.5" />}
                    className="justify-center h-9"
                  >
                    {uploadingResume ? "Uploading..." : "Replace"}
                  </PillButton>
                </div>

                {/* ATS Link */}
                <a
                  href="/student/skill-gap"
                  className="flex items-center justify-center gap-1.5 w-full py-2 rounded-xl bg-[#EAF3E2]/70 hover:bg-[#EAF3E2] border border-[#C8DDB8] text-xs font-semibold text-[#173D32] transition-colors"
                >
                  Check ATS Resume Fit →
                </a>
              </>
            ) : (
              <PillButton
                variant="primary"
                size="sm"
                disabled={uploadingResume}
                onClick={() => resumeInputRef.current?.click()}
                icon={<Upload className="size-3.5" />}
                className="w-full justify-center"
              >
                {uploadingResume ? "Uploading..." : "Upload Resume"}
              </PillButton>
            )}
          </div>
        </aside>

        {/* RIGHT MAIN WORKSPACE (9 cols) */}
        <div className="lg:col-span-9 min-w-0 space-y-6">

        {/* 0. GITHUB & LEETCODE SYNC TAB */}
        <TabsContent value="coding" className="mt-0">
          <CodingProfilesCard
            githubUrl={profile?.githubUrl}
            leetcodeUrl={profile?.leetcodeUrl}
            onUrlsSaved={({ githubUrl, leetcodeUrl }) => {
              if (profile) {
                const updated: StudentProfile = {
                  ...profile,
                  githubUrl: githubUrl || undefined,
                  leetcodeUrl: leetcodeUrl || undefined,
                };
                setProfile(updated);
                syncCachedProfile(updated);
              }
              setFeedback({ text: "GitHub & LeetCode profiles synced!", type: "success" });
            }}
          />
        </TabsContent>

        {/* 1. PERSONAL TAB */}
        <TabsContent value="personal" className="p-6 sm:p-8 rounded-[24px] border border-[#DCEAD2] bg-white shadow-xs space-y-5">
          <div className="flex items-center justify-between gap-3 border-b border-[#DCEAD2] pb-3">
            <h3 className="font-heading font-bold text-lg text-[#173D32]">Personal &amp; Contact Links</h3>
            {renderSectionActions("personal")}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label className="text-xs text-foreground/90 font-semibold">Phone Number</Label>
              <Input
                disabled={editingSection !== "personal"}
                value={profile?.phone || ""}
                onChange={(e) => setProfile((p) => (p ? { ...p, phone: e.target.value } : null))}
                placeholder="+1 (555) 000-0000"
                className="disabled:opacity-80 disabled:bg-[#FAFAF5]"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-foreground/90 font-semibold">Current Location</Label>
              <Input
                disabled={editingSection !== "personal"}
                value={profile?.location || ""}
                onChange={(e) => setProfile((p) => (p ? { ...p, location: e.target.value } : null))}
                placeholder="City, Country"
                className="disabled:opacity-80 disabled:bg-[#FAFAF5]"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-foreground/90 font-semibold">Bio / Professional Summary</Label>
            <Textarea
              disabled={editingSection !== "personal"}
              rows={4}
              value={profile?.bio || ""}
              onChange={(e) => setProfile((p) => (p ? { ...p, bio: e.target.value } : null))}
              placeholder="Summary of engineering focus and aspirations..."
              className="disabled:opacity-80 disabled:bg-[#FAFAF5]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
            <div className="space-y-1.5">
              <Label className="text-xs text-foreground/90 font-semibold">Portfolio URL</Label>
              <Input
                disabled={editingSection !== "personal"}
                value={profile?.portfolioUrl || ""}
                onChange={(e) => setProfile((p) => (p ? { ...p, portfolioUrl: e.target.value } : null))}
                placeholder="https://yourportfolio.dev"
                className="disabled:opacity-80 disabled:bg-[#FAFAF5] text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-foreground/90 font-semibold">GitHub Profile</Label>
              <Input
                disabled={editingSection !== "personal"}
                value={profile?.githubUrl || ""}
                onChange={(e) => setProfile((p) => (p ? { ...p, githubUrl: e.target.value } : null))}
                placeholder="https://github.com/username"
                className="disabled:opacity-80 disabled:bg-[#FAFAF5] text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-foreground/90 font-semibold">LeetCode Profile</Label>
              <Input
                disabled={editingSection !== "personal"}
                value={profile?.leetcodeUrl || ""}
                onChange={(e) => setProfile((p) => (p ? { ...p, leetcodeUrl: e.target.value } : null))}
                placeholder="https://leetcode.com/u/username"
                className="disabled:opacity-80 disabled:bg-[#FAFAF5] text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-foreground/90 font-semibold">LinkedIn Profile</Label>
              <Input
                disabled={editingSection !== "personal"}
                value={profile?.linkedinUrl || ""}
                onChange={(e) => setProfile((p) => (p ? { ...p, linkedinUrl: e.target.value } : null))}
                placeholder="https://linkedin.com/in/username"
                className="disabled:opacity-80 disabled:bg-[#FAFAF5] text-xs"
              />
            </div>
          </div>
        </TabsContent>

        {/* 2. ACADEMIC TAB */}
        <TabsContent value="academic" className="p-6 sm:p-8 rounded-[24px] border border-[#DCEAD2] bg-white shadow-xs space-y-5">
          <div className="flex items-center justify-between gap-3 border-b border-[#DCEAD2] pb-3">
            <h3 className="font-heading font-bold text-lg text-[#173D32]">Academic Enrollment &amp; Performance</h3>
            {renderSectionActions("academic")}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label className="text-xs text-foreground/90 font-semibold">Institution</Label>
              <Input
                disabled={editingSection !== "academic"}
                value={profile?.institution || ""}
                onChange={(e) => setProfile((p) => (p ? { ...p, institution: e.target.value } : null))}
                className="disabled:opacity-80 disabled:bg-[#FAFAF5]"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-foreground/90 font-semibold">Department</Label>
              <Input
                disabled={editingSection !== "academic"}
                value={profile?.department || ""}
                onChange={(e) => setProfile((p) => (p ? { ...p, department: e.target.value } : null))}
                className="disabled:opacity-80 disabled:bg-[#FAFAF5]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <Label className="text-xs text-foreground/90 font-semibold">Degree Program</Label>
              <Input
                disabled={editingSection !== "academic"}
                value={profile?.degree || ""}
                onChange={(e) => setProfile((p) => (p ? { ...p, degree: e.target.value } : null))}
                className="disabled:opacity-80 disabled:bg-[#FAFAF5]"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-foreground/90 font-semibold">Expected Graduation Year</Label>
              <Input
                disabled={editingSection !== "academic"}
                type="number"
                value={profile?.graduationYear || ""}
                onChange={(e) => setProfile((p) => (p ? { ...p, graduationYear: Number(e.target.value) } : null))}
                className="disabled:opacity-80 disabled:bg-[#FAFAF5]"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-foreground/90 font-semibold">Current CGPA / Percentage</Label>
              <Input
                disabled={editingSection !== "academic"}
                type="number"
                step="0.01"
                value={profile?.cgpa || ""}
                onChange={(e) => setProfile((p) => (p ? { ...p, cgpa: Number(e.target.value) } : null))}
                className="disabled:opacity-80 disabled:bg-[#FAFAF5]"
              />
            </div>
          </div>
        </TabsContent>

        {/* 3. SKILLS TAB */}
        <TabsContent value="skills" className="p-6 sm:p-8 rounded-[24px] border border-[#DCEAD2] bg-white shadow-xs space-y-6">
          <div className="flex items-start justify-between gap-3 border-b border-[#DCEAD2] pb-3">
            <div>
              <h3 className="font-heading font-bold text-lg text-[#173D32]">Skills &amp; Competencies</h3>
              <p className="text-xs text-[#173D32]/65">
                {editingSection === "skills"
                  ? "Click the pencil icon on any skill to fix typos, or add new skills below."
                  : "Verified skills are attested through benchmark evaluations; click Edit to rename, add, or remove skills."}
              </p>
            </div>
            {renderSectionActions("skills")}
          </div>

          {[
            {
              title: "Technical Skills",
              icon: Code2,
              items: technicalSkills,
              emptyText: "No technical skills added yet.",
            },
            {
              title: "Non-Technical & Professional Skills",
              icon: Sparkles,
              items: nonTechnicalSkills,
              emptyText: "No non-technical skills added yet.",
            },
          ].map((group) => {
            const GroupIcon = group.icon;
            return (
              <div key={group.title} className="p-4 sm:p-5 rounded-2xl bg-[#FAFAF5] border border-[#DCEAD2] space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#173D32]/75">
                    <GroupIcon className="size-4 text-[#4E8C2B]" />
                    <span>{group.title}</span>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-white border border-[#DCEAD2] text-[11px] font-bold text-[#173D32]">
                    {group.items.length}
                  </span>
                </div>

                {group.items.length === 0 ? (
                  <p className="text-xs text-[#173D32]/55">{group.emptyText}</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {group.items.map((sk) => {
                      const isEditingThis = editingSection === "skills" && editingSkillId === sk.id;
                      if (isEditingThis) {
                        return (
                          <div
                            key={sk.id}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-[#A3D977] bg-white shadow-2xs"
                          >
                            <input
                              type="text"
                              autoFocus
                              value={editingSkillName}
                              onChange={(e) => setEditingSkillName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  handleSaveEditSkill(sk.id);
                                } else if (e.key === "Escape") {
                                  setEditingSkillId(null);
                                  setEditingSkillName("");
                                }
                              }}
                              className="w-36 text-xs font-medium text-[#173D32] bg-transparent focus:outline-hidden"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setEditingSkillCategory((prev) =>
                                  prev === "technical" ? "non-technical" : "technical"
                                )
                              }
                              title="Toggle Technical / Non-Technical category"
                              className="px-2 py-0.5 rounded-full bg-[#FAFAF5] border border-[#DCEAD2] text-[10px] font-semibold text-[#173D32] hover:bg-[#EAF3E2] cursor-pointer"
                            >
                              {editingSkillCategory === "non-technical" ? "Non-Tech" : "Tech"}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSaveEditSkill(sk.id)}
                              title="Save skill name"
                              className="size-5 rounded-full bg-[#EAF3E2] text-[#4E8C2B] hover:bg-[#DCEAD2] flex items-center justify-center cursor-pointer"
                            >
                              <Check className="size-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSkillId(null);
                                setEditingSkillName("");
                              }}
                              title="Cancel"
                              className="size-5 rounded-full text-[#173D32]/55 hover:text-[#173D32] flex items-center justify-center cursor-pointer"
                            >
                              <X className="size-3" />
                            </button>
                          </div>
                        );
                      }

                      return (
                        <div
                          key={sk.id}
                          className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border border-[#DCEAD2] bg-white text-xs font-medium text-[#173D32] shadow-2xs hover:border-[#A3D977] transition-colors"
                        >
                          <span>{sk.name}</span>
                          {sk.status === "verified" && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] px-2 py-0.5 rounded-full font-semibold bg-[#EAF3E2] text-[#4E8C2B] border border-[#C8DDB8]">
                              ✓ Verified
                            </span>
                          )}
                          {editingSection === "skills" && (
                            <span className="inline-flex items-center gap-1 pl-1 border-l border-[#DCEAD2]">
                              <button
                                type="button"
                                onClick={() => handleStartEditSkill(sk)}
                                title="Edit skill name"
                                className="text-[#173D32]/55 hover:text-[#4E8C2B] cursor-pointer"
                              >
                                <Edit3 className="size-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteSkill(sk.id)}
                                title="Remove skill"
                                className="text-[#173D32]/55 hover:text-[#173D32] cursor-pointer"
                              >
                                <X className="size-3" />
                              </button>
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}

          {/* Add Skill Form (when editing) */}
          {editingSection === "skills" && (
            <div className="p-4 sm:p-5 rounded-2xl border border-[#C8DDB8] bg-[#EAF3E2]/45 space-y-3">
              <span className="text-xs font-bold text-[#173D32] uppercase tracking-wider block">
                Add New Skill
              </span>
              <div className="flex flex-col sm:flex-row gap-3">
                <Input
                  value={newSkillName}
                  onChange={(e) => setNewSkillName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddSkill();
                    }
                  }}
                  placeholder="e.g. Next.js, System Design, Communication"
                  className="bg-white border-[#DCEAD2]"
                />
                <Select
                  value={newSkillCategory}
                  onValueChange={(val) => setNewSkillCategory(val as "technical" | "non-technical")}
                >
                  <SelectTrigger className="w-full sm:w-44 h-10 rounded-full border-[#DCEAD2] bg-white text-xs font-semibold text-[#173D32]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" sideOffset={6} className="rounded-2xl border-[#DCEAD2] bg-white shadow-lg">
                    <SelectItem value="technical">Technical</SelectItem>
                    <SelectItem value="non-technical">Non-Technical</SelectItem>
                  </SelectContent>
                </Select>
                <PillButton
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={handleAddSkill}
                  icon={<Plus className="size-3.5" />}
                  className="shrink-0"
                >
                  Add Skill
                </PillButton>
              </div>
            </div>
          )}
        </TabsContent>

        {/* 4. PROJECTS TAB */}
        <TabsContent value="projects" className="p-6 sm:p-8 rounded-[24px] border border-[#DCEAD2] bg-white shadow-xs space-y-6">
          <div className="flex items-center justify-between gap-3 border-b border-[#DCEAD2] pb-3">
            <h3 className="font-heading font-bold text-lg text-[#173D32]">Engineering &amp; Capstone Projects</h3>
            {renderSectionActions("projects")}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {profile?.projects.map((proj) => (
              <div
                key={proj.id}
                className="p-5 rounded-2xl border border-border bg-background/60 flex flex-col justify-between space-y-4"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between">
                    <h4 className="font-heading font-bold text-base text-foreground">{proj.title}</h4>
                    {editingSection === "projects" && (
                      <button
                        type="button"
                        onClick={() => handleDeleteProject(proj.id)}
                        className="text-muted-foreground hover:text-danger/80 cursor-pointer"
                      >
                        <Trash2 className="size-4" />
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">{proj.description}</p>
                </div>

                <div className="space-y-3 pt-2">
                  <div className="flex flex-wrap gap-1.5">
                    {proj.technologies.map((t) => (
                      <span
                        key={t}
                        className="px-2 py-0.5 rounded-md bg-white border border-border text-[10px] font-medium text-foreground/90"
                      >
                        {t}
                      </span>
                    ))}
                  </div>

                  <div className="flex items-center gap-3 pt-1 border-t border-border text-xs">
                    {proj.githubUrl && (
                      <a
                        href={proj.githubUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground font-medium"
                      >
                        <svg className="size-3.5 fill-current" viewBox="0 0 24 24">
                          <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
                        </svg>
                        <span>Source</span>
                      </a>
                    )}
                    {proj.deploymentUrl && (
                      <a
                        href={proj.deploymentUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-primary hover:underline font-semibold"
                      >
                        <ExternalLink className="size-3.5" />
                        <span>Live Demo</span>
                      </a>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {editingSection === "projects" && (
            <div className="p-5 rounded-2xl border border-dashed border-accent/40 bg-accent/15/5 space-y-4">
              <span className="text-xs font-semibold text-danger/80 uppercase tracking-wider block">
                Add New Project
              </span>
              <div className="space-y-3">
                <Input
                  value={newProjectTitle}
                  onChange={(e) => setNewProjectTitle(e.target.value)}
                  placeholder="Project Title"
                  className="bg-white"
                />
                <Textarea
                  rows={2}
                  value={newProjectDesc}
                  onChange={(e) => setNewProjectDesc(e.target.value)}
                  placeholder="Detailed description of what you engineered..."
                  className="bg-white"
                />
                <Input
                  value={newProjectTech}
                  onChange={(e) => setNewProjectTech(e.target.value)}
                  placeholder="Technologies (comma separated, e.g. React, Node.js, Redis)"
                  className="bg-white"
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Input
                    value={newProjectGithub}
                    onChange={(e) => setNewProjectGithub(e.target.value)}
                    placeholder="GitHub Repo URL"
                    className="bg-white"
                  />
                  <Input
                    value={newProjectDemo}
                    onChange={(e) => setNewProjectDemo(e.target.value)}
                    placeholder="Live Deployment URL"
                    className="bg-white"
                  />
                </div>
                <PillButton
                  variant="primary"
                  size="sm"
                  onClick={handleAddProject}
                  icon={<Plus className="size-3.5" />}
                >
                  Save Project
                </PillButton>
              </div>
            </div>
          )}
        </TabsContent>

        {/* 5. EXPERIENCE TAB */}
        <TabsContent value="experience" className="p-6 sm:p-8 rounded-[24px] border border-[#DCEAD2] bg-white shadow-xs space-y-5">
          <div className="flex items-center justify-between gap-3 border-b border-[#DCEAD2] pb-3">
            <h3 className="font-heading font-bold text-lg text-[#173D32]">Internships &amp; Professional Experience</h3>
            {renderSectionActions("experience")}
          </div>

          {profile?.experience.length ? (
            <div className="space-y-3">
              {profile.experience.map((exp) => (
                <div key={exp.id} className="p-4 rounded-2xl border border-[#DCEAD2] bg-[#FAFAF5] space-y-1.5">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h4 className="font-heading font-bold text-sm text-[#173D32]">{exp.role}</h4>
                      <p className="text-xs text-[#4E8C2B] font-semibold">
                        {exp.company}{exp.location ? ` • ${exp.location}` : ""}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs text-[#173D32]/65">
                        {exp.startDate} – {exp.current ? "Present" : exp.endDate || "Present"}
                      </span>
                      {editingSection === "experience" && (
                        <button
                          type="button"
                          onClick={() => handleDeleteExperience(exp.id)}
                          title="Remove experience"
                          className="text-[#173D32]/55 hover:text-[#173D32] cursor-pointer"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  {exp.description && (
                    <p className="text-xs text-[#173D32]/75 leading-relaxed pt-1">{exp.description}</p>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center py-6 rounded-2xl bg-[#FAFAF5] border border-dashed border-[#DCEAD2] text-xs text-[#173D32]/65">
              No internships logged yet. {editingSection === "experience" ? "Use the form below to add your experience." : 'Click "Edit" above to add your industry experience.'}
            </div>
          )}

          {editingSection === "experience" && (
            <div className="p-5 rounded-2xl border border-[#C8DDB8] bg-[#EAF3E2]/45 space-y-3">
              <span className="text-xs font-bold text-[#173D32] uppercase tracking-wider block">
                Add Internship / Work Experience
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  value={newExpRole}
                  onChange={(e) => setNewExpRole(e.target.value)}
                  placeholder="Role / Title (e.g. SWE Intern)"
                  className="bg-white border-[#DCEAD2]"
                />
                <Input
                  value={newExpCompany}
                  onChange={(e) => setNewExpCompany(e.target.value)}
                  placeholder="Company / Organization"
                  className="bg-white border-[#DCEAD2]"
                />
                <Input
                  value={newExpLocation}
                  onChange={(e) => setNewExpLocation(e.target.value)}
                  placeholder="Location (e.g. Bengaluru / Remote)"
                  className="bg-white border-[#DCEAD2]"
                />
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    value={newExpStart}
                    onChange={(e) => setNewExpStart(e.target.value)}
                    placeholder="Start (e.g. May 2025)"
                    className="bg-white border-[#DCEAD2]"
                  />
                  <Input
                    value={newExpEnd}
                    onChange={(e) => setNewExpEnd(e.target.value)}
                    disabled={newExpCurrent}
                    placeholder={newExpCurrent ? "Present" : "End (e.g. Aug 2025)"}
                    className="bg-white border-[#DCEAD2]"
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs text-[#173D32]/75 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newExpCurrent}
                  onChange={(e) => setNewExpCurrent(e.target.checked)}
                />
                I currently work here
              </label>
              <Textarea
                rows={2}
                value={newExpDesc}
                onChange={(e) => setNewExpDesc(e.target.value)}
                placeholder="Key responsibilities, tech stack, and measurable impact..."
                className="bg-white border-[#DCEAD2]"
              />
              <PillButton
                type="button"
                variant="primary"
                size="sm"
                onClick={handleAddExperience}
                icon={<Plus className="size-3.5" />}
              >
                Add Experience
              </PillButton>
            </div>
          )}
        </TabsContent>

        {/* 6. CERTIFICATIONS TAB */}
        <TabsContent value="certifications" className="p-6 sm:p-8 rounded-[24px] border border-[#DCEAD2] bg-white shadow-xs space-y-6">
          <div className="flex items-center justify-between gap-3 border-b border-[#DCEAD2] pb-3">
            <h3 className="font-heading font-bold text-lg text-[#173D32]">Certifications &amp; Course Credentials</h3>
            {renderSectionActions("certifications")}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {profile?.certifications.map((cert) => (
              <div key={cert.id} className="p-4 rounded-xl border border-border bg-background space-y-2">
                <div className="flex items-start justify-between">
                  <h4 className="font-heading font-bold text-sm text-foreground">{cert.name}</h4>
                  {editingSection === "certifications" && (
                    <button
                      type="button"
                      onClick={() => handleDeleteCert(cert.id)}
                      className="text-muted-foreground hover:text-danger/80 cursor-pointer"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">Issuer: {cert.issuer} • {cert.issueDate}</p>
                {cert.verificationUrl && (
                  <a
                    href={cert.verificationUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline font-semibold"
                  >
                    <ShieldCheck className="size-3.5" />
                    <span>View Attestation</span>
                  </a>
                )}
              </div>
            ))}
          </div>

          {editingSection === "certifications" && (
            <div className="p-4 rounded-2xl border border-dashed border-accent/40 bg-accent/15/5 space-y-3">
              <span className="text-xs font-semibold text-danger/80 uppercase tracking-wider block">
                Add Certification
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Input
                  value={newCertName}
                  onChange={(e) => setNewCertName(e.target.value)}
                  placeholder="Certification Name"
                  className="bg-white"
                />
                <Input
                  value={newCertIssuer}
                  onChange={(e) => setNewCertIssuer(e.target.value)}
                  placeholder="Issuing Organization"
                  className="bg-white"
                />
                <Input
                  value={newCertLink}
                  onChange={(e) => setNewCertLink(e.target.value)}
                  placeholder="Verification Link"
                  className="bg-white"
                />
              </div>
              <PillButton
                variant="primary"
                size="sm"
                onClick={handleAddCert}
                icon={<Plus className="size-3.5" />}
              >
                Add Certification
              </PillButton>
            </div>
          )}
        </TabsContent>

        {/* 7. ACHIEVEMENTS TAB */}
        <TabsContent value="achievements" className="p-6 sm:p-8 rounded-[24px] border border-[#DCEAD2] bg-white shadow-xs space-y-5">
          <div className="flex items-center justify-between gap-3 border-b border-[#DCEAD2] pb-3">
            <h3 className="font-heading font-bold text-lg text-[#173D32]">Honors, Awards &amp; Competitions</h3>
            {renderSectionActions("achievements")}
          </div>

          {profile?.achievements.length ? (
            <div className="space-y-3">
              {profile.achievements.map((ach) => (
                <div key={ach.id} className="p-4 rounded-2xl border border-[#DCEAD2] bg-[#FAFAF5] space-y-1">
                  <div className="flex items-center justify-between gap-3">
                    <h4 className="font-heading font-bold text-sm text-[#173D32]">{ach.title}</h4>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs text-[#173D32]/65">{ach.date}</span>
                      {editingSection === "achievements" && (
                        <button
                          type="button"
                          onClick={() => handleDeleteAchievement(ach.id)}
                          title="Remove achievement"
                          className="text-[#173D32]/55 hover:text-[#173D32] cursor-pointer"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  {ach.description && (
                    <p className="text-xs text-[#173D32]/75">{ach.description}</p>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center py-6 rounded-2xl bg-[#FAFAF5] border border-dashed border-[#DCEAD2] text-xs text-[#173D32]/65">
              No achievements added yet.
            </div>
          )}

          {editingSection === "achievements" && (
            <div className="p-5 rounded-2xl border border-[#C8DDB8] bg-[#EAF3E2]/45 space-y-3">
              <span className="text-xs font-bold text-[#173D32] uppercase tracking-wider block">
                Add Achievement / Award
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  value={newAchTitle}
                  onChange={(e) => setNewAchTitle(e.target.value)}
                  placeholder="Achievement / Award Title"
                  className="bg-white border-[#DCEAD2]"
                />
                <Input
                  value={newAchDate}
                  onChange={(e) => setNewAchDate(e.target.value)}
                  placeholder="Year / Date (e.g. 2025)"
                  className="bg-white border-[#DCEAD2]"
                />
              </div>
              <Textarea
                rows={2}
                value={newAchDesc}
                onChange={(e) => setNewAchDesc(e.target.value)}
                placeholder="Brief context or ranking..."
                className="bg-white border-[#DCEAD2]"
              />
              <PillButton
                type="button"
                variant="primary"
                size="sm"
                onClick={handleAddAchievement}
                icon={<Plus className="size-3.5" />}
              >
                Add Achievement
              </PillButton>
            </div>
          )}
        </TabsContent>
        </div>
      </Tabs>
    </div>
  );
}
