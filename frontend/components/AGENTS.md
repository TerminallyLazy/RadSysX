# Frontend Components DOX

## Purpose

- Own reusable React components, UI primitives, and research viewer components in the Next.js shell.

## Ownership

- Owns top-level components plus `core/`, `layouts/`, `modals/`, `providers/`, `toolbars/`, `ui/`, and `viewer/`.

## Local Contracts

- `core/CoreViewer.tsx`, `DicomViewer.tsx`, viewer toolbars, and upload/media controls are research/parity surfaces unless explicitly wired through clinical contracts.
- Research stacks use one stable list of image IDs. The advanced view shares one cached volume across three independently oriented multiplanar views and a 3D viewport. Release observers, tool bindings, synchronizers and the volume when ownership ends.
- Wait for a measurable viewport before mounting. Resize through the shared engine and release each mount on cancellation, setup failure or unmount. Tool changes must preserve the loaded images.
- The research analysis panel shows the actual selected input. Changing it cancels inference and discards stale results. Offer 2D PNG or 3D NPZ result downloads. Do not copy model outputs into unrelated viewports or infer alignment from dimensions alone.
- Clinical workflow UI belongs in login/worklist routes or the OHIF viewer extension, not in the legacy research viewer.
- Keep UI components free of hidden clinical authority such as inferred actor identity or local report persistence.

## Work Guidance

- Follow existing component style and Tailwind conventions.
- Use existing UI primitives before inventing new ones.
- Keep fixed-format viewer controls dimensionally stable across mobile and desktop.
- The research media panel passes its DOM ref to React Draggable, uses CSS for expansion, and constrains its position on drag and window resize.
- Stop capture when the device, connection or panel changes, including late permission grants. Only enabled microphone audio reaches the research bridge through `public/research-mic.js` at 16 kHz. Camera and screen capture stay local.

## Verification

- `npm run type-check --workspace frontend`

## Child DOX Index
