import assert from "node:assert/strict";
import test from "node:test";
import { filterStudies, initialPage, PAGE_SIZE } from "../app/worklist/studies.ts";

const rows = Array.from({ length: PAGE_SIZE * 2 + 1 }, (_, index) => ({
  studyInstanceUID: `2.25.${index + 100}`,
  patientRef: `Patient/synthetic-${index}`,
  accessionNumber: `ACC-${index}`,
  description: index % 2 ? "Follow-up" : "Baseline",
  modality: index % 2 ? "MR" : "CT",
  status: index % 2 ? "in_review" : "new",
  archiveRef: "internal-only",
}));

test("worklist matching preserves triage order across pages and excludes internal archive paths", () => {
  assert.equal(filterStudies(rows, "   "), rows);
  assert.deepEqual(filterStudies(rows, "  review   MR "), rows.filter(row => row.modality === "MR"));
  for (const query of ["synthetic-17", "acc-17", "2.25.117", "mr follow-up acc-17"]) {
    assert.deepEqual(filterStudies(rows, query), [rows[17]]);
  }
  assert.deepEqual(filterStudies(rows, "internal-only"), []);
  assert.deepEqual(filterStudies(rows, "ct review"), []);
});

test("post-import navigation opens the correct page or falls back to the first", () => {
  for (const index of [0, PAGE_SIZE - 1, PAGE_SIZE, rows.length - 1]) {
    const page = initialPage(rows, rows[index].studyInstanceUID);
    assert.ok(rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).includes(rows[index]));
  }
  assert.equal(initialPage(rows, "unknown"), 0);
  assert.equal(initialPage([]), 0);
});
