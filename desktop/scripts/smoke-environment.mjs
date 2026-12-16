import fs from "node:fs";
import path from "node:path";
import { publicChildEnvironment } from "../src/environment.mjs";

export function smokeEnvironment(directory, database = path.join(directory, "clinical.db")) {
  const root = fs.realpathSync(directory);
  return {
    ...publicChildEnvironment(process.env),
    RADSYSX_APP_MODE: "pilot",
    RADSYSX_DESKTOP_ALLOW_TEST_SHUTDOWN: "1",
    RADSYSX_CLINICAL_DATABASE_URL: `sqlite:///${database.replaceAll("\\", "/")}`,
    RADSYSX_LOCAL_IMAGING_STORAGE_DIR: path.join(root, "local-imaging-data"),
    RADSYSX_AI_KEY_STORE_DIR: path.join(root, ".ai-secrets"),
    RADSYSX_AI_EVIDENCE_DIR: path.join(root, ".ai-evidence"),
    RADSYSX_SESSION_COOKIE_SECURE: "false",
  };
}
