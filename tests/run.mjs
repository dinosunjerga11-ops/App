import { runUnit } from "./unit.mjs";
import { runE2E } from "./e2e.mjs";

console.log("unit");
const unitFailures = await runUnit();
console.log("\nend-to-end");
const e2eFailures = await runE2E();

const total = unitFailures + e2eFailures;
console.log(total === 0 ? "\nall tests passed" : `\n${total} test(s) failed`);
process.exit(total === 0 ? 0 : 1);
