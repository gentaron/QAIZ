"""Build a signed offline admission request for the CELINT runner laboratory."""
import hashlib
import hmac
import re
import secrets

from .world_observation import canonical, validate


def build_request(job, key, issuer, now, *, ttl=60, max_seconds=30):
    validate(job)
    if type(key) is not bytes or len(key) < 32:
        raise ValueError("key must contain at least 32 bytes")
    if type(issuer) is not str or not re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", issuer):
        raise ValueError("invalid issuer")
    if (type(now) is not int or not 0 <= now < 2**63-300
            or type(ttl) is not int or not 1 <= ttl <= 300
            or type(max_seconds) is not int or not 1 <= max_seconds <= 180):
        raise ValueError("invalid deadline or budget")
    payload = canonical(job)
    envelope = {"version":1, "issuer":issuer, "audience":"celint-lab",
                "namespace":"qaiz", "action":"synthetic-observation",
                "nonce":"n"+secrets.token_hex(16), "issued":now, "expires":now+ttl,
                "input_digest":hashlib.sha256(payload).hexdigest(),
                "max_seconds":max_seconds, "classification":"synthetic"}
    signature = hmac.new(key, canonical(envelope), hashlib.sha256).hexdigest()
    return envelope, signature, payload
