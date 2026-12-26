"""Run against an isolated in-memory Mongo; no network or production accounts."""
import asyncio
import hashlib
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock
from urllib.parse import urlsplit, parse_qs

import bcrypt
import httpx
import pyotp
import pytest
from fastapi import FastAPI, HTTPException
from mongomock_motor import AsyncMongoMockClient
from pydantic import ValidationError
from password_recovery import (PasswordService, ResetPasswordIn, ChangePasswordIn,
                               NewPasswordIn, ResendMailer, password_router)


def hashed(value):
    return bcrypt.hashpw(value.encode(), bcrypt.gensalt(rounds=4)).decode()


def verify(value, digest):
    return bcrypt.checkpw(value.encode(), digest.encode())


@pytest.fixture
def setup():
    db = AsyncMongoMockClient(tz_aware=True).test_passwords
    mailer = AsyncMock()
    mailer.configured = True
    mailer.send_reset.return_value = True
    cleanup = AsyncMock()
    now = datetime.now(timezone.utc)
    service = PasswordService(db, hash_password=hashed, verify_password=verify,
                              invalidate_sessions=cleanup, mailer=mailer, clock=lambda: now)
    return db, service, mailer, cleanup


async def account(db, **extra):
    user = {'id': 'user-a', 'email': 'member@example.com', 'password_hash': hashed('OldPassword1!'),
            'e2ee_identity_key': 'public-key-preserve', 'mls_device_ids': ['device-a'],
            'two_factor_enabled': False, 'push_tokens': [{'token': 'old-push'}], **extra}
    await db.users.insert_one(user)
    return user


def sent_token(mailer):
    link = mailer.send_reset.call_args.args[1]
    assert urlsplit(link).query == ''
    return parse_qs(urlsplit(link).fragment)['token'][0]


@pytest.mark.asyncio
async def test_link_hash_only_and_success_preserves_encryption_material(setup):
    db, service, mailer, cleanup = setup
    await account(db)
    await service.request_reset('member@example.com')
    token = sent_token(mailer)
    record = await db.password_resets.find_one({})
    assert record['token_hash'] == hashlib.sha256(token.encode()).hexdigest()
    assert token not in str(record)
    assert record['expires_at'] - record['created_at'] == timedelta(minutes=15)
    assert record['state'] == 'sent'
    result = await service.reset(ResetPasswordIn(token=token, new_password='NewPassword2!'))
    assert result == {'changed': True, 'reauthenticate': True}
    user = await db.users.find_one({'id': 'user-a'})
    assert verify('NewPassword2!', user['password_hash'])
    assert user['auth_version'] == 1
    assert user['e2ee_identity_key'] == 'public-key-preserve'
    assert user['mls_device_ids'] == ['device-a']
    assert 'push_tokens' not in user
    cleanup.assert_awaited_once_with('user-a', 1, 'password_reset')
    with pytest.raises(HTTPException) as error:
        await service.reset(ResetPasswordIn(token=token, new_password='AnotherPassword3!'))
    assert error.value.status_code == 400


@pytest.mark.asyncio
async def test_expired_unknown_and_failed_delivery(setup):
    db, service, mailer, _ = setup
    await service.request_reset('absent@example.com')
    mailer.send_reset.assert_not_called()
    await account(db)
    mailer.send_reset.return_value = False
    await service.request_reset('member@example.com')
    assert await db.password_resets.count_documents({}) == 0
    mailer.send_reset.return_value = True
    await service.request_reset('member@example.com')
    token = sent_token(mailer)
    service.clock = lambda: datetime.now(timezone.utc) + timedelta(minutes=16)
    with pytest.raises(HTTPException) as expired:
        await service.reset(ResetPasswordIn(token=token, new_password='NewPassword2!'))
    with pytest.raises(HTTPException) as invalid:
        await service.reset(ResetPasswordIn(token='A' * 43, new_password='NewPassword2!'))
    assert expired.value.detail == invalid.value.detail


@pytest.mark.asyncio
async def test_current_password_same_password_and_2fa(setup):
    db, service, _, cleanup = setup
    secret = pyotp.random_base32()
    user = await account(db, two_factor_enabled=True, totp_secret=secret)
    with pytest.raises(HTTPException):
        await service.change(ChangePasswordIn(current_password='wrong', new_password='NewPassword2!'), user)
    payload = ChangePasswordIn(current_password='OldPassword1!', new_password='NewPassword2!')
    assert await service.change(payload, user) == {'requires_2fa': True}
    with pytest.raises(HTTPException):
        await service.change(payload.model_copy(update={'totp_code': 'invalid'}), user)
    code = pyotp.TOTP(secret).now()
    with pytest.raises(HTTPException):
        await service.change(payload.model_copy(update={'new_password': 'OldPassword1!', 'totp_code': code}), user)
    await service.change(payload.model_copy(update={'totp_code': code}), user)
    fresh = await db.users.find_one({'id': user['id']})
    assert fresh['two_factor_enabled'] and fresh['totp_secret'] == secret
    cleanup.assert_awaited_once_with('user-a', 1, 'password_change')


