import fs from "node:fs";
import {compareField} from "./evidence.mjs";
console.log(compareField(JSON.parse(fs.readFileSync(process.argv[2],"utf8"))));
