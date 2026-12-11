// Seeds the demo world. Steps (run in order, each is idempotent-ish):
//   npm run seed -- morse      create Brindlemoor Title's Morse publication + collections + staff cap
//   npm run deploy             (Arc contracts, registry entry, verified flag)
//   npm run seed -- identity   publish the identity doc linking Morse → Arc
//   npm run seed -- closing    publish closing BT-2026-1182 to Walrus and pin it on Arc
//   npm run seed -- emails     write the real and the scam email for the demo
//   npm run seed -- pool [n]   open n fresh demo invoices (default 8) and record them as the demo pool:
//                              each visitor is handed the first one still unpaid, so one judge paying
//                              never leaves the next one a spent invoice
import { writeFileSync, mkdirSync } from "node:fs";
import { Pinwire, morseContext, publisherSession, createCompanyPublication, issueStaffCap, getPin } from "pinwire-sdk";
import { sui, evm, SUI_NET, ARC_NET, ROOT, loadDep, saveDep, wallet, json } from "./env.js";
import { closingInstructions, demoEmails, nextFileNo } from "./demo-data.js";

const step = process.argv[2];
const d = loadDep();
d.companySlug ??= "brindlemoor";
d.companyName ??= "Brindlemoor Title & Escrow";
d.fileNo ??= "BT-2026-1182";

if (step === "morse") {
  const ctx = morseContext(SUI_NET);
  const owner = publisherSession(ctx, sui.owner);
  if (!d.publicationId) {
    d.morseSlug = `brindlemoor-${Date.now().toString(36)}`;
    const pub = await createCompanyPublication(owner, d.companyName!, d.morseSlug);
    Object.assign(d, { publicationId: pub.publicationId, ownerCapId: pub.ownerCapId, ownerPublisherCapId: pub.publisherCapId });
    saveDep(d);
    console.log("publication", pub);
  }
  if (!d.staffPublisherCapId) {
    const cap = await issueStaffCap(owner, d.publicationId!, d.ownerCapId!, sui.staff.toSuiAddress());
    d.staffPublisherCapId = cap.publisherCapId;
    saveDep(d);
    console.log("staff cap", cap);
  }
  console.log(json(d));
} else if (step === "identity") {
  const p = new Pinwire({ sui: SUI_NET, arc: ARC_NET, registry: d.registry! });
  const r = await p.publishIdentity(p.publisher(sui.owner), {
    publicationId: d.publicationId!,
    publisherCapId: d.ownerPublisherCapId!,
    identity: {
      schema: "pinwire/identity@1",
      slug: d.companySlug!,
      name: d.companyName!,
      arcNetwork: ARC_NET,
      registry: d.registry!,
      payContract: d.payContract!,
      arcAdmin: evm.title.address,
      arcGuardian: evm.guardian.address,
    },
  });
  console.log("identity", json(r));
} else if (step === "closing") {
  const p = new Pinwire({ sui: SUI_NET, arc: ARC_NET, registry: d.registry! });
  // published by the closing officer (staff cap), pinned by the company's Arc key
  const r = await p.publishInstructions(p.publisher(sui.staff), wallet(p, "title"), {
    publicationId: d.publicationId!,
    publisherCapId: d.staffPublisherCapId!,
    instructions: closingInstructions(d, ARC_NET, evm.escrow.address),
  });
  console.log("closing", json({ morse: r.morse, arcTx: r.arc.hash }));
} else if (step === "emails") {
  // templates: each page fills {{FILE}} with the invoice it shows, so one pair serves the whole pool
  const { real, fake } = demoEmails({ ...d, fileNo: "{{FILE}}" }, evm.escrow.address, evm.attacker.address);
  for (const app of ["site", "brindlemoor"]) {
    const dir = `${ROOT}apps/${app}/public/demo${SUI_NET === "mainnet" ? "/mainnet" : ""}`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/email-real.txt`, real);
    writeFileSync(`${dir}/email-fake.txt`, fake);
    console.log("wrote", `${dir}/email-{real,fake}.txt`);
  }
} else if (step === "pool") {
  const n = Number(process.argv[3] ?? 8);
  const p = new Pinwire({ sui: SUI_NET, arc: ARC_NET, registry: d.registry! });
  // keep pool invoices nobody has paid yet; drop the spent ones
  const keep: string[] = [];
  for (const f of d.demoFiles ?? []) {
    const pin = await getPin(p.arc, d.payContract!, f);
    if (pin.active.exists && pin.active.paid === 0n && !pin.active.closed && !pin.active.frozen) keep.push(f);
  }
  let cur = d;
  for (let i = 0; i < n; i++) {
    const next = { ...cur, fileNo: nextFileNo(cur.fileNo) };
    const t0 = Date.now();
    const r = await p.publishInstructions(p.publisher(sui.staff), wallet(p, "title"), {
      publicationId: next.publicationId!,
      publisherCapId: next.staffPublisherCapId!,
      instructions: closingInstructions(next, ARC_NET, evm.escrow.address),
    });
    keep.push(next.fileNo!);
    cur = { ...next, demoFiles: [...keep] };
    saveDep(cur); // after each one, so a failure halfway keeps what was opened
    console.log(`opened ${next.fileNo} in ${((Date.now() - t0) / 1000).toFixed(1)} s  arc ${r.arc.hash}`);
  }
  console.log("demo pool:", keep.join(", "));
} else {
  console.log("usage: npm run seed -- morse | identity | closing | emails | pool [n]");
}
