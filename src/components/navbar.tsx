"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Compass, Menu, X, ArrowRight } from "lucide-react";
import { PillButton } from "@/components/ui/pill-button";
import { cn } from "@/lib/utils";

const navLinks = [
  { label: "Home", href: "/" },
  { label: "Explore Opportunities", href: "/opportunities" },
  { label: "Platform", href: "/#platform" },
  { label: "How It Works", href: "/#how-it-works" },
];

export interface NavbarProps {
  initialAuth?: {
    isLoggedIn: boolean;
    role: string;
  };
}

export function Navbar({ initialAuth }: NavbarProps) {
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);
  const [isLoggedIn, setIsLoggedIn] = React.useState(initialAuth?.isLoggedIn ?? false);
  const [authLoading, setAuthLoading] = React.useState(false);
  const [userRole, setUserRole] = React.useState<string>(initialAuth?.role ?? "student");
  const initialSyncedRef = React.useRef(Boolean(initialAuth));

  React.useEffect(() => {
    if (initialAuth) {
      setIsLoggedIn(initialAuth.isLoggedIn);
      setUserRole(initialAuth.role || "student");
      setAuthLoading(false);
    }
  }, [initialAuth]);

  React.useEffect(() => {
    if (initialSyncedRef.current) {
      initialSyncedRef.current = false;
      return;
    }

    let isMounted = true;
    fetch("/api/auth/me", { cache: "no-store" })
      .then((res) => {
        if (res.ok) return res.json();
        return null;
      })
      .then((data) => {
        if (isMounted) {
          if (data && data.success && data.user) {
            setIsLoggedIn(true);
            setUserRole(data.user.role || "student");
          } else {
            setIsLoggedIn(false);
          }
          setAuthLoading(false);
        }
      })
      .catch(() => {
        if (isMounted) {
          setIsLoggedIn(false);
          setAuthLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [pathname]);

  const dashboardHref = userRole === "admin" ? "/admin/dashboard" : "/student/dashboard";

  const handleLogout = async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {}
    setIsLoggedIn(false);
    window.location.href = "/login";
  };

  return (
    <div className="fixed top-0 left-0 right-0 z-50 px-4 sm:px-6 pt-4 pointer-events-none">
      <header data-theme="light" className="max-w-7xl mx-auto pointer-events-auto bg-white/90 backdrop-blur-xl border border-[#DCEAD2] rounded-full px-4 py-2.5 shadow-lg shadow-[#173D32]/5 transition-all duration-300 text-[#173D32]">
        <div className="flex items-center justify-between gap-4">
          {/* Logo + Name */}
          <Link
            href="/"
            className="flex items-center gap-2.5 pl-2 pr-3 py-1 rounded-full group focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="flex items-center justify-center size-8 rounded-full bg-[#173D32] text-[#A3D977] font-bold shadow-xs">
              <Compass className="size-4.5 transition-transform duration-300 group-hover:rotate-45" />
            </div>
            <span className="font-heading font-bold text-base tracking-tight text-[#173D32] whitespace-nowrap">
              Career<span className="text-[#4E8C2B]">Launch</span>
            </span>
          </Link>

          {/* Desktop Nav Links */}
          <nav className="hidden lg:flex items-center gap-1">
            {navLinks.map((link) => {
              const isActive =
                link.href === "/"
                  ? pathname === "/"
                  : link.href.startsWith("/#")
                  ? false
                  : pathname === link.href;

              return (
                <Link
                  key={link.label}
                  href={link.href}
                  className={cn(
                    "text-xs xl:text-sm font-medium transition-all duration-200 rounded-full px-3.5 py-1.5 whitespace-nowrap",
                    isActive
                      ? "bg-[#EAF3E2] text-[#173D32] border border-[#C8DDB8] font-semibold shadow-2xs"
                      : "text-[#173D32]/75 hover:text-[#173D32] hover:bg-[#EAF3E2]/60"
                  )}
                >
                  {link.label}
                </Link>
              );
            })}
          </nav>

          {/* Right Action */}
          <div className="flex items-center gap-2.5 shrink-0">
            {authLoading ? (
              <div className="flex items-center gap-2">
                <div className="h-8 w-24 rounded-full bg-slate-200/70 animate-pulse" />
              </div>
            ) : isLoggedIn ? (
              <div className="flex items-center gap-2 shrink-0">
                <Link href={dashboardHref} className="inline-flex shrink-0">
                  <PillButton variant="primary" size="sm" className="font-semibold shadow-sm whitespace-nowrap">
                    Dashboard →
                  </PillButton>
                </Link>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="hidden sm:inline-flex items-center whitespace-nowrap shrink-0 text-xs font-semibold px-3.5 py-1.5 rounded-full border border-slate-200 text-slate-700 hover:text-danger hover:border-danger/40 hover:bg-danger/10 transition-colors cursor-pointer"
                >
                  Sign Out
                </button>
              </div>
            ) : (
              <>
                <Link href="/login" className="hidden sm:inline-flex whitespace-nowrap shrink-0 text-xs font-semibold px-3.5 py-1.5 rounded-full text-slate-700 hover:text-slate-900 hover:bg-slate-100 transition-colors">
                  Sign In
                </Link>
                <Link href="/register" className="hidden sm:inline-flex shrink-0">
                  <PillButton variant="primary" size="sm" className="font-semibold shadow-sm whitespace-nowrap">
                    Get Started
                  </PillButton>
                </Link>
              </>
            )}

            {/* Mobile Hamburger */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="lg:hidden flex items-center justify-center size-9 rounded-full text-sky-50/85 hover:text-sky-50 hover:bg-sky/10 transition-colors"
              aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
            >
              {mobileMenuOpen ? <X className="size-5" /> : <Menu className="size-5" />}
            </button>
          </div>
        </div>

        {/* Mobile Dropdown */}
        {mobileMenuOpen && (
          <div className="lg:hidden mt-3 pt-3 border-t border-sky/20 pb-2 px-2 space-y-1">
            {navLinks.map((link) => {
              const isActive =
                link.href === "/"
                  ? pathname === "/"
                  : link.href.startsWith("/#")
                  ? false
                  : pathname === link.href;

              return (
                <Link
                  key={link.label}
                  href={link.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className={cn(
                    "flex items-center justify-between text-sm px-4 py-2 rounded-xl transition-colors",
                    isActive
                      ? "bg-nav-active text-nav-active-foreground font-semibold"
                      : "text-sky-50/85 hover:text-sky-50 hover:bg-sky/10"
                  )}
                >
                  <span>{link.label}</span>
                  {isActive && <span className="size-1.5 rounded-full bg-navy" />}
                </Link>
              );
            })}
            {isLoggedIn ? (
              <div className="pt-2 flex flex-col gap-2">
                <Link
                  href={dashboardHref}
                  onClick={() => setMobileMenuOpen(false)}
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-full bg-primary text-primary-foreground font-semibold text-sm shadow-sm"
                >
                  <span>Go to Dashboard</span>
                  <ArrowRight className="size-4" />
                </Link>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="w-full text-center py-2 text-xs font-semibold rounded-full border border-danger/40 text-danger hover:bg-danger/10"
                >
                  Sign Out
                </button>
              </div>
            ) : (
              <div className="pt-2 flex flex-col gap-2">
                <Link
                  href="/login"
                  onClick={() => setMobileMenuOpen(false)}
                  className="w-full text-center py-2 text-sm text-sky-50 hover:underline"
                >
                  Sign In
                </Link>
                <Link
                  href="/register"
                  onClick={() => setMobileMenuOpen(false)}
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-full bg-primary text-primary-foreground font-semibold text-sm shadow-sm"
                >
                  <span>Get Started</span>
                  <ArrowRight className="size-4" />
                </Link>
              </div>
            )}
          </div>
        )}
      </header>
    </div>
  );
}

export default Navbar;
