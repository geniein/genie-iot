import { initializePKI } from "./identity.mjs";
const [, , dir, host] = process.argv;
if (!dir || !host)
  throw Error("node init-pki.mjs <new-directory> <server-host>");
initializePKI(dir, host);
