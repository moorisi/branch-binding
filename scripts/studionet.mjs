import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { abi, createAccount, createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { keccak256 } from "viem";

const mode = process.argv[2];
assert(["deploy", "bind", "revoke", "--verify"].includes(mode), "Choose deploy, bind, revoke, or --verify");
const verify = mode === "--verify";
const journal = verify ? "proofs/studionet.json" : "proofs/work/proof.json";
const endpoint = "https://studio.genlayer.com/api";
const client = createClient({ chain: studionet });
const contractCode = await readFile("contracts/branch_binding.py");
const sourceHash = createHash("sha256").update(contractCode).digest("hex");
const manifestPath = ".well-known/genlayer-wallet.json";
const labels = ["deploy", "bind", "revoke"];

async function rpc(method, params = []) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(25_000),
  });
  assert(response.ok, `RPC HTTP ${response.status}`);
  const result = await response.json();
  assert(!result.error, result.error?.message);
  return result.result;
}

async function read(operation) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt === 3 || !/429|50[0234]|internal|timeout|fetch failed|temporarily|abort/i.test(String(error))) throw error;
      await sleep(3000 * (attempt + 1));
    }
  }
}

function canonical(value) {
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map(canonical);
  if (value instanceof Map) return canonical(Object.fromEntries(value));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

async function finalized(hash) {
  for (let attempt = 0; attempt < 95; attempt++) {
    let receipt;
    try {
      receipt = await rpc("eth_getTransactionByHash", [hash]);
    } catch (error) {
      if (attempt === 94) throw error;
    }
    const status = receipt?.status_name ?? receipt?.status;
    if (status === "FINALIZED") return receipt;
    assert.notEqual(status, "CANCELED");
    await sleep(5000);
  }
  throw new Error(`Finalization timed out for ${hash}`);
}

function checkReceipt(receipt, entry, address) {
  assert.equal(receipt.hash ?? receipt.tx_id, entry.hash);
  assert.equal((receipt.to_address ?? receipt.recipient).toLowerCase(), address.toLowerCase());
  assert.equal((receipt.from_address ?? receipt.sender).toLowerCase(), entry.sender.toLowerCase());
  assert.equal(receipt.result_name ?? receipt.result, "MAJORITY_AGREE");
  const leader = receipt.consensus_data.leader_receipt[0];
  const votes = Object.values(receipt.consensus_data.votes);
  const agree = votes.filter(vote => vote === "agree").length;
  assert(agree > votes.length / 2);
  assert(["SUCCESS", "FINISHED_WITH_RETURN"].includes(leader.execution_result));
  return { status: "FINALIZED", execution: leader.execution_result, agree, votes: votes.length };
}

assert.equal(await read(() => rpc("eth_chainId")), "0xf22f", "StudioNet only");
if (!verify) assert.equal(BigInt(await read(() => rpc("eth_gasPrice"))), 0n);
let prior;
try {
  prior = JSON.parse(await readFile(journal, "utf8"));
} catch (error) {
  if (mode !== "deploy" || error.code !== "ENOENT") throw error;
}
const revision = prior?.revision ?? process.env.BRANCH_BINDING_REVISION;
assert.match(revision, /^[a-f0-9]{40}$/);
const repository = prior?.repository_id ?? Number(process.env.BRANCH_BINDING_REPOSITORY_ID);
assert(Number.isSafeInteger(repository) && repository > 0);
const evidenceUrl = `https://api.github.com/repositories/${repository}/contents/${manifestPath}`;
const ledger = prior ?? { network: "studionet", revision, source_sha256: sourceHash, repository_id: repository, transactions: [] };
assert.equal(ledger.source_sha256, sourceHash);
const save = () => writeFile(journal, JSON.stringify(ledger, null, 2) + "\n");
if (!prior) {
  await mkdir("proofs/work", { recursive: true });
  await writeFile(journal, JSON.stringify(ledger, null, 2) + "\n", { flag: "wx" });
}
const view = (functionName, args = []) => read(() => client.readContract({ address: ledger.contract, functionName, args })).then(canonical);

function gitBlob(body) {
  return createHash("sha1").update(`blob ${body.length}\0`).update(body).digest("hex");
}

async function verifyStep(entry) {
  const receipt = await finalized(entry.hash);
  if (entry.label === "deploy") {
    const deployed = receipt.to_address ?? receipt.recipient;
    if (ledger.contract) assert.equal(ledger.contract, deployed);
    ledger.contract = deployed;
    assert.deepEqual(Buffer.from(receipt.data.contract_code, "base64"), contractCode);
    assert.equal(await read(() => client.getContractCode(deployed)), contractCode.toString("utf8"));
  }
  const checked = checkReceipt(receipt, entry, ledger.contract);
  if (entry.label !== "deploy") {
    const returned = Buffer.from(receipt.consensus_data.leader_receipt[0].result, "base64");
    assert.equal(returned[0], 0);
    const body = Buffer.from(entry.manifest_base64, "base64");
    const manifest = JSON.parse(body);
    assert.equal(manifest.repository_id, repository);
    assert.equal(manifest.registry, ledger.contract.toLowerCase());
    assert.equal(manifest.chain_id, studionet.id);
    assert.equal(manifest.action, entry.label);
    const binding = entry.label === "bind";
    assert.equal(manifest.generation, binding ? 1 : 2);
    assert.equal(manifest.wallet, binding ? entry.sender.toLowerCase() : null);
    const expected = canonical({ status: binding ? "bound" : "revoked", action: manifest.action,
      wallet: manifest.wallet, generation: manifest.generation, valid_until: manifest.valid_until, blob_sha: gitBlob(body) });
    checked.record = canonical(abi.calldata.decode(returned.subarray(1)));
    assert.deepEqual(checked.record, expected);
  }
  if (verify) {
    for (const [key, value] of Object.entries(checked)) assert.deepEqual(canonical(entry[key]), canonical(value));
  } else {
    Object.assign(entry, checked);
    await save();
  }
  console.log("Finalized", entry.label, checked.execution, `${checked.agree}/${checked.votes}`);
}

async function prepareManifest(label, wallet) {
  const binding = label === "bind";
  const manifest = {
    repository_id: repository, ...await view("manifest_domain"), generation: binding ? 1 : 2,
    action: label, wallet: binding ? wallet.toLowerCase() : null,
    valid_until: binding ? Math.floor(Date.now() / 1000) + 86_400 : 0,
  };
  const body = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
  const filename = `proofs/work/${label}-manifest.json`;
  await writeFile(filename, body);
  console.log(`Publish ${filename} as ${manifestPath} on the repository’s default branch.`);
  const blob = gitBlob(body);
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(evidenceUrl, { cache: "no-store", signal: AbortSignal.timeout(8000) });
      if (response.ok) {
        const result = await response.json();
        if (result.sha === blob && Buffer.from(result.content, "base64").equals(body)) return body;
      }
    } catch (error) {
      if (attempt === 99) throw error;
    }
    await sleep(5000);
  }
  throw new Error(`Manifest ${blob} did not become visible on GitHub`);
}

