// @ts-check

(function radsysxFhirExtension() {
  if (!window.__RADSYSX_FHIR_VIEWER__) return;

  const url = new URL(document.currentScript.src);
  url.pathname = url.pathname.replace(/radsysx-fhir-extension\.js$/, "radsysx-fhir-datasource.js");
  let core;

  window.__RADSYSX_FHIR_EXTENSION__ = {
    id: "@ohif/fhir-viewer",
    registerCore(peer) {
      core = peer;
    },
    async preRegistration() {
      if (!window.__RADSYSX_LOAD_FHIR_DATASOURCE__) await import(url.href);
    },
    getDataSourcesModule() {
      if (!core?.DicomMetadataStore || !core.IWebApiDataSource || !core.classes?.MetadataProvider || !core.utils?.addAccessors) {
        throw new Error("The OHIF FHIR adapter needs the pinned core peer.");
      }
      return window.__RADSYSX_LOAD_FHIR_DATASOURCE__(core);
    },
  };
})();
