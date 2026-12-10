// Prints what a buyer's Verify reports for one file.
//   npm run check -- BT-2026-1183
import { loadDep, pinwire } from "./env.js";
const dep = loadDep();
const fileNo = process.argv[2] ?? dep.fileNo!;
const v = await pinwire().verify({ company: dep.companySlug!, fileNo });
console.log(`${fileNo}: ${v.ok ? "safe to pay" : "stop"}, ${v.checks.length} checks, ${v.timings.totalMs} ms`);
for (const c of v.checks) if (c.status !== "pass") console.log(`  ${c.status.padEnd(4)} ${c.id}: ${c.detail}`);
