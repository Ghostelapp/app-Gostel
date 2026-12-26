"""Offline regression for trusted proxy boundary and rate-limit identity."""
import ast
import hashlib
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock


class HTTPException(Exception):
    def __init__(self, status_code, detail, headers):
        self.status_code = status_code
        self.headers = headers


def load_functions():
    tree = ast.parse((Path(__file__).parents[1] / 'server.py').read_text())
    nodes = [node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
             and node.name in {'client_ip', 'enforce_rate_limit'}]
    counts = {}

    async def increment(query, update, **kwargs):
        key = query['key']
        counts[key] = counts.get(key, 0) + 1
        return {'count': counts[key]}

    env = dict(Request=object, now_utc=lambda: datetime(2026, 12, 26, tzinfo=timezone.utc),
               timedelta=timedelta, hashlib=hashlib, HTTPException=HTTPException,
               ReturnDocument=SimpleNamespace(AFTER=True), DuplicateKeyError=type('DuplicateKeyError', (Exception,), {}),
               db=SimpleNamespace(rate_limits=SimpleNamespace(find_one_and_update=AsyncMock(side_effect=increment))))
    exec(compile(ast.Module(body=nodes, type_ignores=[]), 'server.py', 'exec'), env)
    return env


def request(peer, forwarded):
    return SimpleNamespace(client=SimpleNamespace(host=peer) if peer else None,
                           headers={'x-forwarded-for': forwarded})


class ClientIPTests(unittest.IsolatedAsyncioTestCase):
    def test_raw_forwarded_headers_are_never_trusted(self):
        client_ip = load_functions()['client_ip']
        for peer in ('127.0.0.1', '::1', '203.0.113.7', '2001:db8::7'):
            with self.subTest(peer=peer):
                self.assertEqual(client_ip(request(peer, '198.51.100.1, 198.51.100.2')), peer)
        self.assertEqual(client_ip(request(None, '198.51.100.1')), 'unknown')

    async def test_varying_forwarded_header_cannot_reset_rate_limit(self):
        env = load_functions()
        for header in ('198.51.100.1', '198.51.100.2'):
            await env['enforce_rate_limit']('auth-register-ip', env['client_ip'](request('127.0.0.1', header)),
                                            limit=2, window_seconds=60)
        with self.assertRaises(HTTPException) as error:
            await env['enforce_rate_limit']('auth-register-ip', env['client_ip'](request('127.0.0.1', '198.51.100.3')),
                                            limit=2, window_seconds=60)
        self.assertEqual(error.exception.status_code, 429)
        self.assertEqual(error.exception.headers['Retry-After'], '60')

    async def test_distinct_asgi_clients_have_independent_buckets(self):
        env = load_functions()
        for peer in ('203.0.113.1', '203.0.113.2'):
            await env['enforce_rate_limit']('auth-login-ip', env['client_ip'](request(peer, '198.51.100.1')),
                                            limit=1, window_seconds=60)
