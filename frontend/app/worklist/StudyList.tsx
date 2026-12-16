import { useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, FileSearch, Loader2, Search } from "lucide-react";
import type { WorklistRow } from "@/lib/clinical/contracts";
import { filterStudies, initialPage, PAGE_SIZE } from "./studies";

const updated = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

interface StudyListProps {
  rows: WorklistRow[];
  initialUid?: string;
  localImaging: boolean;
  inspectingUid: string | null;
  launchingUid: string | null;
  onInspect: (row: WorklistRow) => void;
  onOpen: (row: WorklistRow) => void;
}

export function StudyList({
  rows, initialUid, localImaging, inspectingUid, launchingUid, onInspect, onOpen,
}: StudyListProps) {
  const section = useRef<HTMLElement>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(() => initialPage(rows, initialUid));
  const matches = useMemo(() => filterStudies(rows, query), [rows, query]);
  const start = page * PAGE_SIZE;
  const end = Math.min(start + PAGE_SIZE, matches.length);
  const changePage = (next: number) => {
    setPage(next);
    if (section.current && section.current.getBoundingClientRect().top < 0) {
      section.current.scrollIntoView({ block: "start" });
    }
  };

  if (!rows.length) return <p role="status" className="py-8 text-slate-300">No studies are available yet.</p>;

  return (
    <section ref={section} aria-label="Studies" className="mt-4">
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 bg-[#0b1220] py-3">
        <label className="flex w-full min-w-0 items-center gap-2 rounded-lg border border-slate-700 bg-slate-950/60 px-3 focus-within:ring-2 focus-within:ring-cyan-300 sm:max-w-sm">
          <Search className="size-4 shrink-0 text-slate-400" aria-hidden />
          <input
            aria-label="Filter studies"
            type="search"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={query}
            onChange={event => { setQuery(event.target.value); changePage(0); }}
            placeholder="Study, patient, accession or status"
            className="min-w-0 flex-1 border-0 bg-transparent px-0 py-2.5 text-sm text-white placeholder:text-slate-400 focus:ring-0"
          />
        </label>
        <div className="flex items-center gap-2 text-sm text-slate-300">
          <span role="status" className="mr-1 tabular-nums">
            {matches.length ? `${start + 1}–${end} of ${matches.length} ${matches.length === 1 ? "study" : "studies"}` : "No matching studies"}
          </span>
          {matches.length > PAGE_SIZE && (
            <>
              <button type="button" aria-label="Previous page" disabled={!page} onClick={() => changePage(page - 1)}
                className="rounded-lg border border-slate-700 p-2 hover:bg-slate-800 disabled:opacity-40">
                <ChevronLeft className="size-5" aria-hidden />
              </button>
              <button type="button" aria-label="Next page" disabled={end === matches.length} onClick={() => changePage(page + 1)}
                className="rounded-lg border border-slate-700 p-2 hover:bg-slate-800 disabled:opacity-40">
                <ChevronRight className="size-5" aria-hidden />
              </button>
            </>
          )}
        </div>
      </div>
      <div className="divide-y divide-slate-700/70 rounded-xl bg-slate-950/60">
        {matches.slice(start, end).map(row => (
          <article
            data-testid="worklist-row"
            key={row.studyInstanceUID}
            className="grid min-w-0 scroll-mt-28 items-center gap-3 p-4 text-sm text-slate-300 [overflow-wrap:anywhere] md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] md:gap-6"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="rounded-md bg-cyan-300/10 px-2 py-1 text-xs font-medium text-cyan-200">{row.modality}</span>
                <h2 className="text-base font-medium text-white">{row.description}</h2>
              </div>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                <span>Accession {row.accessionNumber}</span>
                <span>Patient {row.patientRef.replace(/^Patient\//, "")}</span>
              </div>
              <details className="mt-1 text-xs leading-5 text-slate-400">
                <summary className="w-fit cursor-pointer py-1 hover:text-cyan-200">Study details</summary>
                <div>Study UID <span data-testid="study-uid">{row.studyInstanceUID}</span></div>
                <div>Archive {row.archiveRef}</div>
              </details>
            </div>
            <div className="grid gap-1">
              <span className="font-medium capitalize text-slate-100">{row.status.replaceAll("_", " ")}</span>
              <span>Priors {row.priorStudyUIDs.length} · Triage score {row.triageScore?.toFixed(2) ?? "unavailable"}</span>
              <time className="text-xs text-slate-400" dateTime={row.lastUpdatedAt}>Updated {updated.format(new Date(row.lastUpdatedAt))}</time>
            </div>
            <div className="flex flex-wrap gap-2 md:w-36 md:flex-col">
              {row.viewerSupported && (
                <button type="button" data-testid="open-viewer" disabled={launchingUid !== null}
                  onClick={() => onOpen(row)}
                  className="rounded-lg bg-cyan-300 px-4 py-2.5 font-semibold text-slate-950 hover:bg-cyan-200 disabled:cursor-wait disabled:opacity-60">
                  {launchingUid === row.studyInstanceUID ? "Launching…" : "Open viewer"}
                </button>
              )}
              {localImaging && row.archiveRef.startsWith("local://") && (
                <button type="button" data-testid="inspect-local-study" disabled={inspectingUid === row.studyInstanceUID}
                  onClick={() => onInspect(row)}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-cyan-300/30 px-3 py-2.5 font-medium text-cyan-100 hover:bg-cyan-300/10">
                  {inspectingUid === row.studyInstanceUID ? <Loader2 className="size-4 animate-spin" /> : <FileSearch className="size-4" />}
                  Inspect files
                </button>
              )}
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
