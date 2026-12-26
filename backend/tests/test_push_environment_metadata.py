"""Exercise the registration handler without a live database or network."""
import ast
import asyncio
from datetime import datetime, timezone
import logging
from pathlib import Path
from types import SimpleNamespace
from typing import Optional, Literal
from unittest.mock import AsyncMock

from pydantic import BaseModel, Field, ValidationError
import pytest


def functions():
    tree = ast.parse((Path(__file__).parents[1] / 'server.py').read_text())
    names = {'PushTokenIn', 'normalize_push_device_id', 'user_push_targets', 'register_push_token'}
    nodes = [node for node in tree.body if getattr(node, 'name', '') in names]
    for node in nodes:
        node.decorator_list = []
    users = SimpleNamespace(update_one=AsyncMock())
    scope = dict(Optional=Optional, Literal=Literal, BaseModel=BaseModel, Field=Field,
                 Depends=lambda _: None, get_current_user=lambda: None,
                 db=SimpleNamespace(users=users), logger=logging.getLogger('test'),
                 remove_push_device_from_other_users=AsyncMock(),
                 remove_push_token_from_users=AsyncMock(),
                 sync_user_push_legacy_fields=AsyncMock(), now_utc=lambda: datetime.now(timezone.utc))
    exec(compile(ast.Module(body=nodes, type_ignores=[]), 'server.py', 'exec'), scope)
    return scope, users


@pytest.mark.parametrize('environment', [None, 'sandbox', 'production'])
def test_registration_persists_environment_and_forwards_it_to_delivery(environment):
    scope, users = functions()
    payload = scope['PushTokenIn'](token='test-voip-token', platform='ios', token_type='voip',
                                   device_id='test-device-1', apns_environment=environment)
    result = asyncio.run(scope['register_push_token'](payload, {'id': 'test-user', '_auth_sid': 'test-session'}))
    assert result['registered']
    entry = next(call.args[1]['$addToSet']['push_tokens'] for call in users.update_one.call_args_list
                 if '$addToSet' in call.args[1])
    assert entry.get('apns_environment') == environment
    targets = scope['user_push_targets']({'push_tokens': [entry]})
    assert targets[0]['apns_environment'] == environment


def test_environment_cannot_be_an_arbitrary_endpoint():
    scope, _ = functions()
    with pytest.raises(ValidationError):
        scope['PushTokenIn'](token='test-token', apns_environment='other-server')


def test_environment_ignored_for_android_fcm():
    scope, users = functions()
    payload = scope['PushTokenIn'](token='test-token', platform='android', token_type='fcm', apns_environment='production')
    asyncio.run(scope['register_push_token'](payload, {'id': 'test-user'}))
    entry = next(call.args[1]['$addToSet']['push_tokens'] for call in users.update_one.call_args_list
                 if '$addToSet' in call.args[1])
    assert 'apns_environment' not in entry
