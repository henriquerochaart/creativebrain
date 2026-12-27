import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthCard } from "@/components/auth-card";
import { AuthForm } from "@/components/auth-form";
import { currentUser, signupsOpen } from "@/server/accounts";
import { dict } from "@/server/lang";
import { safeNext } from "@/lib/safe-next";

/** Open while BRAIN_SIGNUPS allows new accounts (the first account always); otherwise this is Login. */
export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { d } = await dict();
  const { next = "/" } = await searchParams;
  if (await currentUser()) redirect(safeNext(next));
  if (!(await signupsOpen())) redirect(`/login${next !== "/" ? `?next=${encodeURIComponent(next)}` : ""}`);
  return (
    <AuthCard pose="feliz" title={d.auth.register}>
      <AuthForm mode="register" next={next} />
      <Link href={`/login${next !== "/" ? `?next=${encodeURIComponent(next)}` : ""}`} className="mt-3 inline-flex h-11 items-center text-[17px] text-accent-ink">
        {d.auth.haveAccount}
      </Link>
    </AuthCard>
  );
}
