# BranchBinding

**Category** · Intelligent Contracts

BranchBinding lets an open-source repository designate a wallet for a short, revocable onchain delegation. A project publishes a manifest on its public GitHub default branch. The named wallet accepts the lease by signing the GenLayer transaction. Applications resolve the active wallet by numeric repository ID for workflows such as identifying an authorized release operator.

The leader and every validator independently fetch the full manifest through the Contents API. They validate the format and domain, recompute its Git blob SHA, and agree exactly on the wallet, generation, operation, and expiration. The resulting values determine whether the transaction can replace the registry record. The registry supports rotation, permissionless relaying of repository-published revocations, wallet withdrawal, and automatic expiry at read time. A strictly increasing generation prevents an old manifest from restoring access.

The direct tests exercise wallet consent, rotation, public revocation, withdrawal, replay prevention, expired and overlong leases, incorrect Git blob hashes, cross-domain manifests, and validator disagreement when the retrieved evidence changes.
