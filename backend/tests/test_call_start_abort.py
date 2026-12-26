"""Cancellation before/after commit never leaves an unowned ringing call."""
import asyncio
from datetime import datetime, timezone
from unittest.mock import AsyncMock
import httpx
import pytest
from fastapi import HTTPException
from test_password_sessions import server

CALL_ID = '7aa69e26-f678-436f-a4b6-e067619950be'
USER = {'id':'caller','_auth_sid':'phone-a'}


@pytest.mark.asyncio
async def test_abort_before_start_prevents_late_creation(server):
    result = await server.abort_call_start(CALL_ID, USER)
    assert result['pending_start']
    assert await server.call_start_aborted(CALL_ID, USER)
    assert not await server.call_start_aborted(CALL_ID, {'id':'other','_auth_sid':'phone-a'})
    assert not await server.call_start_aborted(CALL_ID, {'id':'caller','_auth_sid':'phone-b'})
    await server.db.conversations.insert_one({'id':'chat','member_ids':['caller','callee'],'type':'direct'})
    server.ensure_direct_conversation_not_blocked = AsyncMock()
    server.require_conversation_e2ee_ready = AsyncMock(return_value=[{'id':'caller','e2ee_public_key':'synthetic'},{'id':'callee','e2ee_public_key':'synthetic'}])
    with pytest.raises(HTTPException) as error:
        await server.start_call(server.CallStartIn(conversation_id='chat',mode='audio',call_id=CALL_ID),USER)
    assert error.value.status_code == 409
    assert await server.db.calls.count_documents({'id':CALL_ID}) == 0


@pytest.mark.asyncio
async def test_abort_after_commit_ends_only_its_call(server):
    await server.db.calls.insert_one({'id':CALL_ID,'caller_id':'caller','callerDeviceId':'phone-a','member_ids':['caller','callee'],'status':'ringing','ended_at':None,'answered_at':None})
    server.broadcast_to_members = AsyncMock()
    server._send_call_control_push = AsyncMock()
    result = await server.abort_call_start(CALL_ID,USER)
    assert result['ended'] and result['status']=='cancelled'
    assert (await server.db.calls.find_one({'id':CALL_ID}))['ended_at']
    await asyncio.sleep(0)


@pytest.mark.asyncio
async def test_abort_during_insert_cancels_before_incoming_broadcast(server):
    await server.db.conversations.insert_one({'id':'chat','member_ids':['caller','callee'],'type':'direct'})
    server.ensure_direct_conversation_not_blocked = AsyncMock()
    server.require_conversation_e2ee_ready = AsyncMock(return_value=[{'id':'caller','e2ee_public_key':'synthetic'},{'id':'callee','e2ee_public_key':'synthetic'}])
    server.expire_stale_ringing_calls_for_user = AsyncMock()
    original = server.call_start_aborted
    async def delayed_abort(call_id,user):
        if await server.db.calls.count_documents({'id':call_id}):
            await server.db.call_start_cancellations.update_one({'call_id':call_id,'user_id':user['id'],'session_id':user['_auth_sid']},{'$set':{'expires_at':datetime(2099,1,1,tzinfo=timezone.utc)}},upsert=True)
        return await original(call_id,user)
    server.call_start_aborted = delayed_abort
    server.broadcast_to_members = AsyncMock()
    server._send_call_control_push = AsyncMock()
    with pytest.raises(HTTPException) as error:
        await server.start_call(server.CallStartIn(conversation_id='chat',mode='audio',call_id=CALL_ID),USER)
    assert error.value.status_code == 409
    assert (await server.db.calls.find_one({'id':CALL_ID}))['status']=='cancelled'
    assert all(call.args[1]['type'] != 'call:incoming' for call in server.broadcast_to_members.call_args_list)
    await asyncio.sleep(0)


@pytest.mark.asyncio
async def test_abort_cannot_end_another_device_or_account_call(server):
    await server.db.calls.insert_one({'id':CALL_ID,'caller_id':'caller','callerDeviceId':'phone-a','member_ids':['caller','callee'],'status':'ringing','ended_at':None})
    for user in [{'id':'callee','_auth_sid':'phone-b'},{'id':'caller','_auth_sid':'phone-b'}]:
        with pytest.raises(HTTPException) as error:
            await server.abort_call_start(CALL_ID,user)
        assert error.value.status_code == 403
    assert (await server.db.calls.find_one({'id':CALL_ID}))['status']=='ringing'
