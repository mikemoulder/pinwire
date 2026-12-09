// Deploys PinwireRegistry (operator) and the title company's PinnedPay (title key),
// registers the company and marks it verified. Morse publication must exist first (seed step 1).
import { createPublicClient, createWalletClient, http } from "viem";
import { PinwireRegistryAbi, PinwireRegistryBytecode, PinnedPayAbi, PinnedPayBytecode, ARC_USDC, chainFor } from "@pinwire/sdk";
import { env, evm, ARC_NET, loadDep, saveDep } from "./env.js";

const d = loadDep();
if (!d.publicationId) throw new Error("Run `npm run seed -- morse` first (creates the Morse publication).");
const chain = chainFor(ARC_NET);
const pc = createPublicClient({ chain, transport: http() });
const op = createWalletClient({ chain, account: evm.operator, transport: http() });
const title = createWalletClient({ chain, account: evm.title, transport: http() });

async function deploy(w: typeof op, abi: any, bytecode: `0x${string}`, args: unknown[]) {
  const hash = await w.deployContract({ abi, bytecode, args } as any);
  const r = await pc.waitForTransactionReceipt({ hash });
  if (!r.contractAddress) throw new Error(`deploy failed ${hash}`);
  return r.contractAddress;
}
const wait = async (h: `0x${string}`) => { const r = await pc.waitForTransactionReceipt({ hash: h }); if (r.status !== "success") throw new Error(`reverted ${h}`); };

if (!d.registry) {
  d.registry = await deploy(op, PinwireRegistryAbi, PinwireRegistryBytecode, []);
  saveDep(d);
  console.log("PinwireRegistry", d.registry);
}
if (!d.payContract) {
  const cooldown = BigInt(env.COOLDOWN_SECONDS ?? "60");
  d.payContract = await deploy(title, PinnedPayAbi, PinnedPayBytecode, [ARC_USDC, evm.title.address, cooldown, d.publicationId]);
  saveDep(d);
  console.log("PinnedPay", d.payContract, `(cooldown ${cooldown}s)`);
}
try {
  await wait(await title.writeContract({ address: d.registry!, abi: PinwireRegistryAbi, functionName: "register", args: [d.companySlug!, d.morseSlug!, d.publicationId!, d.payContract!] }));
  console.log("registered", d.companySlug);
} catch (e: any) {
  if (!String(e.message).includes("SlugTaken")) throw e;
  console.log("already registered", d.companySlug);
}
await wait(await op.writeContract({ address: d.registry!, abi: PinwireRegistryAbi, functionName: "setVerified", args: [d.companySlug!, true] }));
console.log("verified", d.companySlug);
