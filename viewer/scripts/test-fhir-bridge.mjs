import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const script = fs.readFileSync(new URL("../assets/radsysx-fhir-extension.js", import.meta.url), "utf8");
const window = {};
vm.runInNewContext(script, { window });
assert.equal(window.__RADSYSX_FHIR_EXTENSION__, undefined);

window.__RADSYSX_FHIR_VIEWER__ = true;
const document = { currentScript: { src: "https://viewer.example/viewer/radsysx-fhir-extension.js?v=test" } };
vm.runInNewContext(script, { window, document, URL });
const bridge = window.__RADSYSX_FHIR_EXTENSION__;
assert.throws(() => bridge.getDataSourcesModule(), /pinned core peer/);
const core = {
  DicomMetadataStore: {},
  IWebApiDataSource: {},
  classes: { MetadataProvider: {} },
  utils: { addAccessors() {} },
};
bridge.registerCore(core);
window.__RADSYSX_LOAD_FHIR_DATASOURCE__ = peer => {
  assert.equal(peer, core);
  return [{ name: "fhir", type: "webApi" }];
};
await bridge.preRegistration();
assert.deepEqual(bridge.getDataSourcesModule(), [{ name: "fhir", type: "webApi" }]);
assert.equal(window["@ohif/core"], undefined);
