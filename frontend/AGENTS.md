# Frontend DOX

## Purpose

- Own the Next.js frontend shell for RadSysX, including the clinical worklist/login surface and research UI.

## Ownership

- Owns Next.js app routes, UI components, frontend libraries, styles, Tailwind/PostCSS/Next config, `schema.prisma`, and frontend package scripts.
- Child docs own route-level contracts, component boundaries, and frontend library rules.

## Local Contracts

- `schema.prisma` is a historical research reference. No active workspace build or clinical workflow requires a generated Prisma client.
- The clinical shell is `frontend/app/login/page.tsx` and `frontend/app/worklist/page.tsx`.
- `frontend/app/page.tsx` shows the server mode and links to the worklist and account chooser. The home page uses the shared `RadSysX-Logo-Light.png` asset.
- There is no supported Next.js `/viewer` fallback. The public clinical viewer route is served by the dedicated `viewer/` app through nginx.
- Clinical API usage should go through `@/lib/clinical/client`, which re-exports `@radsysx/clinical-web/client`.
- `frontend/lib/api.ts` remains a legacy prototype convenience surface, not the authoritative clinical client.
- Research-only upload/analyze flows must remain gated outside `pilot` and `clinical`.
- `hooks/useAppState.ts` owns the legacy research selection and viewport readiness. Derive image IDs and the load signal from the selection, explicit load action and mounted viewports.
- `proxy.ts` denies legacy `/uploads/` paths and guards BioMedParse rewrites at runtime. Exclude private research data from standalone output tracing.
- The root app layout should stay light for clinical/desktop routes; do not wrap the clinical shell in unused research-era providers or dependencies that can break Electron/Next hydration.

## Work Guidance

- Keep the clinical shell independent of remote fonts and stylesheets. Use system fonts when local Inter is unavailable.
- Use existing TypeScript strict-mode patterns.
- The shell uses React 19 and native ES modules. Keep one typed Tailwind configuration and a single PostCSS pipeline in `postcss.config.mjs`. The Next.js config is `next.config.mjs`. Keep it independent of the pinned OHIF runtime. Run the ESLint CLI with the workspace flat config in `eslint.config.mjs`.
- Use the workspace TypeScript 6 compiler and the matching Cornerstone 5 core, loader and tools with npm peer resolution enabled. The pinned clinical OHIF runtime has its own dependency tree.
- Keep clinical pages study-centric and backend-authoritative.
- Keep research viewer components separate from clinical launch/worklist flow.
- Do not send DICOM bytes directly from the browser to third-party AI services in `pilot` or `clinical`.

## Verification

- `npm test --workspace frontend` runs synthetic research regressions without live providers or devices.
- `npm run lint --workspace frontend -- --max-warnings 0`
- `npm run type-check --workspace frontend` generates Next.js types before invoking TypeScript. Keep the generated declarations ignored.
- `npm run build --workspace frontend`

## Child DOX Index

- `frontend/app/AGENTS.md`: Next.js route contracts.
- `frontend/components/AGENTS.md`: reusable UI and research viewer components.
- `frontend/lib/AGENTS.md`: frontend clients, env helpers, services, hooks, and utilities.

## Dependency security

- Browser builds use native Web Crypto through imaging dependencies; do not restore the unused `crypto-browserify` polyfill and its elliptic dependency. Node-only crypto references in browser codecs remain disabled.

- Keep Next.js security reminders enabled. Project-specific guidance lives here, with general framework rules disabled through `agentRules`. The installed Next CLI maintains the upgrade block below.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
