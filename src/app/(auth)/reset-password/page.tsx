"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Lock, ArrowRight, CheckCircle2, AlertCircle, Eye, EyeOff, Loader2 } from "lucide-react";
import { PillButton } from "@/components/ui/pill-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { evaluatePasswordStrength } from "@/lib/auth-utils";

function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const token = (searchParams.get("token") || "").trim();

  const [password, setPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [showPassword, setShowPassword] = React.useState(false);

  const [validatingToken, setValidatingToken] = React.useState(Boolean(token));
  const [tokenInvalidInfo, setTokenInvalidInfo] = React.useState<{
    code?: string;
    message: string;
  } | null>(
    token
      ? null
      : {
          code: "TOKEN_MISSING",
          message: "Reset token is missing or invalid. Please request a new reset link.",
        }
  );

  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [success, setSuccess] = React.useState(false);

  // Synchronous ref guard prevents double-clicks / Enter+click race from firing 2 POST requests
  const submittingRef = React.useRef(false);

  const passwordStrength = evaluatePasswordStrength(password);

  // Validate token on initial load before asking the user to type a new password
  React.useEffect(() => {
    if (!token) return;
    let active = true;

    fetch(`/api/auth/reset-password?token=${encodeURIComponent(token)}`, { cache: "no-store" })
      .then((res) => res.json().catch(() => null).then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!active) return;
        if (!ok || !data?.valid) {
          setTokenInvalidInfo({
            code: data?.code,
            message: data?.error || "This password reset link is invalid or has already been used.",
          });
        }
        setValidatingToken(false);
      })
      .catch(() => {
        if (active) setValidatingToken(false);
      });

    return () => {
      active = false;
    };
  }, [token]);

  // Redirect cleanly after success
  React.useEffect(() => {
    if (!success) return;
    const timer = setTimeout(() => {
      window.location.assign("/login?reset=success");
    }, 1500);
    return () => clearTimeout(timer);
  }, [success]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || success) return;

    setError(null);

    if (!token) {
      setTokenInvalidInfo({
        code: "TOKEN_MISSING",
        message: "Reset token is missing or invalid. Please request a new link.",
      });
      return;
    }

    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    if (passwordStrength.score < 2) {
      setError("Please choose a stronger password (8+ chars with uppercase/lowercase, number, or symbol).");
      return;
    }

    submittingRef.current = true;
    setLoading(true);

    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        if (data?.code === "TOKEN_USED" || data?.code === "TOKEN_EXPIRED" || data?.code === "TOKEN_INVALID") {
          setTokenInvalidInfo({
            code: data.code,
            message: data.error || "Invalid or previously used reset token.",
          });
        } else {
          setError(data?.error || `Failed to reset password (HTTP ${res.status}).`);
        }
        submittingRef.current = false;
        setLoading(false);
        return;
      }

      setSuccess(true);
      setLoading(false);
    } catch {
      setError("Network error occurred. Please try again.");
      submittingRef.current = false;
      setLoading(false);
    }
  };

  if (validatingToken) {
    return (
      <div className="min-h-[300px] flex flex-col items-center justify-center gap-3 text-muted-foreground text-sm">
        <Loader2 className="size-6 animate-spin text-primary" />
        <span>Validating your reset link...</span>
      </div>
    );
  }

  return (
    <div className="w-full space-y-6">
      <div className="space-y-1">
        <h1 className="font-heading text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
          Create New Password
        </h1>
        <p className="text-xs sm:text-sm text-muted-foreground">
          Ensure your new password meets institutional security requirements.
        </p>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl border border-danger/50 bg-danger/15 text-foreground text-xs flex items-center gap-2.5">
          <AlertCircle className="size-4 text-danger shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {success ? (
        <div className="p-6 rounded-2xl border border-success/40 bg-success/10 space-y-4 text-center">
          <div className="size-12 rounded-full bg-success/20 text-success flex items-center justify-center mx-auto">
            <CheckCircle2 className="size-6 text-success" />
          </div>
          <div className="space-y-1">
            <h3 className="font-heading text-lg font-bold text-foreground">Password Reset Complete</h3>
            <p className="text-xs text-muted-foreground">
              Your password has been securely updated. Redirecting to sign in...
            </p>
          </div>
          <Link href="/login?reset=success">
            <PillButton variant="primary" size="md" className="w-full justify-center">
              Sign In Now
            </PillButton>
          </Link>
        </div>
      ) : tokenInvalidInfo ? (
        <div className="p-6 rounded-2xl border border-danger/40 bg-danger/10 space-y-4 text-center">
          <div className="size-12 rounded-full bg-danger/20 text-danger flex items-center justify-center mx-auto">
            <AlertCircle className="size-6 text-danger" />
          </div>
          <div className="space-y-1.5">
            <h3 className="font-heading text-lg font-bold text-foreground">
              {tokenInvalidInfo.code === "TOKEN_USED"
                ? "Reset Link Already Used"
                : tokenInvalidInfo.code === "TOKEN_EXPIRED"
                ? "Reset Link Expired"
                : "Invalid Reset Link"}
            </h3>
            <p className="text-xs text-muted-foreground leading-relaxed">
              {tokenInvalidInfo.message}
            </p>
          </div>
          <div className="flex flex-col gap-2.5 pt-1">
            {tokenInvalidInfo.code === "TOKEN_USED" && (
              <Link href="/login">
                <PillButton variant="primary" size="md" className="w-full justify-center">
                  Sign In with Your Password
                </PillButton>
              </Link>
            )}
            <Link href="/forgot-password">
              <PillButton
                variant={tokenInvalidInfo.code === "TOKEN_USED" ? "secondary" : "primary"}
                size="md"
                className="w-full justify-center"
              >
                Request New Reset Link
              </PillButton>
            </Link>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-5">
          {/* New Password */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="new-password" className="text-xs font-semibold text-foreground/85 uppercase tracking-wider">
                New Password
              </Label>
              {password.length > 0 && (
                <span className="text-xs font-semibold" style={{ color: passwordStrength.color }}>
                  {passwordStrength.label}
                </span>
              )}
            </div>
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
              <Input
                id="new-password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Min. 8 characters"
                className="pl-10 pr-10 h-11 bg-white/[0.05] border-border bg-white/[0.05] text-foreground placeholder:text-muted-foreground/80 rounded-xl focus:border-ring"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>

            {/* Strength meter */}
            {password.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <div className="grid grid-cols-4 gap-1.5">
                  {[0, 1, 2, 3].map((index) => (
                    <div
                      key={index}
                      className="h-1 rounded-full transition-all duration-300"
                      style={{
                        backgroundColor:
                          index <= passwordStrength.score - 1
                            ? passwordStrength.color
                            : "var(--border)",
                      }}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Confirm Password */}
          <div className="space-y-1.5">
            <Label htmlFor="confirm-new-password" className="text-xs font-semibold text-foreground/85 uppercase tracking-wider">
              Confirm New Password
            </Label>
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
              <Input
                id="confirm-new-password"
                name="confirmPassword"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Repeat new password"
                className="pl-10 h-11 bg-white/[0.05] border-border bg-white/[0.05] text-foreground placeholder:text-muted-foreground/80 rounded-xl focus:border-ring"
              />
            </div>
            {confirmPassword.length > 0 && confirmPassword !== password && (
              <p className="text-[11px] text-danger">Passwords do not match.</p>
            )}
          </div>

          <PillButton
            type="submit"
            variant="primary"
            size="lg"
            disabled={loading || success}
            className="w-full justify-center text-sm font-semibold shadow-lg shadow-primary/20 cursor-pointer"
            icon={<ArrowRight className="size-4" />}
          >
            {loading ? "Updating Password..." : "Reset Password"}
          </PillButton>
        </form>
      )}
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <React.Suspense fallback={<div className="min-h-[420px] flex items-center justify-center text-muted-foreground">Loading password reset...</div>}>
      <ResetPasswordForm />
    </React.Suspense>
  );
}
