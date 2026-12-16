# OHIF Source Build DOX

## Purpose and ownership

Own the pinned OHIF source-build inputs: upstream commit, source patch, pnpm workspace policy, and frozen lockfile. The root npm workspace remains authoritative for RadSysX packages; this separate lockfile belongs only to the upstream OHIF build.

## Contracts

- Pin the OHIF commit and version in `source.json`. Both must match the checkout, including the version in `platform/app/package.json`. Do not install a second copy of `@ohif/app` through npm.
- Build browser code from the pinned source with the patched dependencies; never fall back to the npm package's prebuilt `dist`.
- No advisory suppressions. Exclude upstream documentation, CLI, Cypress, and rsbuild tooling that the production Rspack build does not use.
- Keep replacements explicit: `validate.js` uses the Social Tables security fork, and the ITK download utility uses the maintained XhmikosR decompressor.
- Apply `fhir-peer.patch` independently to the app initializer. Only the SMART extension receives the same OHIF metadata store, web API factory, metadata provider and sequence accessor used by the viewer.
- Changes to any input invalidate the generated source cache and the desktop viewer build.
- Regenerate the lockfile in the prepared source checkout, then copy it here and audit before committing. Do not edit lockfile versions by hand.

## Verification

- `npm run build --workspace viewer`
- `npm run audit:ohif --workspace viewer`
- `npm run test:fhir-bridge --workspace viewer`
- `npm run desktop:smoke:local-start`

- OHIF OIDC uses `oidc-client-ts` authorization-code flow with PKCE. Never ship the old `oidc-client.min.js` asset or restore implicit-flow fallback. Copy the maintained silent-callback bundle before building the service-worker manifest.

- `study-tools.patch` exposes the already-imported native viewport adapter through OHIF common utilities and adds a neutral rendered open-panel marker. Keep it independent of `source.patch` for upgradeable caches; include it in the build fingerprint. No private DICOM identifiers or new arbitrary command entry points are added.