@pytest.mark.asyncio
async def test_reset_does_not_bypass_2fa(setup):
    db, service, mailer, _ = setup
    secret = pyotp.random_base32()
    await account(db, two_factor_enabled=True, totp_secret=secret)
    await service.request_reset('member@example.com')
    payload = ResetPasswordIn(token=sent_token(mailer), new_password='NewPassword2!')
    assert await service.reset(payload) == {'requires_2fa': True}
    assert (await db.users.find_one({}))['password_hash']
    await service.reset(payload.model_copy(update={'totp_code': pyotp.TOTP(secret).now()}))


@pytest.mark.asyncio
async def test_multiple_links_concurrent_reset_only_one_wins(setup):
    db, service, mailer, _ = setup
    await account(db)
    await service.request_reset('member@example.com')
    first = sent_token(mailer)
    await service.request_reset('member@example.com')
    second = sent_token(mailer)
    results = await asyncio.gather(*[service.reset(ResetPasswordIn(token=t, new_password='NewPassword2!'))
                                     for t in (first, second)], return_exceptions=True)
    assert sum(isinstance(result, dict) for result in results) == 1
    assert sum(isinstance(result, HTTPException) for result in results) == 1
    assert (await db.users.find_one({}))['auth_version'] == 1


@pytest.mark.asyncio
async def test_cleanup_failure_does_not_report_successful_change_as_failure(setup):
    db, service, _, cleanup = setup
    user = await account(db)
    cleanup.side_effect = RuntimeError('unavailable')
    assert (await service.change(ChangePasswordIn(current_password='OldPassword1!', new_password='NewPassword2!'), user))['changed']
    assert (await db.users.find_one({}))['auth_version'] == 1


@pytest.mark.parametrize('password', ['short', 'ą' * 37, 'x' * 73])
def test_invalid_password_length(password):
    with pytest.raises(ValidationError):
        NewPasswordIn(new_password=password)


def test_utf8_boundary():
    assert NewPasswordIn(new_password='ą' * 36).new_password == 'ą' * 36


@pytest.mark.asyncio
async def test_public_response_no_account_enumeration_and_rate_limits(setup):
    db, service, mailer, _ = setup
    await account(db)
    app = FastAPI()
    rate_limit = AsyncMock()
    app.include_router(password_router(service, get_current_user=AsyncMock(), rate_limit=rate_limit,
                                       client_ip=lambda request: 'test-ip'))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='https://test') as client:
        known = await client.post('/auth/request-password-reset', json={'email': 'member@example.com'})
        missing = await client.post('/auth/request-password-reset', json={'email': 'absent@example.com'})
        assert known.status_code == missing.status_code == 202
        assert known.json() == missing.json()
        assert 'token' not in known.text and 'code' not in known.text
        assert rate_limit.await_count == 4
        rate_limit.side_effect = HTTPException(429, detail='Too many requests')
        assert (await client.post('/auth/request-password-reset', json={'email': 'member@example.com'})).status_code == 429
        rate_limit.side_effect = None
        mailer.configured = False
        assert (await client.post('/auth/request-password-reset', json={'email': 'absent@example.com'})).status_code == 503


@pytest.mark.asyncio
async def test_resend_retry_same_idempotency_key_no_secret_in_logs(monkeypatch, caplog):
    monkeypatch.setenv('RESEND_API_KEY', 'private-test-only')
    monkeypatch.setenv('RESEND_FROM', 'Ghostel <noreply@ghostel.app>')
    calls = []
    async def handler(request):
        calls.append(request)
        return httpx.Response(503 if len(calls) == 1 else 200, json={'id': 'mail-id'})
    original = httpx.AsyncClient
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kw: original(transport=httpx.MockTransport(handler), **kw))
    assert await ResendMailer().send_reset('member@example.com', 'https://ghostel.app/reset-password#token=private-token', 'request-id')
    assert len(calls) == 2
    assert calls[0].headers['Idempotency-Key'] == calls[1].headers['Idempotency-Key']
    assert calls[0].content == calls[1].content
    assert 'private-token' not in caplog.text and 'private-test-only' not in caplog.text


@pytest.mark.asyncio
async def test_link_attempt_limit_is_independent_of_client_ip(setup):
    _, service, _, _ = setup
    service.reset = AsyncMock(return_value={'requires_2fa': True})
    limits = AsyncMock()
    app = FastAPI()
    app.include_router(password_router(service, get_current_user=AsyncMock(), rate_limit=limits,
                                       client_ip=lambda request: request.headers['x-test-ip']))
    token = 'A' * 43
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='https://test') as client:
        for ip in ['test-ip-1','test-ip-2']:
            assert (await client.post('/auth/reset-password',headers={'x-test-ip':ip},json={'token':token,'new_password':'NewPassword2!'})).status_code == 200
    per_link = [call for call in limits.call_args_list if call.args[0] == 'password-reset-attempt-link']
    assert len(per_link) == 2 and per_link[0].args[1] == per_link[1].args[1]
    assert token not in str(per_link)