async function transact(label) {
  let entry = ledger.transactions.find(item => item.label === label);
  const method = label === "deploy" ? null : "sync";
  if (entry?.evm_hash && !entry.hash) {
    const receipt = await read(() => rpc("eth_getTransactionReceipt", [entry.evm_hash]));
    assert.equal(receipt?.status, "0x1", `Inspect the previously signed transaction ${entry.evm_hash}`);
    entry.hash = entry.evm_hash;
  }
  if (!entry?.hash) {
    const account = createAccount();
    if (!entry) {
      entry = { label };
      ledger.transactions.push(entry);
    }
    entry.sender = account.address;
    if (method) {
      const body = await prepareManifest(label, account.address);
      entry.manifest_base64 = body.toString("base64");
    }
    const balance = async () => BigInt(await rpc("eth_getBalance", [account.address, "latest"]));
    const minimumBalance = 1_000_000_000_000_000_000n;
    await read(async () => {
      if (await balance() < minimumBalance) await rpc("sim_fundAccount", [account.address, 1e18]);
    });
    assert(await read(balance) >= minimumBalance);
    const signer = {
      ...account,
      async signTransaction(transaction) {
        assert.equal(transaction.chainId, studionet.id);
        assert(BigInt(transaction.value ?? 0) <= 250_000_000_000_000_000n);
        const signed = await account.signTransaction(transaction);
        entry.evm_hash = keccak256(signed);
        await save();
        return signed;
      },
    };
    const sender = createClient({ chain: studionet, account: signer });
    const budget = method ? { executionBudgetPerRound: 125_000_000_000_000_000n } : {};
    const quote = await read(() => sender.estimateTransactionFees({
      leaderTimeunitsAllocation: 100n, validatorTimeunitsAllocation: 200n, rotations: [0], ...budget,
    }));
    assert(quote.feeValue <= 250_000_000_000_000_000n);
    entry.test_fee_deposit_wei = quote.feeValue.toString();
    await save();
    const options = { fees: { distribution: quote.distribution, feeValue: quote.feeValue }, consensusMaxRotations: 0 };
    const submit = () => method
      ? sender.writeContract({
        ...options, address: ledger.contract, functionName: method, args: [BigInt(repository)],
        value: 0n,
      })
      : sender.deployContract({ ...options, code: contractCode, args: [] });
    entry.hash = await read(async () => {
      assert(!entry.evm_hash, `Inspect the previously signed transaction ${entry.evm_hash}`);
      return submit();
    });
    assert.match(entry.hash, /^0x[\da-f]{64}$/i);
    await save();
    console.log("Submitted", label, entry.hash);
  }
  await verifyStep(entry);
  return entry;
}

