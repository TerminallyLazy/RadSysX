import assert from "node:assert/strict";
import test from "node:test";

import { getAppMode, getPublicAppMode, isExperimentalImagingEnabled } from "../src/env.ts";

test("only an absent mode defaults to research", () => {
  delete process.env.RADSYSX_APP_MODE;
  delete process.env.NEXT_PUBLIC_RADSYSX_APP_MODE;
  assert.equal(getAppMode(), "research");
  assert.equal(getPublicAppMode(), "research");

  for (const invalid of ["", "  ", "development", "production"]) {
    process.env.NEXT_PUBLIC_RADSYSX_APP_MODE = invalid;
    assert.throws(getPublicAppMode, /RADSYSX_APP_MODE/);
    assert.throws(isExperimentalImagingEnabled, /RADSYSX_APP_MODE/);
  }
});

test("the server mode governs experimental routes independently of public settings", () => {
  process.env.NEXT_PUBLIC_RADSYSX_APP_MODE = " RESEARCH ";
  assert.equal(getPublicAppMode(), "research");
  for (const mode of ["pilot", "clinical"]) {
    process.env.RADSYSX_APP_MODE = " " + mode.toUpperCase() + " ";
    assert.equal(getAppMode(), mode);
    assert.equal(isExperimentalImagingEnabled(), false);
  }
  process.env.RADSYSX_APP_MODE = "";
  assert.throws(isExperimentalImagingEnabled, /RADSYSX_APP_MODE/);
});
