import base64
import hashlib
import json
import re
import time

import pytest


ID = 1296269
PATH = ".well-known/genlayer-wallet.json"
URL = f"https://api.github.com/repositories/{ID}/contents/{PATH}"


@pytest.fixture
def contract(direct_deploy):
    return direct_deploy("contracts/branch_binding.py", sdk_version="v0.2.16")


def address(value):
    return (value if isinstance(value, str) else "0x" + bytes(value).hex()).lower()


def manifest(contract, wallet, **changes):
    return {
        "repository_id": ID, **contract.manifest_domain(), "generation": 1,
        "action": "bind", "wallet": address(wallet), "valid_until": int(time.time()) + 86400,
        **changes,
    }


def mock(vm, claim, *, status=200, metadata=None, body=None):
    raw = json.dumps(claim).encode() if body is None else body
    git_blob = b"blob " + str(len(raw)).encode() + b"\0" + raw
    response = {
        "type": "file", "encoding": "base64", "path": PATH, "size": len(raw),
        "content": base64.encodebytes(raw).decode(), "sha": hashlib.sha1(git_blob).hexdigest(),
        **(metadata or {}),
    }
    vm.clear_mocks()
    vm.mock_web(re.escape(URL), {"status": status, "body": json.dumps(response).encode()})


def test_consent_rotation_and_public_revocation(direct_vm, contract, direct_alice, direct_bob, direct_charlie):
    assert contract.get_record(ID) is None and contract.resolve(ID) is None
    mock(direct_vm, manifest(contract, direct_alice))
    with direct_vm.prank(direct_bob), direct_vm.expect_revert("Only the designated wallet can accept"):
        contract.sync(ID)
    assert contract.resolve(ID) is None
    with direct_vm.prank(direct_alice):
        first = contract.sync(ID)
    assert direct_vm.run_validator() is True
    assert first["status"] == "bound" and first["generation"] == 1
    assert contract.resolve(ID) == address(direct_alice)

    mock(direct_vm, manifest(contract, direct_bob, generation=2))
    with direct_vm.prank(direct_bob):
        assert contract.sync(ID)["generation"] == 2
    assert contract.resolve(ID) == address(direct_bob)
    mock(direct_vm, manifest(contract, direct_bob, generation=3, action="revoke", wallet=None, valid_until=0))
    with direct_vm.prank(direct_charlie):
        assert contract.sync(ID)["status"] == "revoked"
    assert direct_vm.run_validator() is True
    assert contract.resolve(ID) is None
    mock(direct_vm, manifest(contract, direct_bob, generation=2))
    with direct_vm.prank(direct_bob), direct_vm.expect_revert("Manifest generation must increase"):
        contract.sync(ID)
    assert contract.get_record(ID)["generation"] == 3


def test_validator_rejects_different_manifest_and_missing_source(direct_vm, contract, direct_alice):
    claim = manifest(contract, direct_alice)
    mock(direct_vm, claim)
    with direct_vm.prank(direct_alice):
        contract.sync(ID)
    assert direct_vm.run_validator() is True
    mock(direct_vm, {**claim, "valid_until": claim["valid_until"] + 1})
    assert direct_vm.run_validator() is False
    mock(direct_vm, claim, status=404)
    assert direct_vm.run_validator() is False


def test_wallet_can_withdraw_without_github_and_block_replay(direct_vm, contract, direct_alice, direct_bob):
    claim = manifest(contract, direct_alice)
    mock(direct_vm, claim)
    with direct_vm.prank(direct_alice):
        contract.sync(ID)
    direct_vm.clear_mocks()
    with direct_vm.prank(direct_bob), direct_vm.expect_revert("Only the bound wallet can withdraw"):
        contract.withdraw(ID)
    with direct_vm.prank(direct_alice):
        contract.withdraw(ID)
    assert contract.resolve(ID) is None
    assert contract.get_record(ID)["status"] == "withdrawn"
    mock(direct_vm, claim)
    with direct_vm.prank(direct_alice), direct_vm.expect_revert("Manifest generation must increase"):
        contract.sync(ID)


@pytest.mark.parametrize("field,value", [
    ("chain_id", 9), ("registry", "0x" + "98" * 20), ("repository_id", ID + 1),
    ("generation", True), ("wallet", "0x" + "00" * 20), ("action", "unknown"),
])
def test_rejects_malformed_or_cross_domain_claim(direct_vm, contract, direct_alice, field, value):
    mock(direct_vm, manifest(contract, direct_alice, **{field: value}))
    with direct_vm.prank(direct_alice), direct_vm.expect_revert("Invalid GitHub manifest"):
        contract.sync(ID)
    assert contract.get_record(ID) is None


@pytest.mark.parametrize("until", [0, 86400 * 8])
def test_expired_and_overlong_claims(direct_vm, contract, direct_alice, until):
    expiration = int(time.time()) + until if until else 0
    mock(direct_vm, manifest(contract, direct_alice, valid_until=expiration))
    with direct_vm.prank(direct_alice), direct_vm.expect_revert("Lease must expire within seven days"):
        contract.sync(ID)
    assert contract.get_record(ID) is None


def test_rejects_github_blob_mismatch(direct_vm, contract, direct_alice):
    mock(direct_vm, manifest(contract, direct_alice), metadata={"sha": "0" * 40})
    with direct_vm.prank(direct_alice), direct_vm.expect_revert("Invalid GitHub manifest"):
        contract.sync(ID)
    assert contract.get_record(ID) is None
