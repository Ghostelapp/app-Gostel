"""Local MLS-only delivery gate; no MongoDB or external service needed."""
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock
from fastapi import HTTPException
from mls_delivery import MLSDelivery


async def noop(*args, **kwargs):
    pass


class MLSCutoverTests(unittest.IsolatedAsyncioTestCase):
    def service(self, enabled=True, require=True):
        db = SimpleNamespace(messages=SimpleNamespace(insert_one=AsyncMock()))
        return MLSDelivery(db, noop, noop, noop, noop, enabled=enabled,
                           require_mls_for_messages=require)

    def test_inconsistent_config_fails_closed(self):
        with self.assertRaises(RuntimeError):
            self.service(enabled=False)

    async def test_old_ciphertext_never_inserted_in_strict_mode(self):
        service = self.service()
        for conversation_id in ('first', 'different'):
            with self.assertRaises(HTTPException) as error:
                service.assert_legacy_write_allowed({'id': conversation_id})
            self.assertEqual(error.exception.status_code, 409)
            with self.assertRaises(HTTPException) as error:
                await service.insert_legacy_message(conversation_id, {'id': 'copied'})
            self.assertEqual(error.exception.status_code, 409)
        service.db.messages.insert_one.assert_not_awaited()

    async def test_compatibility_and_existing_mls_downgrade(self):
        service = self.service(enabled=False, require=False)
        service.assert_legacy_write_allowed({'id': 'old'})
        await service.insert_legacy_message('old', {'id': 'original'})
        service.db.messages.insert_one.assert_awaited_once_with({'id': 'original'})
        with self.assertRaises(HTTPException):
            service.assert_legacy_write_allowed({'e2ee_protocol': 'mls-v1'})

    def test_mls_routes_remain_registered_in_strict_mode(self):
        service = self.service()
        self.assertIn('/mls/conversations/{conversation_id}/events', {r.path for r in service.router.routes})
