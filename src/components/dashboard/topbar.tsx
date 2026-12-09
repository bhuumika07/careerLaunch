"use client";

import * as React from "react";
import Link from "next/link";
import { Bell, Search, User, Settings, LogOut, ChevronDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NotificationDropdown } from "@/components/notifications/notification-dropdown";
import { clearClientCache } from "@/lib/client/fastCache";
import { cn } from "@/lib/utils";

export interface TopbarProps {
  title?: string;
  role: string;
  className?: string;
}

export function Topbar({ title, role, className }: TopbarProps) {
  const displayTitle =
    title ||
    `${role.charAt(0).toUpperCase() + role.slice(1)} Dashboard`;

  return (
    <header
      data-theme="light"
      className={cn(
        "h-16 shrink-0 flex items-center justify-between px-6 bg-white/85 backdrop-blur-xl border-b border-[#DCEAD2] text-[#173D32] sticky top-0 z-20",
        className
      )}
    >
      {/* Left: Page Title */}
      <div className="flex items-center gap-3">
        <h1 className="font-heading text-lg font-bold tracking-tight text-[#173D32]">
          {displayTitle}
        </h1>
      </div>

      {/* Right: Search, Notifications, Avatar */}
      <div className="flex items-center gap-3 sm:gap-3.5">
        {/* Small Search Bar */}
        <div className="relative hidden sm:block w-48 md:w-64">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-[#173D32]/50" />
          <input
            type="text"
            placeholder="Search..."
            className="w-full h-9 pl-9 pr-3.5 rounded-full bg-[#FAFAF5] border border-[#DCEAD2] text-xs text-[#173D32] placeholder:text-[#173D32]/45 focus:outline-hidden focus:bg-white focus:border-[#A3D977] focus:ring-2 focus:ring-[#A3D977]/35 transition-all"
          />
        </div>

        {/* Notification Bell Dropdown */}
        <NotificationDropdown />

        {/* User Avatar Dropdown */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex items-center gap-2 pl-1.5 pr-3 py-1 rounded-full bg-[#FAFAF5] border border-[#DCEAD2] hover:border-[#A3D977] hover:bg-[#EAF3E2]/70 transition-all cursor-pointer outline-hidden"
            >
              <div className="size-7 rounded-full bg-[#173D32] text-[#A3D977] flex items-center justify-center font-bold text-xs shadow-2xs">
                {role.slice(0, 2).toUpperCase()}
              </div>
              <span className="hidden md:inline-block text-xs font-semibold text-[#173D32] capitalize">
                {role}
              </span>
              <ChevronDown className="size-3.5 text-[#173D32]/60" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-48 bg-white border border-[#DCEAD2] text-[#173D32] p-1.5 shadow-xl shadow-[#173D32]/10 rounded-2xl"
            data-theme="light"
          >
            <DropdownMenuLabel className="text-[11px] text-[#173D32]/60 px-2.5 py-1.5 uppercase tracking-wider font-semibold">
              My Account
            </DropdownMenuLabel>
            <DropdownMenuSeparator className="bg-[#DCEAD2] my-1" />
            <DropdownMenuItem asChild>
              <Link
                href={`/${role}/profile`}
                className="flex items-center gap-2 px-2.5 py-1.5 text-sm rounded-xl text-[#173D32] hover:bg-[#EAF3E2] focus:bg-[#EAF3E2] cursor-pointer transition-colors"
              >
                <User className="size-4 text-[#4E8C2B]" />
                Profile
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link
                href={`/${role}/settings`}
                className="flex items-center gap-2 px-2.5 py-1.5 text-sm rounded-xl text-[#173D32] hover:bg-[#EAF3E2] focus:bg-[#EAF3E2] cursor-pointer transition-colors"
              >
                <Settings className="size-4 text-[#4E8C2B]" />
                Settings
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator className="bg-[#DCEAD2] my-1" />
            <DropdownMenuItem
              onClick={async () => {
                clearClientCache();
                try {
                  await fetch("/api/auth/logout", { method: "POST" });
                } catch {}
                document.cookie = "cl_session=; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT;";
                document.cookie = "cl_role=; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT;";
                window.location.href = "/login";
              }}
              className="flex items-center gap-2 px-2.5 py-1.5 text-sm rounded-xl text-[#173D32] hover:bg-[#EAF3E2] focus:bg-[#EAF3E2] cursor-pointer transition-colors"
            >
              <LogOut className="size-4 text-[#173D32]/75" />
              Sign Out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}

export default Topbar;
