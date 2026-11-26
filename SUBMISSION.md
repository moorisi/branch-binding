# BranchBinding

**Category** · Intelligent Contracts

BranchBinding lets an open-source repository designate a wallet for a short, revocable onchain delegation. A project publishes a manifest on its public GitHub default branch. The named wallet accepts the lease by signing the GenLayer transaction. Applications resolve the active wallet by numeric repository ID for workflows such as identifying an authorized release operator.

The leader and every validator independently fetch the full manifest through the Contents API. They validate the format and domain, recompute its Git blob SHA, and agree exactly on the wallet, generation, operation, and expiration. The resulting values determine whether the transaction can replace the registry record. The registry supports rotation, permissionless relaying of repository-published revocations, wallet withdrawal, and automatic expiry at read time. A strictly increasing generation prevents an old manifest from restoring access.

The direct tests exercise wallet consent, rotation, public revocation, withdrawal, replay prevention, expired and overlong leases, incorrect Git blob hashes, cross-domain manifests, and validator disagreement when the retrieved evidence changes.

## Live evidence

The first manifest designated a faucet-funded StudioNet wallet. After that wallet accepted generation `1`, `resolve` returned its address. The repository then published a generation `2` revocation. A different wallet relayed it, and `resolve` returned `null`. Both manifests are pinned to their GitHub commits in the replayable proof.

- [Repository](https://github.com/moorisi/branch-binding)
- [StudioNet contract](https://explorer-studio.genlayer.com/address/0x588c2827C28B36390d1Add43EdFa2B9a72fc5eD9)
- [Finalized deployment](https://explorer-studio.genlayer.com/tx/0x3aafcfe58b8622d384718daf862a1ae942be9be5d4975ce8b60b972fc03811e3)
- [Finalized lease acceptance](https://explorer-studio.genlayer.com/tx/0x2cf93480b6d5aa007d6207e44caa16e9c3e55f4a8ed79820842657051cb7321f)
- [Finalized revocation](https://explorer-studio.genlayer.com/tx/0x0b2231a575e22c3dda5b5b91cd4001ca0e0a83c2793dfc85c48835b5d7cde0b3)
- [Replayable proof](https://github.com/moorisi/branch-binding/blob/main/proofs/studionet.json)
- [Passing GenVM checks](https://github.com/moorisi/branch-binding/actions/runs/45813934744)
