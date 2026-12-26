"""Password recovery with one-use email links and atomic credential versions."""
from __future__ import annotations

import asyncio
import hashlib
import html
import logging
import os
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

import httpx
import pyotp
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from pydantic import BaseModel, EmailStr, Field, field_validator
from pymongo import ReturnDocument

logger = logging.getLogger('ghostel.passwords')
GENERIC_RESPONSE = {'message': 'If an account exists for this email, a password reset link will be sent.'}
INVALID_LINK = 'The password reset link is invalid or expired. Request a new link.'


def credential_version(user: dict) -> int:
    return int(user.get('auth_version') or 0)


def auth_state_key() -> str:
    """Dedicated server credential, unrelated to user JWTs or password hashes."""
    try:
        value = Path(os.environ['AUTH_STATE_KEY_PATH']).read_text().strip()
        return value if len(value) >= 32 else ''
    except (OSError, KeyError):
        return ''


def credential_state_router(db):
    router = APIRouter(prefix='/internal', include_in_schema=False)

    @router.get('/auth-version/{user_id}')
    async def read_version(user_id: str, request: Request):
        expected = auth_state_key()
        supplied = request.headers.get('authorization', '')
        if not expected or not secrets.compare_digest(supplied, 'Bearer ' + expected):
            raise HTTPException(403, detail='Forbidden')
        user = await db.users.find_one({'id': user_id}, {'_id': 0, 'auth_version': 1})
        if user is None:
            raise HTTPException(404, detail='Account unavailable')
        return {'auth_version': credential_version(user)}

    return router


def version_filter(version: int) -> dict:
    if version == 0:
        return {'$or': [{'auth_version': 0}, {'auth_version': {'$exists': False}}]}
    return {'auth_version': version}


class RequestResetIn(BaseModel):
    email: EmailStr


class NewPasswordIn(BaseModel):
    new_password: str = Field(min_length=8, max_length=128)
    totp_code: str | None = Field(default=None, pattern=r'^\d{6}$')

    @field_validator('new_password')
    @classmethod
    def validate_password_bytes(cls, value: str) -> str:
        if len(value.encode('utf-8')) > 72:
            raise ValueError('Password must fit within 72 UTF-8 bytes.')
        return value


class ResetPasswordIn(NewPasswordIn):
    token: str = Field(pattern=r'^[A-Za-z0-9_-]{43}$')


class ChangePasswordIn(NewPasswordIn):
    current_password: str = Field(min_length=1, max_length=1024)


class ResendMailer:
    def _key(self) -> str:
        path = os.environ.get('RESEND_API_KEY_PATH', '').strip()
        return Path(path).read_text().strip() if path else os.environ.get('RESEND_API_KEY', '').strip()

    @property
    def configured(self) -> bool:
        try:
            return bool(self._key() and os.environ.get('RESEND_FROM', '').strip())
        except OSError:
            return False

    async def send_reset(self, email: str, link: str, request_id: str) -> bool:
        # Never include provider response bodies, recipient addresses or tokens in logs.
        text = ('Otrzymaliśmy prośbę o zmianę hasła do konta Ghostel.\n\n'
                f'Ustaw nowe hasło: {link}\n\n'
                'Link jest jednorazowy i ważny przez 15 minut. '
                'Jeśli to nie Ty wysłałeś prośbę, zignoruj tę wiadomość.\n\n'
                'Reset hasła nie odtwarza kluczy szyfrujących utraconych z urządzenia.\n\n'
                'Password reset: use the link above within 15 minutes. '
                'If you did not request this, ignore this email.')
        payload = {'from': os.environ['RESEND_FROM'], 'to': [email],
                   'subject': 'Ghostel — odzyskiwanie hasła / Password reset',
                   'text': text, 'html': '<div style="font:16px sans-serif;max-width:560px;margin:auto">'
                   '<h1>ghostel.app</h1><p>Odzyskiwanie hasła / Password reset</p>'
                   f'<p><a href="{html.escape(link, quote=True)}">Ustaw nowe hasło / Set a new password</a></p>'
                   '<p>Link jest jednorazowy i ważny przez 15 minut. '
                   'One use, expires in 15 minutes.</p>'
                   '<p>Jeśli to nie Ty wysłałeś prośbę, zignoruj tę wiadomość. '
                   'If you did not request this, ignore this email.</p></div>'}
        async with httpx.AsyncClient(timeout=15) as client:
            for attempt in range(2):
                try:
                    response = await client.post('https://api.resend.com/emails', json=payload,
                        headers={'Authorization': 'Bearer ' + self._key(),
                                 'Idempotency-Key': 'password-reset/' + request_id})
                    if 200 <= response.status_code < 300:
                        return True
                    if response.status_code not in (429, 500, 502, 503, 504):
                        logger.warning('Reset email rejected status=%s', response.status_code)
                        return False
                except httpx.RequestError:
                    pass
                if attempt == 0:
                    await asyncio.sleep(0.5)
        logger.warning('Reset email delivery unavailable')
        return False


