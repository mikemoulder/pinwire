// Deploys PinwireRegistry (operator) and the title company's PinnedPay (title key, with the
// owner's guardian key), registers the company and marks it verified. The Morse publication
// must exist first (seed step 1).
//   npm run deploy                 first deploy (idempotent)
//   npm run deploy -- --upgrade    deploy a new PinnedPay, point the registry at it, re-verify;
//                                  then `seed -- identity` and `seed -- closing` re-link Walrus.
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
const upgrade = process.argv.includes("--upgrade");
if (!d.payContract || upgrade) {
  const cooldown = BigInt(env.COOLDOWN_SECONDS ?? "60");
  const previous = d.payContract;
  d.payContract = await deploy(title, PinnedPayAbi, PinnedPayBytecode, [ARC_USDC, evm.title.address, evm.guardian.address, cooldown, d.publicationId]);
  if (previous) (d.retiredPayContracts ??= []).push(previous);
  saveDep(d);
  console.log("PinnedPay", d.payContract, `(cooldown ${cooldown}s, guardian ${evm.guardian.address})`);
  if (previous) {
    await wait(await title.writeContract({ address: d.registry!, abi: PinwireRegistryAbi, functionName: "update", args: [d.companySlug!, d.morseSlug!, d.publicationId!, d.payContract!] }));
    console.log("registry now points at", d.payContract, "(verification dropped until re-verified)");
  }
}
// the guardian signs freezes and vetoes, so it needs a little USDC for gas (a freeze costs
// about 0.002 USDC on mainnet, where the money is real, so it gets 0.1 there)
const guardianTopUp = ARC_NET === "arc-mainnet" ? 100_000_000_000_000_000n : 500_000_000_000_000_000n;
const guardianGas = await pc.getBalance({ address: evm.guardian.address });
if (guardianGas < guardianTopUp / 2n) {
  await wait(await title.sendTransaction({ to: evm.guardian.address, value: guardianTopUp }));
  console.log(`sent ${Number(guardianTopUp) / 1e18} USDC of gas to the guardian`);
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