if (verify) {
  assert.deepEqual(ledger.transactions.map(entry => entry.label), labels);
  assert.notEqual(ledger.transactions[1].sender.toLowerCase(), ledger.transactions[2].sender.toLowerCase());
  for (const entry of ledger.transactions) await verifyStep(entry);
  for (const entry of ledger.transactions.slice(1)) {
    assert.match(entry.manifest_commit, /^[0-9a-f]{40}$/);
    const response = await read(async () => {
      const result = await fetch(`${evidenceUrl}?ref=${entry.manifest_commit}`, { signal: AbortSignal.timeout(15_000) });
      assert(result.ok, `GitHub Contents HTTP ${result.status}`);
      return result.json();
    });
    assert.equal(response.sha, entry.record.blob_sha);
    assert.deepEqual(Buffer.from(response.content, "base64"), Buffer.from(entry.manifest_base64, "base64"));
  }
  const current = await view("get_record", [BigInt(repository)]);
  assert(current.generation >= 2);
  if (current.generation === 2) {
    assert.deepEqual(current, canonical(ledger.transactions[2].record));
    assert.equal(await view("resolve", [BigInt(repository)]), null);
  }
  console.log("Verified", ledger.contract, repository);
} else {
  if (mode !== "deploy") assert(ledger.transactions[mode === "bind" ? 0 : 1]?.status === "FINALIZED");
  const entry = await transact(mode);
  if (mode !== "deploy") {
    const ids = [BigInt(repository)];
    assert.deepEqual(await view("get_record", ids), canonical(entry.record));
    const wallet = mode === "bind" ? entry.sender.toLowerCase() : null;
    assert.equal(await view("resolve", ids), wallet);
    entry.resolved_wallet = wallet;
  }
  await save();
  console.log("Verified", mode, ledger.contract, repository);
}
