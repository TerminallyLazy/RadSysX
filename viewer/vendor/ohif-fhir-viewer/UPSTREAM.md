# OHIF FHIR Viewer Data Source

Source: `https://github.com/node-on-fhir/ohif-fhir-viewer`

Pinned commit: `0935326fcc1eac519929734b061b5a6d645409b1`

Imported on: 2026-08-08

RadSysX vendors only the upstream FHIR R4 and SMART on FHIR data-source files. The
upstream ECG viewport, FHIRcast panel, developer tools, ZIP export, and layout are
not included because RadSysX already owns its OHIF mode and panels.

Local adaptations remove identifier-bearing diagnostic/query logs, reject patient
context and hidden preferences overrides from browser parameters/storage, encode
FHIR resource identifiers, and use the standard `launch openid fhirUser
patient/*.read` SMART scope. Browser-side DICOM writeback and dynamic SMART client
registration are disabled. The adapter and bundle wiring live outside this
directory in `viewer/assets` and `viewer/scripts`.

RadSysX scopes discovery and metadata caches to one SMART authorization,
pins the issuer when configured, and limits bearer use to the FHIR origin.
The app loads this module only on the SMART route with core interfaces from
`viewer/ohif-build/fhir-peer.patch`. Preserve the synthetic login, Binary and
GridFS checks in `viewer/scripts/test-fhir-datasource.mjs` when rebasing.
The viewer uses one-based frame numbers and skips invalid counts or counts
over 100,000 per instance.

License: MIT. See `LICENSE`.
