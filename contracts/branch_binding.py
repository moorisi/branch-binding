# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }

import base64
import hashlib
import json
from datetime import datetime, timezone

from genlayer import *


PATH = ".well-known/genlayer-wallet.json"
SOURCE = "https://api.github.com/repositories/{}/contents/" + PATH
MAX_LEASE = 7 * 24 * 60 * 60
MAX_GENERATION = 2**53 - 1
HEX = "0123456789abcdef"


def _json(body: bytes):
    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("Duplicate JSON key")
            result[key] = value
        return result

    return json.loads(body.decode("utf-8"), object_pairs_hook=unique_object)


def _address(value: object) -> str:
    if not isinstance(value, str) or len(value) != 42:
        raise ValueError("Expected an address")
    value = value.lower()
    if not value.startswith("0x") or any(char not in HEX for char in value[2:]):
        raise ValueError("Expected a hexadecimal address")
    if int(value[2:], 16) == 0:
        raise ValueError("Zero address")
    return value


def _fetch(repository: int, chain: int, registry: str) -> dict:
    response = gl.nondet.web.get(SOURCE.format(repository))
    if response.status != 200 or len(response.body) > 8192:
        raise gl.vm.UserError("GitHub manifest unavailable")
    try:
        envelope = _json(response.body)
        if not isinstance(envelope, dict) or (
            envelope.get("type"), envelope.get("encoding"), envelope.get("path")
        ) != ("file", "base64", PATH):
            raise ValueError("Expected a GitHub file response")
        body = base64.b64decode(envelope["content"].replace("\n", ""), validate=True)
        if not 1 <= len(body) <= 2048 or envelope.get("size") != len(body):
            raise ValueError("Unexpected manifest size")
        blob = hashlib.sha1(b"blob " + str(len(body)).encode("ascii") + b"\0" + body).hexdigest()
        if envelope.get("sha") != blob:
            raise ValueError("Git blob mismatch")

        manifest = _json(body)
        if not isinstance(manifest, dict) or set(manifest) != {
            "repository_id", "chain_id", "registry", "generation", "action", "wallet", "valid_until",
        }:
            raise ValueError("Unexpected manifest fields")
        for field, expected in (("repository_id", repository), ("chain_id", chain)):
            if type(manifest[field]) is not int or manifest[field] != expected:
                raise ValueError("Manifest domain mismatch")
        if _address(manifest["registry"]) != registry:
            raise ValueError("Manifest registry mismatch")
        generation, valid_until = manifest["generation"], manifest["valid_until"]
        if type(generation) is not int or not 1 <= generation <= MAX_GENERATION:
            raise ValueError("Invalid generation")
        if type(valid_until) is not int or not 0 <= valid_until <= MAX_GENERATION:
            raise ValueError("Invalid expiration")
        action = manifest["action"]
        if action == "bind":
            wallet = _address(manifest["wallet"])
        elif action == "revoke" and manifest["wallet"] is None and valid_until == 0:
            wallet = None
        else:
            raise ValueError("Invalid manifest action")
        return {
            "generation": generation, "action": action, "wallet": wallet,
            "valid_until": valid_until, "blob_sha": blob,
        }
    except (AttributeError, KeyError, TypeError, ValueError, RecursionError):
        raise gl.vm.UserError("Invalid GitHub manifest")


def _now() -> int:
    return int(datetime.now(timezone.utc).timestamp())


class BranchBinding(gl.Contract):
    records: TreeMap[str, str]

    def __init__(self):
        pass

    @gl.public.write
    def sync(self, repository: u64) -> dict:
        if repository == 0 or repository > MAX_GENERATION:
            raise gl.vm.UserError("Invalid GitHub repository ID")
        domain = self.manifest_domain()
        caller = str(gl.message.sender_address).lower()
        current = self.get_record(repository)

        def observe():
            manifest = _fetch(int(repository), domain["chain_id"], domain["registry"])
            return json.dumps(manifest, sort_keys=True, separators=(",", ":"))

        def validate(leader):
            if not isinstance(leader, gl.vm.Return):
                return False
            try:
                return observe() == leader.calldata
            except gl.vm.UserError:
                return False

        manifest = json.loads(gl.vm.run_nondet_unsafe(observe, validate))
        if current is not None and manifest["generation"] <= current["generation"]:
            raise gl.vm.UserError("Manifest generation must increase")
        if manifest["action"] == "bind":
            if caller != manifest["wallet"]:
                raise gl.vm.UserError("Only the designated wallet can accept")
            now = _now()
            if not now < manifest["valid_until"] <= now + MAX_LEASE:
                raise gl.vm.UserError("Lease must expire within seven days")
            status = "bound"
        else:
            status = "revoked"
        record = {"status": status, **manifest}
        self.records[str(int(repository))] = json.dumps(record, sort_keys=True, separators=(",", ":"))
        return record

    @gl.public.write
    def withdraw(self, repository: u64) -> None:
        record = self.get_record(repository)
        if record is None or record["status"] != "bound" or record["wallet"] != str(gl.message.sender_address).lower():
            raise gl.vm.UserError("Only the bound wallet can withdraw")
        record["status"] = "withdrawn"
        self.records[str(int(repository))] = json.dumps(record, sort_keys=True, separators=(",", ":"))

    @gl.public.view
    def manifest_domain(self) -> dict:
        return {"chain_id": int(gl.message.chain_id), "registry": str(gl.message.contract_address).lower()}

    @gl.public.view
    def get_record(self, repository: u64) -> dict | None:
        key = str(int(repository))
        if key in self.records:
            return json.loads(self.records[key])
        return None

    @gl.public.view
    def resolve(self, repository: u64) -> str | None:
        record = self.get_record(repository)
        if record is not None and record["status"] == "bound" and _now() < record["valid_until"]:
            return record["wallet"]
        return None
