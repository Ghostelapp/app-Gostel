"""Direct APNs delivery for iOS PushKit incoming-call notifications."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any

try:
    from .push_privacy import private_push
except ImportError:  # uvicorn server:app from backend/
    from push_privacy import private_push

import httpx
import jwt


_AUTH_CACHE: dict[str, Any] = {
    "configuration": None,
    "token": "",
    "expires_at": 0.0,
}


def _configuration(environment: str | None = None) -> tuple[str, str, str, str, bool]:
    legacy_sandbox = os.environ.get("APNS_USE_SANDBOX", "false").strip().lower() == "true"
    key_path = os.environ.get("APNS_KEY_PATH", "").strip()
    key_id = os.environ.get("APNS_KEY_ID", "").strip()
    use_sandbox = legacy_sandbox
    if environment is not None:
        if environment not in ("sandbox", "production"):
            raise ValueError("Invalid APNs environment")
        use_sandbox = environment == "sandbox"
        prefix = f"APNS_{environment.upper()}_"
        explicit_path = os.environ.get(prefix + "KEY_PATH", "").strip()
        explicit_id = os.environ.get(prefix + "KEY_ID", "").strip()
        if explicit_path or explicit_id:
            key_path, key_id = explicit_path, explicit_id
        elif use_sandbox != legacy_sandbox:
            # Never send a topic/environment-scoped key to the other endpoint.
            key_path, key_id = "", ""
    return (
        key_path,
        key_id,
        os.environ.get("APNS_TEAM_ID", "").strip(),
        os.environ.get("APNS_BUNDLE_ID", "app.ghostel").strip(),
        use_sandbox,
    )


def is_configured(environment: str | None = None) -> bool:
    key_path, key_id, team_id, bundle_id, _ = _configuration(environment)
    return bool(
        key_path
        and key_id
        and team_id
        and bundle_id
        and Path(key_path).is_file()
    )


def _authorization_header(environment: str | None = None) -> str:
    key_path, key_id, team_id, _, _ = _configuration(environment)
    configuration = (key_path, key_id, team_id)
    now = time.time()
    if (
        _AUTH_CACHE["configuration"] == configuration
        and _AUTH_CACHE["token"]
        and now < _AUTH_CACHE["expires_at"]
    ):
        return f"bearer {_AUTH_CACHE['token']}"

    private_key = Path(key_path).read_text(encoding="utf-8")
    token = jwt.encode(
        {"iss": team_id, "iat": int(now)},
        private_key,
        algorithm="ES256",
        headers={"alg": "ES256", "kid": key_id},
    )
    _AUTH_CACHE.update(
        {
            "configuration": configuration,
            "token": token,
            # Apple accepts provider tokens for one hour. Refresh early.
            "expires_at": now + 45 * 60,
        }
    )
    return f"bearer {token}"


def build_voip_payload(data: dict[str, Any]) -> dict[str, Any]:
    _, _, data = private_push(data, is_call=True)
    call_id = str(data.get("call_id") or data.get("message_id") or "")
    payload_type = str(data.get("type") or "incoming_call")
    if payload_type == "call_control":
        return {
            "aps": {"content-available": 1},
            "uuid": call_id,
            "call_id": call_id,
            "type": "call_control",
            "call_control_action": str(data.get("call_control_action") or data.get("status") or ""),
            "conversation_id": str(data.get("conversation_id") or ""),
            "actor_id": str(data.get("actor_id") or ""),
            "accepted_by": str(data.get("accepted_by") or ""),
            "ended_by": str(data.get("ended_by") or ""),
            "status": str(data.get("status") or ""),
            "sent_at": int(time.time()),
        }
    return {
        "aps": {"content-available": 1},
        "uuid": call_id,
        "call_id": call_id,
        "type": "incoming_call",
        "screen": "call",
        "kind": "call",
        "conversation_id": str(data.get("conversation_id") or ""),
        "caller_id": str(data.get("caller_id") or ""),
        "caller_name": str(data.get("caller_name") or "ghostel.app call"),
        "encryptedDisplayName": str(data.get("encryptedDisplayName") or ""),
        "mode": str(data.get("mode") or "audio"),
        "sent_at": int(time.time()),
    }


async def send_voip_push(
    client: httpx.AsyncClient,
    *,
    token: str,
    data: dict[str, Any],
    environment: str | None = None,
) -> dict[str, Any]:
    key_path, key_id, team_id, bundle_id, use_sandbox = _configuration(environment)
    if not is_configured(environment):
        return {"ok": False, "error": "APNS_NOT_CONFIGURED"}

    endpoint = "api.sandbox.push.apple.com" if use_sandbox else "api.push.apple.com"
    call_id = str(data.get("call_id") or data.get("message_id") or "")
    headers = {
        "authorization": _authorization_header(environment),
        "apns-topic": os.environ.get("APNS_VOIP_TOPIC", f"{bundle_id}.voip"),
        "apns-push-type": "voip",
        "apns-priority": "10",
        "apns-expiration": "0",
    }
    if call_id:
        headers["apns-collapse-id"] = call_id[:64]

    response = await client.post(
        f"https://{endpoint}/3/device/{token}",
        headers=headers,
        content=json.dumps(build_voip_payload(data), separators=(",", ":")).encode("utf-8"),
    )
    if response.status_code == 200:
        return {"ok": True, "apns_id": response.headers.get("apns-id", "")}

    try:
        error_payload = response.json()
    except Exception:
        error_payload = {}
    reason = str(error_payload.get("reason") or f"HTTP_{response.status_code}")
    return {
        "ok": False,
        "status_code": response.status_code,
        "error": reason,
        "timestamp": error_payload.get("timestamp"),
    }
