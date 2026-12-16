# Frontend App Routes DOX

## Purpose

- Own Next.js route files for the RadSysX shell.

## Ownership

- Owns `layout.tsx`, `page.tsx`, `login/`, `worklist/`, route assets, and child route handlers under `api/`.

## Local Contracts

- The shared layout supplies the document title and single main landmark, uses the local font stack and leaves vertical scrolling available on small displays.
- Read the mode on the server for each home request. Both account and worklist links lead to the clinical shell. Do not present account selection as a research tool.
- `worklist/StudyList.tsx` and `worklist/studies.ts` filter only the already-authorized rows in memory. Keep the query out of URLs, storage and logs. Preserve server order and render 25 studies per page. Reopen the page containing the first imported study after refreshing. Keep technical UIDs in expandable details.
- `/login` establishes local seeded clinical sessions through the backend.
- `/worklist` is the clinical launch surface and must create opaque imaging launch sessions through the backend.
- `/worklist` may expose local imaging import and imported-study inspection/analysis controls when backend platform config enables them; native picker, browser input, drag-and-drop imports, ZIP archive submissions, asset summaries, technical analysis, NIFTI slice navigation including paired `.hdr/.img`, NRRD analysis, and preview thumbnails must go through the backend local imaging contract.
- Display **Open viewer** only when the backend row has `viewerSupported`. For local files offer inspection while local imaging is enabled. Never infer launch eligibility from modality or description.
- Only display worklist import actions for a signed session with `study.import` and a runtime with local imaging enabled. Inspection is a separate read permission.
- In Electron, `/worklist` should prefer `window.radsysxDesktop.importLocalImaging` for native file/folder imports so selected paths and bytes stay in Electron main and upload directly to the backend local imaging import contract with the backend-issued session cookie.
- `/worklist` may consume `sessionStorage["radsysx.localStart.inspectStudyUid"]` set by the Electron OHIF local-start screen so non-DICOM local imports can fall back into the existing local asset inspection panel without adding a Next.js `/viewer` fallback.
- `/worklist` may show the BioMedParse integration demo panel only when the backend capability endpoint reports `RADSYSX_BIOMEDPARSE_DEMO_ENABLED=1`. This panel must remain a research/demo preview artifact path, not a clinical DICOM SEG persistence path.
- `window.radsysxDesktop.selectLocalImagingFiles` may remain a compatibility fallback, but should not be the normal native desktop path for larger imaging folders because it returns selected file bytes through renderer IPC.
- Browser drag-and-drop may recurse through Chromium directory entries and preserve relative paths as `radsysxRelativePath`; never preserve absolute local paths or route dropped bytes through research-only upload handlers.
- `/` may help select or explain surfaces, but must not become a clinical viewer runtime.
- Do not add a Next.js `/viewer` route for clinical fallback.
- Route copy and behavior must preserve the distinction between research and governed clinical modes.

## Work Guidance

- Redirect unauthenticated clinical users to `/login` through backend session checks.
- Keep worklist launch URLs opaque and backend-issued. Login returns must stay on the current origin.
- Abort worklist and inspection reads on unmount. Switching or closing a study and starting an import cancel the previous inspection and analysis. Authenticated previews are direct browser requests with image optimization disabled. Keep the whole slice visible.
- Keep client-side state secondary to backend contracts.

## Verification

- `npm run type-check --workspace frontend`
- `npm run desktop:smoke:local-start-nondicom` when changing the worklist auto-inspection fallback from the OHIF local-start screen.

## Child DOX Index

- `frontend/app/api/AGENTS.md`: research-only Next route handlers.
