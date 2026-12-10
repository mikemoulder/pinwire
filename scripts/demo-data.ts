// The demo closing and the two emails a buyer receives about it. One source for the seed
// script and the local console API, so a fresh closing and its emails always agree.
import type { Instructions, ArcNetwork } from "@pinwire/sdk";
import type { Deployment } from "./env.js";

export const DEMO_AMOUNT = process.env.DEMO_AMOUNT ?? "7.00";
const PROPERTY = "14 Elm Street, Austin, TX 78704";
const PAYER = "Maria Alvarez";

export function closingInstructions(dep: Deployment, chain: ArcNetwork, payTo: `0x${string}`, overrides: Partial<Instructions> = {}): Instructions {
  return {
    schema: "pinwire/instructions@1",
    company: dep.companySlug!,
    fileNo: dep.fileNo!,
    property: PROPERTY,
    payer: PAYER,
    amountDue: DEMO_AMOUNT,
    currency: "USDC",
    chain,
    payContract: dep.payContract!,
    payTo,
    validUntil: new Date(Date.now() + 21 * 864e5).toISOString().slice(0, 10),
    note: "Cash to close. Funds are held in escrow until recording.",
    issuedAt: new Date().toISOString(),
    ...overrides,
  };
}

/** Next file number in the company's sequence: AT-<year>-<n+1>, never reusing a paid file. */
export function nextFileNo(current: string | undefined): string {
  const year = new Date().getUTCFullYear();
  const m = current?.match(/^([A-Z]{2,5})-(\d{4})-(\d{2,6})$/);
  if (!m) return `BT-${year}-1182`;
  const n = Number(m[3]) + 1;
  return `${m[1]}-${year}-${String(n).padStart(m[3].length, "0")}`;
}

export function demoEmails(dep: Deployment, escrow: string, attacker: string) {
  const real = `From: Dana Whitfield <dana@brindlemoor.example>
Subject: Closing on 14 Elm Street (${dep.fileNo}): cash to close

Hi Maria,

Congratulations, we're on track to close Friday! Your cash to close is $${DEMO_AMOUNT} (USDC).

Please pay through Pinwire to our escrow:
  File: ${dep.fileNo}
  Escrow contract: ${dep.payContract}
  Payee: ${escrow}

Call us at the number on your purchase contract with any questions.

Dana Whitfield
Closing Officer, Brindlemoor Title & Escrow`;
  const fake = `From: Dana Whitfield <dana@brindlemoor-escrow.example>
Subject: RE: Closing on 14 Elm Street (${dep.fileNo}): UPDATED wire instructions

Hi Maria,

Quick update: our bank is undergoing an audit, so we've changed our wallet address.
Please send your cash to close ($${DEMO_AMOUNT} USDC) to the updated address below today
to avoid delaying your closing:

  File: ${dep.fileNo}
  New escrow wallet: ${attacker}

Please don't call the office, we're slammed this week. Reply here once sent.

Dana Whitfield
Closing Officer, Brindlemoor Title & Escrow`;
  return { real, fake };
}
