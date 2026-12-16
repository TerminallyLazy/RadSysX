import type { WorklistRow } from "@/lib/clinical/contracts";

export const PAGE_SIZE = 25;

export function initialPage(rows: WorklistRow[], uid?: string) {
  const index = uid ? rows.findIndex(row => row.studyInstanceUID === uid) : 0;
  return Math.floor(Math.max(0, index) / PAGE_SIZE);
}

export function filterStudies(rows: WorklistRow[], query: string) {
  const terms = query.toLowerCase().trim().split(/\s+/);
  if (!terms[0]) return rows;
  return rows.filter(row => {
    const fields = [
      row.modality, row.description, row.patientRef, row.accessionNumber, row.studyInstanceUID,
      row.status.replaceAll("_", " "),
    ].join(" ").toLowerCase();
    return terms.every(term => fields.includes(term));
  });
}
