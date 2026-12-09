"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  User,
  FileText,
  ClipboardCheck,
  Briefcase,
  Send,
  Map,
  BookOpen,
  Users,
  Microscope,
  GraduationCap,
  PlusCircle,
  Inbox,
  Search,
  Calendar,
  BookMarked,
  BarChart3,
  Shield,
  Settings,
  FileEdit,
  LogOut,
  ChevronLeft,
  ChevronRight,
  Compass,
  Award,
  Sparkles,
  Layers,
  Target,
  MessageSquare,
} from "lucide-react";
import { navConfig, type Role } from "./nav-config";
import { clearClientCache, prefetchJson } from "@/lib/client/fastCache";
import { cn } from "@/lib/utils";

const PREFETCH_ENDPOINTS: Record<string, string[]> = {
  "/student/dashboard": [
    "/api/profile/student?summary=1",
    "/api/student/applications",
    "/api/student/saved",
    "/api/student/recommended?limit=10",
  ],
  "/opportunities": [
    "/api/opportunities?page=1&limit=20",
    "/api/student/saved",
  ],
  "/student/recommended": ["/api/student/recommended?limit=24"],
  "/student/skill-gap": ["/api/student/recommended?limit=24", "/api/student/saved"],
  "/student/interview-prep": ["/api/student/recommended?limit=24", "/api/student/saved"],
  "/student/saved": ["/api/student/saved"],
  "/student/applications": ["/api/student/applications"],
  "/student/profile": ["/api/profile/student"],
};

const iconMap: Record<string, React.ComponentType<{ className?: string }>> = {
  LayoutDashboard,
  User,
  FileText,
  ClipboardCheck,
  Briefcase,
  Send,
  Map,
  BookOpen,
  Users,
  Microscope,
  GraduationCap,
  PlusCircle,
  Inbox,
  Search,
  Calendar,
  BookMarked,
  BarChart3,
  Shield,
  Settings,
  FileEdit,
  Compass,
  Award,
  Sparkles,
  Layers,
  Target,
  MessageSquare,
};

export interface SidebarProps {
  role: Role;
  className?: string;
}

const SIDEBAR_PINNED_KEY = "cl_sidebar_pinned";

function subscribeSidebar(callback: () => void) {
  if (typeof window !== "undefined") {
    window.addEventListener("storage", callback);
  }
  return () => {
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", callback);
    }
  };
}

function getSidebarPinnedSnapshot(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(SIDEBAR_PINNED_KEY) === "true";
  } catch {
    return false;
  }
}

function getSidebarServerSnapshot(): boolean {
  return false;
}

