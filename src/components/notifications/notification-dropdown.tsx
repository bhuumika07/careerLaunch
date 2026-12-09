"use client";

import * as React from "react";
import Link from "next/link";
import {
  Bell,
  Briefcase,
  Calendar,
  Sparkles,
  BookOpen,
  Users,
  CheckCheck,
  Check,
  ExternalLink,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { NotificationRecord } from "@/lib/db";
import { cachedFetchJson, getCachedJsonSnapshot, invalidateClientCache } from "@/lib/client/fastCache";

export function NotificationDropdown() {
  const cachedInit = getCachedJsonSnapshot<any>("/api/notifications");
  const [notifications, setNotifications] = React.useState<NotificationRecord[]>(
    cachedInit?.notifications || []
  );
  const [unreadCount, setUnreadCount] = React.useState<number>(cachedInit?.unreadCount || 0);
  const [open, setOpen] = React.useState(false);

  const fetchNotifs = React.useCallback(async (force = false) => {
    try {
      const res = await cachedFetchJson<any>("/api/notifications", {
        staleTimeMs: 45_000,
        forceRefresh: force,
        onRevalidate: (fresh) => {
          if (fresh?.success) {
            setNotifications(fresh.notifications || []);
            setUnreadCount(fresh.unreadCount || 0);
          }
        },
      });
      if (res.data?.success) {
        setNotifications(res.data.notifications || []);
        setUnreadCount(res.data.unreadCount || 0);
      }
    } catch {
      // ignore
    }
  }, []);

  React.useEffect(() => {
    fetchNotifs(false);
    const interval = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        fetchNotifs(true);
      }
    }, 60_000);
    return () => clearInterval(interval);
  }, [fetchNotifs]);

  const handleMarkAsRead = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await fetch(`/api/notifications/${id}/read`, { method: "POST" });
      invalidateClientCache("/api/notifications");
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, read: true } : n))
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch {
      // ignore
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await fetch("/api/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mark_all_read" }),
      });
      invalidateClientCache("/api/notifications");
      setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
      setUnreadCount(0);
    } catch {
      // ignore
    }
  };

  const getIcon = (type: string) => {
    switch (type) {
      case "application_update":
        return <Briefcase className="size-3.5 text-info" />;
      case "deadline_reminder":
        return <Calendar className="size-3.5 text-warning" />;
      case "matching_opportunity":
        return <Sparkles className="size-3.5 text-sky" />;
      case "learning_reminder":
        return <BookOpen className="size-3.5 text-info" />;
      case "new_applicant":
        return <Users className="size-3.5 text-success" />;
      default:
        return <Bell className="size-3.5 text-muted-foreground" />;
    }
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="View notifications"
          className="relative flex items-center justify-center size-9 rounded-full bg-[#FAFAF5] border border-[#DCEAD2] text-[#173D32]/80 hover:text-[#173D32] hover:border-[#A3D977] hover:bg-[#EAF3E2]/70 transition-all cursor-pointer outline-hidden"
        >
          <Bell className="size-4" />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[#173D32] text-[#A3D977] text-[10px] font-bold flex items-center justify-center ring-2 ring-white">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="end"
        className="w-80 sm:w-96 bg-white border border-[#DCEAD2] text-[#173D32] p-0 shadow-xl shadow-[#173D32]/10 rounded-2xl overflow-hidden"
        data-theme="light"
      >
        <div className="p-3.5 bg-[#FAFAF5] border-b border-[#DCEAD2] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="font-heading font-bold text-xs uppercase tracking-wider text-[#173D32]">
              Notifications
            </span>
            {unreadCount > 0 && (
              <span className="text-[10px] font-bold bg-[#EAF3E2] text-[#173D32] border border-[#C8DDB8] px-2 py-0.5 rounded-full">
                {unreadCount} unread
              </span>
            )}
          </div>
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={handleMarkAllRead}
              className="text-[11px] font-medium text-[#4E8C2B] hover:text-[#173D32] flex items-center gap-1 cursor-pointer transition-colors"
            >
              <CheckCheck className="size-3" /> Mark all read
            </button>
          )}
        </div>

        <div className="max-h-80 overflow-y-auto divide-y divide-[#DCEAD2]/60">
          {notifications.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#173D32]/55">
              No notifications yet.
            </div>
          ) : (
            notifications.slice(0, 6).map((notif) => (
              <div
                key={notif.id}
                className={`p-3.5 hover:bg-[#FAFAF5] transition-colors flex items-start justify-between gap-3 ${
                  !notif.read ? "bg-[#EAF3E2]/45" : ""
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <div className="size-7 rounded-lg bg-[#EAF3E2] border border-[#DCEAD2] flex items-center justify-center shrink-0 mt-0.5">
                    {getIcon(notif.type)}
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5">
                      <Link
                        href={notif.link || "/notifications"}
                        onClick={() => setOpen(false)}
                        className="text-xs font-semibold text-[#173D32] hover:text-[#4E8C2B] line-clamp-1"
                      >
                        {notif.title}
                      </Link>
                      {!notif.read && (
                        <span className="size-1.5 rounded-full bg-[#4E8C2B] shrink-0" />
                      )}
                    </div>
                    <p className="text-[11px] text-[#173D32]/70 line-clamp-2 leading-relaxed">
                      {notif.message}
                    </p>
                    <span className="text-[10px] text-[#173D32]/45 block">
                      {new Date(notif.createdAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                </div>

                {!notif.read && (
                  <Tooltip content="Mark as read" side="bottom">
                    <button
                      type="button"
                      onClick={(e) => handleMarkAsRead(notif.id, e)}
                      aria-label="Mark as read"
                      className="p-1 rounded-md text-[#173D32]/60 hover:text-[#173D32] hover:bg-[#EAF3E2] cursor-pointer transition-colors shrink-0"
                    >
                      <Check className="size-3.5" />
                    </button>
                  </Tooltip>
                )}
              </div>
            ))
          )}
        </div>

        <div className="p-2.5 bg-[#FAFAF5] border-t border-[#DCEAD2] text-center">
          <Link
            href="/notifications"
            onClick={() => setOpen(false)}
            className="text-xs text-[#4E8C2B] hover:text-[#173D32] font-semibold hover:underline inline-flex items-center gap-1"
          >
            View all notifications center &rarr;
          </Link>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default NotificationDropdown;
