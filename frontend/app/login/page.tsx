"use client";

import { useRouter, useSearchParams } from "next/navigation";
import type { FormEvent } from "react";
import { Suspense, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Loader2 } from "lucide-react";

import { getLoginReturnPath } from "@/lib/env";
import { clinicalApi } from "@/lib/clinical/client";

const PERSONAS = [
  {
    username: "demo-radiologist",
    label: "Demo Radiologist",
    note: "Open studies, import files and draft reports.",
  },
  {
    username: "attending-radiologist",
    label: "Attending Radiologist",
    note: "Review and sign reports as a second radiologist.",
  },
  {
    username: "qa-reviewer",
    label: "QA Reviewer",
    note: "Read studies, reports and audit history.",
  },
];

function LoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [selectedUser, setSelectedUser] = useState(PERSONAS[0].username);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      await clinicalApi.localLogin({ username: selectedUser });
      router.replace(getLoginReturnPath(searchParams.get("next"), window.location.origin));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to start clinical session.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="grid min-h-screen place-items-center bg-[radial-gradient(ellipse_at_top,_#103044,_#07101d_62%)] px-4 py-6 text-slate-100 sm:py-12">
      <div className="w-full max-w-xl">
        <Link href="/" className="inline-flex items-center gap-2 py-2 text-sm text-cyan-200 hover:text-white">
          <ArrowLeft className="size-4" aria-hidden /> RadSysX home
        </Link>
        <div className="mt-3 rounded-2xl border border-slate-700 bg-slate-950/60 p-4 shadow-xl sm:p-8">
          <h1 id="account-heading" className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Choose a local account
          </h1>
          <p className="mt-2 text-sm leading-6 text-slate-300">
            Use these demo accounts with synthetic or deidentified studies only.
          </p>
          <form onSubmit={handleSubmit} className="mt-5 grid gap-3">
            <fieldset aria-labelledby="account-heading" className="grid min-w-0 gap-3" disabled={submitting}>
              {PERSONAS.map((persona) => {
                const checked = selectedUser === persona.username;
                return (
                  <label
                    key={persona.username}
                    className={`grid cursor-pointer gap-2 rounded-xl border px-4 py-3 focus-within:ring-2 focus-within:ring-cyan-200 transition ${
                      checked
                        ? "border-cyan-300/60 bg-cyan-300/10"
                        : "border-slate-800 bg-slate-950/70 hover:border-cyan-400/30"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <div className="text-base font-medium text-white">{persona.label}</div>
                        <div className="mt-1 text-sm text-slate-400">{persona.note}</div>
                      </div>
                      <input
                        type="radio"
                        name="persona"
                        checked={checked}
                        onChange={() => setSelectedUser(persona.username)}
                        className="size-4 shrink-0 accent-cyan-300"
                      />
                    </div>
                  </label>
                );
              })}
            </fieldset>

            {error && (
              <div role="alert" className="rounded-2xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="mt-2 inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-300 px-5 py-3 text-sm font-medium text-slate-950 transition hover:bg-cyan-200 disabled:cursor-wait disabled:opacity-70"
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {submitting ? "Signing in" : "Enter clinical workspace"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginContent />
    </Suspense>
  );
}