export function Sidebar({ role, className }: SidebarProps) {
  const pathname = usePathname();
  const isPinned = React.useSyncExternalStore(
    subscribeSidebar,
    getSidebarPinnedSnapshot,
    getSidebarServerSnapshot
  );
  const [isHovered, setIsHovered] = React.useState(false);
  const [, forceRender] = React.useReducer((x) => x + 1, 0);

  const isExpanded = isPinned || isHovered;
  const isCollapsed = !isExpanded;

  const togglePinSidebar = () => {
    try {
      const next = !getSidebarPinnedSnapshot();
      localStorage.setItem(SIDEBAR_PINNED_KEY, String(next));
      window.dispatchEvent(new Event("storage"));
      forceRender();
    } catch {
      // Ignore localStorage access errors
    }
  };

  const navItems = navConfig[role] ?? [];

  return (
    <div
      className={cn(
        "relative h-screen shrink-0 transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] z-40",
        isExpanded ? "w-[260px]" : "w-16",
        className
      )}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <aside
        className="flex flex-col justify-between h-screen w-full bg-white border-r border-[#DCEAD2] text-[#173D32] shadow-[4px_0_24px_rgba(23,61,50,0.03)] select-none overflow-hidden"
        aria-label="Sidebar navigation"
      >
        {/* Top Header */}
        <div className="flex flex-col">
          <div className="flex items-center justify-between h-16 px-3.5 border-b border-[#DCEAD2]">
            <Link
              href={`/${role}/dashboard`}
              className="flex items-center gap-2.5 group focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring rounded-full shrink-0"
            >
              <div className="flex items-center justify-center size-9 rounded-full bg-[#173D32] text-[#A3D977] shrink-0 font-bold shadow-xs">
                <Compass className="size-4.5 transition-transform duration-300 group-hover:rotate-45" />
              </div>
              <div
                className={cn(
                  "flex flex-col pr-1 transition-all duration-200 ease-out",
                  isExpanded
                    ? "opacity-100 translate-x-0"
                    : "opacity-0 -translate-x-2 pointer-events-none"
                )}
              >
                <span className="font-heading font-bold text-base tracking-tight text-[#173D32] whitespace-nowrap leading-tight">
                  Career<span className="text-[#4E8C2B]">Launch</span>
                </span>
                <span className="text-[10px] uppercase font-semibold tracking-wider text-[#173D32]/55 -mt-0.5 whitespace-nowrap">
                  {role} portal
                </span>
              </div>
            </Link>

            <button
              type="button"
              onClick={togglePinSidebar}
              title={isPinned ? "Auto-collapse on mouse leave" : "Pin sidebar open"}
              aria-label={isPinned ? "Unpin sidebar" : "Pin sidebar open"}
              tabIndex={isExpanded ? 0 : -1}
              className={cn(
                "flex items-center justify-center size-7 rounded-full border border-[#DCEAD2] bg-[#FAFAF5] text-[#173D32]/70 hover:text-[#173D32] hover:bg-[#EAF3E2] hover:border-[#A3D977] transition-all duration-200 cursor-pointer shrink-0",
                isExpanded
                  ? "opacity-100 scale-100"
                  : "opacity-0 scale-90 pointer-events-none"
              )}
            >
              {isPinned ? <ChevronLeft className="size-3.5" /> : <ChevronRight className="size-3.5" />}
            </button>
          </div>

          {/* Navigation list */}
          <nav className="p-2.5 space-y-1 overflow-y-auto overflow-x-hidden max-h-[calc(100vh-8rem)]">
            {navItems.map((item) => {
              const IconComponent = iconMap[item.icon] || LayoutDashboard;
              const isActive =
                pathname === item.href ||
                (item.href !== `/${role}/dashboard` && pathname.startsWith(item.href));

              return (
                <Link
                  key={item.href}
                  href={item.href}
                  title={isCollapsed ? item.label : undefined}
                  onMouseEnter={() => {
                    const targets = PREFETCH_ENDPOINTS[item.href];
                    if (targets) {
                      targets.forEach((u) => prefetchJson(u, 45_000));
                    }
                  }}
                  className={cn(
                    "group flex items-center gap-3 px-[12px] py-2.5 text-sm font-medium transition-colors duration-150 cursor-pointer rounded-xl",
                    isActive
                      ? "bg-[#EAF3E2] text-[#173D32] border border-[#C8DDB8] font-semibold shadow-2xs"
                      : "text-[#173D32]/70 hover:text-[#173D32] hover:bg-[#FAFAF5] border border-transparent"
                  )}
                >
                  <IconComponent
                    className={cn(
                      "size-[18px] shrink-0 transition-colors",
                      isActive
                        ? "text-[#4E8C2B]"
                        : "text-[#173D32]/55 group-hover:text-[#4E8C2B]"
                    )}
                  />
                  <span
                    className={cn(
                      "whitespace-nowrap transition-all duration-200 ease-out",
                      isExpanded
                        ? "opacity-100 translate-x-0"
                        : "opacity-0 -translate-x-1.5 pointer-events-none"
                    )}
                  >
                    {item.label}
                  </span>
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Bottom section with Sign Out */}
        <div className="p-2.5 border-t border-[#DCEAD2] bg-[#FAFAF5]/80">
          <button
            type="button"
            onClick={async () => {
              clearClientCache();
              try {
                await fetch("/api/auth/logout", { method: "POST" });
              } catch {}
              // Also explicitly remove client-readable cookies
              document.cookie = "cl_session=; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT;";
              document.cookie = "cl_role=; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT;";
              window.location.href = "/login";
            }}
            title={isCollapsed ? "Sign Out" : undefined}
            className="w-full flex items-center gap-3 px-[12px] py-2.5 text-sm font-medium text-[#173D32]/70 hover:text-[#173D32] hover:bg-[#EAF3E2] border border-transparent hover:border-[#C8DDB8] rounded-xl transition-colors cursor-pointer"
          >
            <LogOut className="size-[18px] shrink-0" />
            <span
              className={cn(
                "whitespace-nowrap transition-all duration-200 ease-out",
                isExpanded
                  ? "opacity-100 translate-x-0"
                  : "opacity-0 -translate-x-1.5 pointer-events-none"
              )}
            >
              Sign Out
            </span>
          </button>
        </div>
      </aside>
    </div>
  );
}

export default Sidebar;
