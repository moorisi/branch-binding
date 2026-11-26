# BranchBinding

**A revocable GitHub repository–to–wallet registry on GenLayer.**

[![GenVM checks](https://github.com/moorisi/branch-binding/actions/workflows/checks.yml/badge.svg)](https://github.com/moorisi/branch-binding/actions/workflows/checks.yml)
[Contract](contracts/branch_binding.py) · [StudioNet explorer](https://explorer-studio.genlayer.com/address/0x588c2827C28B36390d1Add43EdFa2B9a72fc5eD9) · [Proof JSON](proofs/studionet.json) · [Submission](SUBMISSION.md)

A project can delegate onchain release or governance permissions to an operator whose wallet it designates on GitHub. The repository publishes a short lease, and the designated wallet accepts it onchain. Consumers resolve the current wallet by GitHub's numeric repository ID. The repository can rotate or revoke the delegation, and the wallet can withdraw independently.

## Protocol

```mermaid
flowchart LR
  M[Maintainer publishes manifest on default branch] --> S[Wallet or relayer calls sync]
  S --> L[Leader fetches and verifies file]
  S --> V[Validators independently fetch and verify file]
  L --> C{Exact evidence agreement}
  V --> C
  C --> R[Apply generation and lease rules]
  R --> B[Replace registry record]
```

1. Use `manifest_domain()` to obtain the registry address and chain ID. Publish `.well-known/genlayer-wallet.json` on the repository's public default branch. Set `repository_id` to GitHub's numeric ID and use a generation higher than the registry's current record.
2. For `action: "bind"`, the designated `wallet` calls `sync(repository_id)` before `valid_until`, a Unix timestamp no more than seven days after the transaction.
3. For `action: "revoke"`, publish a higher generation with `wallet: null` and `valid_until: 0`. Any caller can relay the revocation through `sync`. The designated wallet can also withdraw directly from a bound record.

| Method | Use |
| --- | --- |
| `manifest_domain()` | Read `chain_id` and lowercase `registry` address. |
| `sync(repository_id)` | Apply the default branch's confirmed manifest. |
| `withdraw(repository_id)` | Remove the caller's own binding and retain its generation. |
| `resolve(repository_id)` | Return the active wallet or `null` after expiry, withdrawal, or revocation. |
| `get_record(repository_id)` | Inspect the latest generation, lease, status, and manifest blob SHA. |

The contract accepts GitHub repository IDs and generations up to `2^53 - 1` so JavaScript clients can represent them exactly. It keeps one record per repository, using the last generation as a replay barrier. A new lease can change wallets without an incumbent signature, while the new wallet must accept it.

## Evidence and consensus

The leader and each validator independently request the public Contents API for the repository ID and fixed path inside GenVM's nondeterministic block. Each verifies response metadata, decodes the full manifest, recomputes the Git blob SHA, checks the repository ID, chain ID and registry address, and normalizes the wallet address. Equivalence compares the exact generation, action, wallet, expiration and blob SHA. Normalized values then drive the sender check, lease window and registry update. If a validator observes different file bytes or consequential fields, it disagrees with the leader. [GitHub Contents API](https://docs.github.com/en/rest/repos/contents#get-repository-content) · [GenLayer equivalence](https://docs.genlayer.com/developers/intelligent-contracts/equivalence-principle)

Default-branch write access confers repository-side authority. The registry depends on GitHub's availability and the repository's branch controls. Updates require an onchain call. Expiry bounds how long an accepted binding can remain usable if the branch becomes unreadable or maintainers stop renewing it.

## StudioNet demonstration

The demonstration uses this public repository, ID `1473067400`.

| Finalized transaction | Registry result | Agree votes |
| --- | --- | --- |
| [Deploy](https://explorer-studio.genlayer.com/tx/0x3aafcfe58b8622d384718daf862a1ae942be9be5d4975ce8b60b972fc03811e3) | Registry deployed. | 3 / 5 |
| [Accept lease](https://explorer-studio.genlayer.com/tx/0x2cf93480b6d5aa007d6207e44caa16e9c3e55f4a8ed79820842657051cb7321f) | Generation `1`. `resolve` returned the designated wallet. [Binding manifest](https://github.com/moorisi/branch-binding/blob/2c9ec8aaf5f73cff7ca762ba730be296f31bf7ea/.well-known/genlayer-wallet.json) | 4 / 5 |
| [Relay revocation](https://explorer-studio.genlayer.com/tx/0x0b2231a575e22c3dda5b5b91cd4001ca0e0a83c2793dfc85c48835b5d7cde0b3) | Generation `2`. A separate wallet relayed the revocation and `resolve` returned `null`. [Revocation manifest](https://github.com/moorisi/branch-binding/blob/61efb724748c223307e1a7b637cddbf7480677bd/.well-known/genlayer-wallet.json) | 3 / 5 |

Replay with Node.js 22 or later. The verifier checks deployed source bytes, all three finalized receipts, the GitHub manifests at their published commits, the decoded registry records, and the current onchain generation.

```sh
npm ci
npm run verify
```

## Checks

```sh
python -m pip install -r requirements-dev.txt
genvm-lint download --version v0.2.16
genvm-lint check contracts/branch_binding.py
python -m pytest tests/direct -q
```
