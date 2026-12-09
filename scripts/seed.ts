// Seeds the demo world. Steps (run in order, each is idempotent-ish):
//   npm run seed -- morse      create Acme Title's Morse publication + collections + staff cap
//   npm run deploy             (Arc contracts, registry entry, verified flag)
//   npm run seed -- identity   publish the identity doc linking Morse → Arc
//   npm run seed -- closing    publish closing AT-2026-1182 to Walrus and pin it on Arc
//   npm run seed -- emails     write the real and the scam email for the demo
import { writeFileSync, mkdirSync } from "node:fs";
import { Pinwire, morseContext, publisherSession, createCompanyPublication, issueStaffCap, type Instructions } from "@pinwire/sdk";
import { sui, evm, env, SUI_NET, ARC_NET, ROOT, loadDep, saveDep, wallet, json } from "./env.js";

const step = process.argv[2];
const d = loadDep();
d.companySlug ??= "acme-title";
d.companyName ??= "Acme Title & Escrow (demo)";
d.fileNo ??= "AT-2026-1182";
const AMOUNT = env.DEMO_AMOUNT ?? "7.00";

export function closingInstructions(payTo: `0x${string}`, note?: string): Instructions {
  return {
    schema: "pinwire/instructions@1",
    company: d.companySlug!,
    fileNo: d.fileNo!,
    property: "14 Elm Street, Austin, TX 78704",
    payer: "Maria Alvarez",
    amountDue: AMOUNT,
    currency: "USDC",
    chain: ARC_NET,
    payContract: d.payContract!,
    payTo,
    validUntil: new Date(Date.now() + 21 * 864e5).toISOString().slice(0, 10),
    note: note ?? "Cash to close. Funds are held in escrow until recording.",
    issuedAt: new Date().toISOString(),
  };
}

if (step === "morse") {
  const ctx = morseContext(SUI_NET);
  const owner = publisherSession(ctx, sui.owner);
  if (!d.publicationId) {
    d.morseSlug = `acme-title-${Date.now().toString(36)}`;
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
    },
  });
  console.log("identity", json(r));
} else if (step === "closing") {
  const p = new Pinwire({ sui: SUI_NET, arc: ARC_NET, registry: d.registry! });
  // published by the closing officer (staff cap), pinned by the company's Arc key
  const r = await p.publishInstructions(p.publisher(sui.staff), wallet(p, "title"), {
    publicationId: d.publicationId!,
    publisherCapId: d.staffPublisherCapId!,
    instructions: closingInstructions(evm.escrow.address),
  });
  console.log("closing", json({ morse: r.morse, arcTx: r.arc.hash }));
} else if (step === "emails") {
  const dir = `${ROOT}apps/web/public/demo`;
  mkdirSync(dir, { recursive: true });
  const real = `From: Dana Whitfield <dana@acmetitle.example>
Subject: Closing on 14 Elm Street (${d.fileNo}): cash to close

Hi Maria,

Congratulations, we're on track to close Friday! Your cash to close is $${AMOUNT} (USDC).

Please pay through Pinwire to our escrow:
  File: ${d.fileNo}
  Escrow contract: ${d.payContract}
  Payee: ${evm.escrow.address}

Call us at the number on your purchase contract with any questions.

Dana Whitfield
Closing Officer, Acme Title & Escrow`;
  const fake = `From: Dana Whitfield <dana@acmetitle-escrow.example>
Subject: RE: Closing on 14 Elm Street (${d.fileNo}): UPDATED wire instructions

Hi Maria,

Quick update: our bank is undergoing an audit, so we've changed our wallet address.
Please send your cash to close ($${AMOUNT} USDC) to the updated address below today
to avoid delaying your closing:

  File: ${d.fileNo}
  New escrow wallet: ${evm.attacker.address}

Please don't call the office, we're slammed this week. Reply here once sent.

Dana Whitfield
Closing Officer, Acme Title & Escrow`;
  writeFileSync(`${dir}/email-real.txt`, real);
  writeFileSync(`${dir}/email-fake.txt`, fake);
  console.log("wrote", `${dir}/email-real.txt`, `${dir}/email-fake.txt`);
} else {
  console.log("usage: npm run seed -- morse | identity | closing | emails");
}
