"""Verify the read-only migration guard without network or database writes."""
import base64
import hashlib
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import importlib.util
import pathlib
import unittest
from types import SimpleNamespace
from contextlib import contextmanager

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / 'scripts/check-mls-cutover-readiness.py'
spec = importlib.util.spec_from_file_location('mls_preflight', SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def digest(value):
    if not isinstance(value, str) or not value:
        raise ValueError('invalid fixture')
    return hashlib.sha256(value.encode()).hexdigest()


class Collection:
    def __init__(self, rows=(), indexes=()):
        self.rows, self.indexes = rows, indexes

    def list_indexes(self):
        return iter(self.indexes)

    def find(self, query, projection, *, limit):
        assert query == {}
        assert projection['_id'] == 0
        return iter(self.rows[:limit])


def db(rows=(), sessions=(), *, hello=None, indexes=()):
    return SimpleNamespace(command=lambda value: hello if hello is not None else {
        'setName': 'synthetic', 'isWritablePrimary': True, 'logicalSessionTimeoutMinutes': 30},
        user_sessions=Collection(sessions), mls_events=Collection(rows, indexes))


def event(message='synthetic', room='room', seq=1, **fields):
    return dict(message=message, conversation_id=room, seq=seq, **fields)


class ReadinessTests(unittest.TestCase):
    def test_blocks_standalone_secondary_and_unverified_sharding(self):
        for topology in ({'isWritablePrimary': True}, {'setName':'rs', 'isWritablePrimary':False}, {'msg':'isdbgrid'}):
            with self.subTest(topology=topology):
                self.assertEqual(module.inspect_topology(db(hello=topology))[0][0], 'BLOCK')

    def test_healthy_copy_has_only_pass_or_pending_and_reports_backfill(self):
        findings = module.inspect_copy(db([event(), event('other', seq=2, wire_digest=digest('other'))], [{'id':'a'}]), digest)
        self.assertNotIn('BLOCK', [status for status, _ in findings])
        self.assertIn(('PENDING', '1 historic events require the startup digest backfill'), findings)

    def test_blocks_duplicate_wire_across_rooms_and_duplicate_sequence(self):
        findings = module.inspect_copy(db([event(), event(room='different'), event('other')]), digest)
        self.assertTrue(any(status == 'BLOCK' and 'duplicate ciphertexts: 1' in label and 'duplicate sequence keys: 1' in label for status, label in findings))
        self.assertNotIn('synthetic', str(findings))
        self.assertNotIn('different', str(findings))

    def test_blocks_mismatched_hash_invalid_fields_and_session_duplicates(self):
        findings = module.inspect_copy(db([event(wire_digest='bad'), event(None,seq=2)], [{'id':'a'},{'id':'a'},{}]), digest)
        self.assertTrue(any(status == 'BLOCK' and 'mismatched digests: 1' in label for status, label in findings))
        self.assertTrue(any(status == 'BLOCK' and 'duplicate IDs: 1' in label and 'invalid IDs: 1' in label for status, label in findings))

    def test_incomplete_scan_and_wrong_index_options_block(self):
        findings = module.inspect_copy(db([event(), event('other', seq=2)], indexes=[{'key':{'wire_digest':1}, 'unique':False}]), digest, 1)
        self.assertIn(('BLOCK', 'MLS global wire digest index'), findings)
        self.assertTrue(any(status == 'BLOCK' and 'exceeded' in label for status, label in findings))

    def test_namespace_missing_is_pending_but_permissions_errors_propagate(self):
        class Missing(Collection):
            def list_indexes(self):
                exc = RuntimeError('fixture'); exc.code=26; raise exc
        class Denied(Collection):
            def list_indexes(self):
                exc = RuntimeError('fixture'); exc.code=13; raise exc
        self.assertEqual(module.inspect_index(Missing(), [('id', 1)]), 'PENDING')
        with self.assertRaises(RuntimeError):
            module.inspect_index(Denied(), [('id', 1)])


@unittest.skipUnless(os.environ.get('MONGOD'), 'MONGOD not requested; offline tests still run')
class RealMongoReadinessTests(unittest.TestCase):
    @contextmanager
    def local_db(self, replica=False):
        from pymongo import MongoClient
        binary = shutil.which(os.environ['MONGOD'])
        self.assertIsNotNone(binary, 'requested mongod is missing')
        with tempfile.TemporaryDirectory(prefix='ghostel-readiness-') as name:
            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0))
                port = sock.getsockname()[1]
            args = [binary, '--bind_ip', '127.0.0.1', '--port', str(port), '--dbpath', name, '--nounixsocket', '--logpath', str(pathlib.Path(name) / 'mongo.log')]
            if replica:
                args += ['--replSet', 'readiness-fixture']
            process = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            uri = f'mongodb://127.0.0.1:{port}/?directConnection=true'
            client = MongoClient(uri, serverSelectionTimeoutMS=500, connectTimeoutMS=500)
            try:
                for _ in range(100):
                    try:
                        client.admin.command('ping')
                        break
                    except Exception:
                        if process.poll() is not None:
                            self.fail('synthetic MongoDB did not start')
                        time.sleep(.1)
                else:
                    self.fail('synthetic MongoDB did not become ready')
                if replica:
                    client.admin.command('replSetInitiate', {'_id': 'readiness-fixture', 'members': [{'_id': 0, 'host': f'127.0.0.1:{port}'}]})
                    for _ in range(100):
                        if client.admin.command('hello').get('isWritablePrimary'):
                            break
                        time.sleep(.1)
                    else:
                        self.fail('synthetic MongoDB did not elect a primary')
                yield client['synthetic_readiness'], uri
            finally:
                client.close()
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()

    def check_cli(self, uri, *args):
        env = dict(os.environ, MONGO_URL=uri, DB_NAME='synthetic_readiness')
        return subprocess.run([sys.executable, str(SCRIPT), *args], env=env, capture_output=True, text=True, timeout=30)

    def test_real_standalone_blocks_and_replica_audit_does_not_mutate(self):
        with self.local_db() as (_, uri):
            result = self.check_cli(uri)
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertIn('standalone', result.stdout)
        with self.local_db(replica=True) as (database, uri):
            # Empty collections are a normal pre-MLS state.
            result = self.check_cli(uri, '--restored-copy')
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(database.list_collection_names(), [])
            one = base64.b64encode(b'synthetic payload').decode()
            two = base64.b64encode(b'other synthetic payload').decode()
            database.user_sessions.insert_one({'id':'synthetic session'})
            database.mls_events.insert_many([event(one), event(two, seq=2, wire_digest=hashlib.sha256(b'other synthetic payload').hexdigest())])
            database.mls_events.create_index('wire_digest', unique=True, partialFilterExpression={'wire_digest':{'$exists':True}})
            prior = list(database.mls_events.find({}))
            prior_indexes = list(database.mls_events.list_indexes())
            result = self.check_cli(uri, '--restored-copy')
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn('1 historic events', result.stdout)
            self.assertNotIn(one, result.stdout)
            self.assertNotIn(uri, result.stdout)
            self.assertEqual(list(database.mls_events.find({})), prior)
            self.assertEqual(list(database.mls_events.list_indexes()), prior_indexes)
            database.mls_events.insert_one(event(one, room='different'))
            result = self.check_cli(uri, '--restored-copy')
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertIn('duplicate ciphertexts: 1', result.stdout)
            self.assertEqual(database.mls_events.count_documents({}), 3)


if __name__ == '__main__':
    unittest.main()
