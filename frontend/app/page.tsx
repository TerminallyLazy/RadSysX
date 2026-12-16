import Image from "next/image";
import Link from "next/link";
import { connection } from "next/server";
import { ArrowRight, UserRound } from "lucide-react";
import logo from "../../RadSysX-Logo-Light.png";
import { getAppMode } from "@/lib/env";

export default async function Page() {
  await connection();
  const mode = getAppMode();

  return (
    <div className="grid min-h-screen place-items-center bg-[radial-gradient(ellipse_at_top,_#103044,_#07101d_62%)] px-5 py-10 text-slate-100">
      <section className="w-full max-w-2xl">
        <div className="flex items-center justify-between gap-4 border-b border-slate-700 pb-5">
          <Image src={logo} alt="RadSysX" width={166} className="h-auto w-32 sm:w-44" />
          <span className="text-xs font-medium uppercase tracking-widest text-cyan-200">{mode} mode</span>
        </div>
        <h1 className="mt-10 text-3xl font-semibold tracking-tight text-white sm:text-5xl">
          Imaging workspace
        </h1>
        <p className="mt-4 max-w-xl text-base leading-7 text-slate-300">
          Select a study from the worklist to review DICOM images and reports in OHIF.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-3">
          <Link href="/worklist" className="inline-flex items-center gap-4 rounded-xl bg-cyan-300 px-5 py-3 font-semibold text-slate-950 hover:bg-cyan-200">
            Open worklist <ArrowRight className="size-5" aria-hidden />
          </Link>
          <Link href="/login" className="inline-flex items-center gap-2 rounded-xl border border-slate-600 px-5 py-3 text-slate-100 hover:bg-slate-800">
            <UserRound className="size-5" aria-hidden /> Choose account
          </Link>
        </div>
        <p className="mt-10 border-t border-slate-700 pt-5 text-sm leading-6 text-slate-400">
          {mode === "research"
            ? "Research tools are experimental. Use synthetic or deidentified studies. Worklist access requires a separate clinical session."
            : "Local demo accounts are for testing with synthetic or deidentified studies."}
        </p>
      </section>
    </div>
  );
}