class PasswordService:
    def __init__(self, db, *, hash_password, verify_password, invalidate_sessions, mailer=None, clock=None):
        self.db = db
        self.hash_password = hash_password
        self.verify_password = verify_password
        self.invalidate_sessions = invalidate_sessions
        self.mailer = mailer or ResendMailer()
        self.clock = clock or (lambda: datetime.now(timezone.utc))

    def reset_url(self) -> str:
        value = os.environ.get('PASSWORD_RESET_URL', 'https://ghostel.app/reset-password').strip()
        parts = urlsplit(value)
        if parts.scheme != 'https' or not parts.hostname or parts.username or parts.password or parts.query or parts.fragment:
            raise HTTPException(503, detail='Password recovery is temporarily unavailable.')
        return value

    async def request_reset(self, email: str) -> None:
        try:
            user = await self.db.users.find_one({'email': email})
            if not user:
                return
            now = self.clock()
            token = secrets.token_urlsafe(32)
            digest = hashlib.sha256(token.encode()).hexdigest()
            request_id = str(uuid.uuid4())
            await self.db.password_resets.insert_one({'id': request_id, 'user_id': user['id'],
                'token_hash': digest, 'auth_version': credential_version(user), 'created_at': now,
                'expires_at': now + timedelta(minutes=15), 'state': 'pending'})
            delivered = await self.mailer.send_reset(email, self.reset_url() + '#token=' + token, request_id)
            if delivered:
                await self.db.password_resets.update_one({'id': request_id}, {'$set': {'state': 'sent'}})
            else:
                await self.db.password_resets.delete_one({'id': request_id})
        except Exception as error:
            logger.warning('Password reset delivery failed type=%s', type(error).__name__)

    @staticmethod
    def require_second_factor(user: dict, code: str | None) -> bool:
        if not user.get('two_factor_enabled'):
            return True
        if not code:
            return False
        secret = user.get('totp_secret')
        if not secret or not pyotp.TOTP(secret).verify(code, valid_window=1):
            raise HTTPException(400, detail='Invalid authenticator code.')
        return True

    async def _change(self, user: dict, new_password: str, reason: str) -> dict:
        if self.verify_password(new_password, user.get('password_hash', '')):
            raise HTTPException(400, detail='Choose a password different from your current password.')
        version = credential_version(user)
        # Changing the credential version and removing old push registrations are one atomic write.
        # A concurrent reset/change or a login using the old hash cannot regain access.
        fresh = await self.db.users.find_one_and_update(
            {'id': user['id'], 'password_hash': user['password_hash'], **version_filter(version)},
            {'$set': {'password_hash': self.hash_password(new_password),
                      'password_changed_at': self.clock(), 'status': 'offline'},
             '$inc': {'auth_version': 1},
             '$unset': {key: '' for key in ('push_tokens', 'push_token', 'expo_push_token', 'push_token_type', 'push_platform')}},
            return_document=ReturnDocument.AFTER)
        if not fresh:
            raise HTTPException(400, detail=INVALID_LINK)
        try:
            await self.invalidate_sessions(user['id'], version + 1, reason)
        except Exception as error:
            # Credential versions already deny every old HTTP/WS session, even across workers.
            logger.warning('Password session cleanup failed type=%s', type(error).__name__)
        return {'changed': True, 'reauthenticate': True}

    async def reset(self, payload: ResetPasswordIn) -> dict:
        digest = hashlib.sha256(payload.token.encode()).hexdigest()
        record = await self.db.password_resets.find_one({'token_hash': digest,
            'state': 'sent', 'expires_at': {'$gt': self.clock()}})
        if not record:
            raise HTTPException(400, detail=INVALID_LINK)
        user = await self.db.users.find_one({'id': record['user_id'], **version_filter(record['auth_version'])})
        if not user:
            raise HTTPException(400, detail=INVALID_LINK)
        if not self.require_second_factor(user, payload.totp_code):
            return {'requires_2fa': True}
        result = await self._change(user, payload.new_password, 'password_reset')
        try:
            await self.db.password_resets.delete_many({'user_id': user['id'], 'auth_version': {'$lte': record['auth_version']}})
        except Exception as error:
            # The atomic version increment already invalidates every older link.
            logger.warning('Reset link cleanup failed type=%s', type(error).__name__)
        return result

    async def change(self, payload: ChangePasswordIn, user: dict) -> dict:
        if not self.verify_password(payload.current_password, user.get('password_hash', '')):
            raise HTTPException(400, detail='Current password is incorrect.')
        if not self.require_second_factor(user, payload.totp_code):
            return {'requires_2fa': True}
        return await self._change(user, payload.new_password, 'password_change')


def password_router(service, *, get_current_user, rate_limit, client_ip):
    router = APIRouter(prefix='/auth', tags=['Account security'])

    @router.post('/request-password-reset', status_code=202)
    @router.post('/forgot-password', status_code=202, include_in_schema=False)
    async def request_reset(payload: RequestResetIn, request: Request, background_tasks: BackgroundTasks):
        email = str(payload.email).strip().lower()
        await rate_limit('password-reset-ip', client_ip(request), limit=20, window_seconds=3600)
        await rate_limit('password-reset-email', email, limit=3, window_seconds=3600)
        if not service.mailer.configured:
            raise HTTPException(503, detail='Password recovery is temporarily unavailable. Please try again later.')
        service.reset_url()
        background_tasks.add_task(service.request_reset, email)
        return GENERIC_RESPONSE

    @router.post('/reset-password')
    async def reset_password(payload: ResetPasswordIn, request: Request):
        await rate_limit('password-reset-attempt-ip', client_ip(request), limit=15, window_seconds=900)
        # Also bound authenticator guesses if someone obtains a link and rotates IPs.
        await rate_limit('password-reset-attempt-link', hashlib.sha256(payload.token.encode()).hexdigest(),
                         limit=10, window_seconds=900)
        return await service.reset(payload)

    @router.post('/change-password')
    async def change_password(payload: ChangePasswordIn, request: Request, user: dict = Depends(get_current_user)):
        await rate_limit('password-change', user['id'], limit=5, window_seconds=900)
        return await service.change(payload, user)

    return router
