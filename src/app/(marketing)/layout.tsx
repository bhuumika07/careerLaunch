import * as React from "react";
import { cookies } from "next/headers";
import { Navbar } from "@/components/navbar";
import { Footer } from "@/components/footer";
import { getCurrentUser, SESSION_COOKIE_NAME } from "@/lib/session";

export default async function MarketingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const cookieStore = await cookies();
  const hasSessionCookie = Boolean(cookieStore.get(SESSION_COOKIE_NAME)?.value);
  const auth = hasSessionCookie ? await getCurrentUser().catch(() => null) : null;

  return (
    <div className="min-h-screen flex flex-col bg-transparent text-foreground selection:bg-amber selection:text-navy">
      <Navbar
        initialAuth={{
          isLoggedIn: Boolean(auth),
          role: auth?.user?.role || "student",
        }}
      />
      <main className="flex-1 flex flex-col">{children}</main>
      <Footer />
    </div>
  );
}
