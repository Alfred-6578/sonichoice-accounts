"use client";

/**
 * Sidebar, mobile drawer and a slim header for the accounts app — and the
 * gate in front of all of it: nobody sees a page without signing in.
 *
 * The gate asks the accounts API who is signed in (GET /me). It guards the
 * screens, not the figures: the API refuses every call without a session
 * whatever this does.
 */

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Menu, RotateCw, WifiOff } from "lucide-react";
import AccountingSidebar from "@/components/Sidebar";
import { Avatar, CARD, PRIMARY, syne } from "@/components/shared";
import {
  consumeDeliberateSignOut,
  refreshSession,
  useCurrentUser,
  useSessionUnreachable,
} from "@/lib/directory";
import Link from "next/link";

export default function AccountingShell({
  children,
}: {
  children: React.ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const user = useCurrentUser();
  const unreachable = useSessionUnreachable();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (user !== null) return;
    const here = pathname + window.location.search;
    const remember = !consumeDeliberateSignOut() && here !== "/";
    router.replace(remember ? `/login?next=${encodeURIComponent(here)}` : "/login");
  }, [user, pathname, router]);

  /* The server couldn't be asked who this is. Not the same as signed out:
     sending them to sign in would only fail again there. */
  if (user === undefined && unreachable)
    return (
      <div className="min-h-screen bg-surface flex items-center justify-center px-4">
        <div className={`${CARD} p-6 max-w-sm w-full text-center`}>
          <WifiOff className="w-6 h-6 text-ink-subtle mx-auto" />
          <h1 className={`${syne.className} mt-3 text-lg font-bold text-ink`}>
            Can&apos;t reach the server
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Check your connection, then try again.
          </p>
          <button onClick={() => refreshSession()} className={`${PRIMARY} mt-5 w-full`}>
            <RotateCw className="w-4 h-4" />
            Try again
          </button>
        </div>
      </div>
    );

  /* Still asking the server, or on the way to /login. A blank surface rather
     than a spinner: it is usually gone in a moment. */
  if (!user) return <div className="min-h-screen bg-surface" />;

  return (
    <div className="min-h-screen bg-surface">
      {isOpen && (
        <div
          onClick={() => setIsOpen(false)}
          className="fixed inset-0 bg-ink/50 backdrop-blur-[2px] z-40 lg:hidden"
        />
      )}

      <AccountingSidebar isOpen={isOpen} setIsOpen={setIsOpen} user={user} />

      {/* MOBILE HEADER */}
      <header className="lg:hidden fixed top-0 inset-x-0 h-[60px] z-30 bg-surface-raised border-b border-border flex items-center gap-3 px-4">
        <button
          onClick={() => setIsOpen(true)}
          aria-label="Open menu"
          className="w-11 h-11 rounded-lg border border-border flex items-center justify-center text-ink-muted"
        >
          <Menu className="w-4.5 h-4.5" />
        </button>
        <div className={`${syne.className} flex-1 text-sm font-bold text-ink truncate`}>
          Sonichoice Accounts
        </div>
        <Link
          href="/profile"
          aria-label="Your profile"
          className="shrink-0 w-11 h-11 -mr-1 flex items-center justify-center"
        >
          <Avatar name={user.name} size="sm" />
        </Link>
      </header>

      <main className="lg:ml-[250px] px-4 tny:px-6 pt-[76px] lg:pt-10 pb-14">
        <div className="max-w-5xl mx-auto">{children}</div>
      </main>
    </div>
  );
}
