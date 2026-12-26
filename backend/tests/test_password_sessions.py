"""HTTP/WS and website cookie checks use the same authoritative credential version."""
import importlib
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import AsyncMock

import httpx
import jwt
import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient
from starlette.requests import Request


@pytest.fixture
def server(monkeypatch):
    import motor.motor_asyncio
    mock = AsyncMongoMockClient(tz_aware=True)
    monkeypatch.setattr(motor.motor_asyncio, 'AsyncIOMotorClient', lambda *args, **kw: mock)
    monkeypatch.setenv('MONGO_URL', 'mongodb://isolated-test-only')
    monkeypatch.setenv('DB_NAME', 'isolated_auth_tests')
    monkeypatch.setenv('JWT_SECRET', 'isolated-test-secret-that-is-at-least-32-bytes')
    sys.modules.pop('server', None)
    module = importlib.import_module('server')
    module.db = mock.isolated_auth_tests
    module.password_service.db = module.db
    return module


@pytest.mark.asyncio
async def test_old_http_ws_and_preissued_ws_ticket_rejected_after_change(server):
    user = {'id': 'user-a', 'email': 'member@example.com', 'password_hash': server.hash_password('OldPassword1!'), 'two_factor_enabled': False}
    await server.db.users.insert_one(user)
    request = Request({'type': 'http', 'headers': [], 'client': ('test', 123)})
    token, jti, expiry, sid = server.create_access_token(user['id'], user['email'])
    await server.persist_user_session(user, request, session_id=sid, token_jti=jti, expires_at=expiry)
    auth = Request({'type': 'http', 'headers': [(b'authorization', ('Bearer '+token).encode())]})
    assert (await server.get_current_user(auth))['id'] == 'user-a'
    assert await server.websocket_session_active('user-a', sid)
    # Deliberately fail cleanup. The atomic version must still guard all paths.
    server.password_service.invalidate_sessions = AsyncMock(side_effect=RuntimeError('test cleanup failure'))
    from password_recovery import ChangePasswordIn
    await server.password_service.change(ChangePasswordIn(current_password='OldPassword1!', new_password='NewPassword2!'), user)
    with pytest.raises(HTTPException) as error:
        await server.get_current_user(auth)
    assert error.value.status_code == 401
    assert not await server.websocket_session_active('user-a', sid)
    # A WS ticket minted before the change references this same rejected sid.
    fresh = await server.db.users.find_one({'id': 'user-a'})
    new_token, new_jti, expiry, new_sid = server.create_access_token('user-a', user['email'], auth_version=1)
    await server.persist_user_session(fresh, request, session_id=new_sid, token_jti=new_jti, expires_at=expiry)
    assert await server.websocket_session_active('user-a', new_sid)
    new_auth = Request({'type': 'http', 'headers': [(b'authorization', ('Bearer '+new_token).encode())]})
    assert (await server.get_current_user(new_auth))['auth_version'] == 1


@pytest.mark.asyncio
async def test_end_to_end_request_reset_change_and_relogin(server):
    server.password_service.mailer = AsyncMock()
    server.password_service.mailer.configured = True
    server.password_service.mailer.send_reset.return_value = True
    await server.db.users.insert_one({'id':'user-a', 'email':'member@example.com', 'username':'member', 'password_hash':server.hash_password('OldPassword1!'), 'two_factor_enabled':False})
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url='https://test') as client:
        login = await client.post('/api/auth/login', json={'email':'member@example.com', 'password':'OldPassword1!'})
        assert login.status_code == 200
        old_token = login.json()['access_token']
        response = await client.post('/api/auth/request-password-reset', json={'email':'member@example.com'})
        assert response.status_code == 202
        link = server.password_service.mailer.send_reset.call_args.args[1]
        token = link.split('#token=')[1]
        response = await client.post('/api/auth/reset-password', json={'token':token, 'new_password':'NewPassword2!'})
        assert response.status_code == 200 and response.json()['changed']
        assert (await client.get('/api/auth/me', headers={'Authorization':'Bearer '+old_token})).status_code == 401
        assert (await client.post('/api/auth/login', json={'email':'member@example.com','password':'OldPassword1!'})).status_code == 401
        new_login = await client.post('/api/auth/login', json={'email':'member@example.com','password':'NewPassword2!'})
        assert new_login.status_code == 200
        new_token = new_login.json()['access_token']
        assert new_login.json()['user']['auth_version'] == 1
        assert (await client.post('/api/auth/change-password', json={'current_password':'NewPassword2!','new_password':'ThirdPassword3!'}, headers={'Authorization':'Bearer '+new_token})).json()['changed']
        assert (await client.get('/api/auth/me', headers={'Authorization':'Bearer '+new_token})).status_code == 401


@pytest.mark.asyncio
async def test_cleanup_keeps_new_login_session(server):
    await server.db.user_sessions.insert_many([
        {'id':'old-legacy','user_id':'user-a'},
        {'id':'old','user_id':'user-a','auth_version':0},
        {'id':'new','user_id':'user-a','auth_version':1}])
    server.ws_manager.revoke_session = AsyncMock()
    await server.invalidate_password_sessions('user-a', 1, 'password_change')
    assert (await server.db.user_sessions.find_one({'id':'old'}))['revoked_at']
    assert (await server.db.user_sessions.find_one({'id':'old-legacy'}))['revoked_at']
    assert 'revoked_at' not in await server.db.user_sessions.find_one({'id':'new'})
    assert server.ws_manager.revoke_session.await_count == 2


@pytest.mark.asyncio
async def test_restart_does_not_restore_bootstrap_admin_password(server, monkeypatch):
    monkeypatch.setenv('ADMIN_EMAIL', 'admin@example.com')
    monkeypatch.setenv('ADMIN_PASSWORD', 'BootstrapPassword1!')
    monkeypatch.setenv('DEMO_PASSWORD', 'DemoPassword1!')
    saved_hash = server.hash_password('UserChangedPassword2!')
    await server.db.users.insert_one({'id':'admin-a','email':'admin@example.com','password_hash':saved_hash,'auth_version':2})
    server._ensure_indexes = AsyncMock()
    server.mls_delivery.startup = AsyncMock()
    server._migrate_usernames_and_contacts = AsyncMock()
    await server.on_startup()
    account = await server.db.users.find_one({'id':'admin-a'})
    assert account['password_hash'] == saved_hash and account['auth_version'] == 2


@pytest.mark.asyncio
async def test_server_credential_is_scoped_to_version_number(server, monkeypatch, tmp_path):
    key = tmp_path / 'state.key'
    key.write_text('test-only-state-key-with-at-least-32-bytes')
    monkeypatch.setenv('AUTH_STATE_KEY_PATH', str(key))
    await server.db.users.insert_one({'id':'user-a','auth_version':2,'email':'private@example.com','password_hash':'private-hash','totp_secret':'private-secret'})
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url='https://test') as client:
        path = '/api/internal/auth-version/user-a'
        assert (await client.get(path)).status_code == 403
        assert (await client.get(path,headers={'Authorization':'Bearer invalid'})).status_code == 403
        headers = {'Authorization':'Bearer '+key.read_text()}
        response = await client.get(path,headers=headers)
        assert response.status_code == 200 and response.json() == {'auth_version':2}
        assert (await client.get('/api/internal/auth-version/missing',headers=headers)).status_code == 404
        assert (await client.get('/api/auth/me',headers=headers)).status_code == 401
