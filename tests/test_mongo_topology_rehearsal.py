"""Rehearse authenticated standalone -> replica set on synthetic local data."""
import base64
import hashlib
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time
import unittest

from bson import BSON
from pymongo import MongoClient


@unittest.skipUnless(os.environ.get('MONGOD'), 'Set MONGOD to the local test binary')
class TopologyRehearsal(unittest.TestCase):
    def test_same_data_and_credentials_survive_replica_set_conversion(self):
        with tempfile.TemporaryDirectory(prefix='ghostel-topology-') as name:
            root = Path(name)
            data = root / 'data'
            data.mkdir()
            key = root / 'replica.key'
            key.write_text(base64.b64encode(secrets.token_bytes(756)).decode())
            key.chmod(0o600)
            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0))
                port = sock.getsockname()[1]
            password = secrets.token_urlsafe(32)
            uri = f'mongodb://operator:{password}@127.0.0.1:{port}/?authSource=admin&directConnection=true'
            process = None

            def stop():
                nonlocal process
                if process:
                    process.terminate()
                    try:
                        process.wait(timeout=15)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()
                    process = None

            def start(replica=False):
                nonlocal process
                args = [os.environ['MONGOD'], '--dbpath', str(data), '--bind_ip', '127.0.0.1',
                        '--port', str(port), '--nounixsocket', '--auth', '--logpath', str(root / 'mongo.log'), '--logappend']
                if replica:
                    args += ['--replSet', 'ghostel-rehearsal', '--keyFile', str(key)]
                process = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                probe = MongoClient(f'mongodb://127.0.0.1:{port}/?directConnection=true', serverSelectionTimeoutMS=500)
                try:
                    for _ in range(120):
                        try:
                            probe.admin.command('ping')
                            return
                        except Exception:
                            self.assertIsNone(process.poll(), 'Local synthetic MongoDB failed')
                            time.sleep(.1)
                    self.fail('Local synthetic MongoDB startup timed out')
                finally:
                    probe.close()

            try:
                start()
                with MongoClient(f'mongodb://127.0.0.1:{port}/?directConnection=true') as initial:
                    initial.admin.command('createUser', 'operator', pwd=password, roles=['root'])
                with MongoClient(uri) as client:
                    client.synthetic.records.insert_many([{'_id': i, 'synthetic': f'value-{i}'} for i in range(12)])
                    client.synthetic.records.create_index('synthetic', unique=True)
                    prior = list(client.synthetic.records.find({}).sort('_id', 1))
                    checksum = hashlib.sha256(b''.join(BSON.encode(row) for row in prior)).hexdigest()
                    indexes = list(client.synthetic.records.list_indexes())
                    self.assertNotIn('setName', client.admin.command('hello'))
                    locked = client.admin.command({'fsync': 1, 'lock': True})
                    self.assertEqual(locked['lockCount'], 1)
                    try:
                        self.assertEqual(list(client.synthetic.records.find({}).sort('_id', 1)), prior)
                    finally:
                        self.assertEqual(client.admin.command({'fsyncUnlock': 1})['lockCount'], 0)
                stop()
                start(replica=True)
                with MongoClient(uri, serverSelectionTimeoutMS=5000) as client:
                    client.admin.command('replSetInitiate', {'_id': 'ghostel-rehearsal',
                        'members': [{'_id': 0, 'host': f'127.0.0.1:{port}'}]})
                    for _ in range(120):
                        if client.admin.command('hello').get('isWritablePrimary'):
                            break
                        time.sleep(.1)
                    else:
                        self.fail('Replica set did not elect a primary')
                    actual = list(client.synthetic.records.find({}).sort('_id', 1))
                    self.assertEqual(hashlib.sha256(b''.join(BSON.encode(row) for row in actual)).hexdigest(), checksum)
                    self.assertEqual(list(client.synthetic.records.list_indexes()), indexes)
                    with client.start_session() as session:
                        session.start_transaction()
                        client.synthetic.records.insert_one({'_id': 99, 'synthetic': 'aborted'}, session=session)
                        session.abort_transaction()
                    self.assertIsNone(client.synthetic.records.find_one({'_id': 99}))
                    self.assertTrue(client.synthetic.command('validate', 'records')['valid'])
                stop()
                start(replica=True)
                with MongoClient(uri, serverSelectionTimeoutMS=10000) as client:
                    for _ in range(120):
                        if client.admin.command('hello').get('isWritablePrimary'):
                            break
                        time.sleep(.1)
                    self.assertEqual(list(client.synthetic.records.find({}).sort('_id', 1)), prior)
                    self.assertEqual(client.admin.command('hello')['setName'], 'ghostel-rehearsal')
            finally:
                stop()


if __name__ == '__main__':
    unittest.main()
