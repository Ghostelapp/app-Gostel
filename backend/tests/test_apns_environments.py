"""APNs environment routing must preserve development installs during TestFlight rollout."""
import asyncio
import json

import httpx
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

import apns


@pytest.fixture
def keys(tmp_path, monkeypatch):
    for name in tuple(apns.os.environ):
        if name.startswith('APNS_'):
            monkeypatch.delenv(name)
    for environment, key_id in [('sandbox', 'DEVKEY'), ('production', 'PRODKEY')]:
        path = tmp_path / f'{environment}.p8'
        path.write_bytes(ec.generate_private_key(ec.SECP256R1()).private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption()))
        prefix = 'APNS_' if environment == 'sandbox' else 'APNS_PRODUCTION_'
        monkeypatch.setenv(prefix + 'KEY_PATH', str(path))
        monkeypatch.setenv(prefix + 'KEY_ID', key_id)
    monkeypatch.setenv('APNS_TEAM_ID', 'TESTTEAM')
    monkeypatch.setenv('APNS_USE_SANDBOX', 'true')
    return monkeypatch


@pytest.mark.parametrize('environment,host,kid', [
    (None, 'api.sandbox.push.apple.com', 'DEVKEY'),
    ('sandbox', 'api.sandbox.push.apple.com', 'DEVKEY'),
    ('production', 'api.push.apple.com', 'PRODKEY'),
])
def test_endpoint_and_signing_key(keys, environment, host, kid):
    def respond(request):
        assert request.url.host == host
        assert request.headers['apns-topic'] == 'app.ghostel.voip'
        assert request.headers['apns-push-type'] == 'voip'
        assert request.headers['apns-expiration'] == '0'
        signed = request.headers['authorization'].removeprefix('bearer ')
        assert apns.jwt.get_unverified_header(signed)['kid'] == kid
        assert json.loads(request.content)['call_id'] == 'test-call'
        return httpx.Response(200, headers={'apns-id': 'test-delivery'})
    async def send():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await apns.send_voip_push(client, token='test-device', data={'call_id': 'test-call'}, environment=environment)
    assert asyncio.run(send()) == {'ok': True, 'apns_id': 'test-delivery'}


def test_missing_production_key_never_uses_sandbox(keys):
    keys.delenv('APNS_PRODUCTION_KEY_PATH')
    keys.delenv('APNS_PRODUCTION_KEY_ID')
    assert apns.is_configured('sandbox')
    assert not apns.is_configured('production')
    def unexpected(request):
        pytest.fail('A production token must not be sent with sandbox credentials')
    async def send():
        async with httpx.AsyncClient(transport=httpx.MockTransport(unexpected)) as client:
            return await apns.send_voip_push(client, token='test-device', data={}, environment='production')
    assert asyncio.run(send())['error'] == 'APNS_NOT_CONFIGURED'


def test_partial_environment_config_fails_closed(keys):
    keys.delenv('APNS_PRODUCTION_KEY_ID')
    assert not apns.is_configured('production')


def test_alternating_environments_use_correct_cached_identity(keys):
    for environment, kid in [('production', 'PRODKEY'), ('sandbox', 'DEVKEY'), ('production', 'PRODKEY')]:
        signed = apns._authorization_header(environment).removeprefix('bearer ')
        assert apns.jwt.get_unverified_header(signed)['kid'] == kid
