#!/usr/bin/env python3
"""Read-only MLS readiness checks. Never print DB names, credentials or message IDs."""
import argparse
import os
import sys
from pathlib import Path


MAX_EVENTS = 100_000


def inspect_topology(db):
    hello = db.command('hello')
    if hello.get('msg') == 'isdbgrid':
        return [('BLOCK', 'Sharded cluster needs manual global unique-index and transaction verification')]
    if not hello.get('setName'):
        return [('BLOCK', 'MongoDB standalone: MLS requires transactions on a replica set')]
    if not hello.get('isWritablePrimary') or hello.get('logicalSessionTimeoutMinutes') is None:
        return [('BLOCK', 'Replica-set primary and logical sessions are required')]
    return [('PASS', 'Replica-set primary and logical sessions available')]


def inspect_index(collection, fields, partial=None):
    """Existing conflicting index options block startup; missing is created by MLS."""
    # New databases may legitimately have no collection yet. PyMongo exposes
    # NamespaceNotFound as code 26; do not hide any other exception.
    try:
        indexes = list(collection.list_indexes())
    except Exception as error:
        if getattr(error, 'code', None) == 26:
            indexes = []
        else:
            raise
    for index in indexes:
        if list(index['key'].items()) != fields:
            continue
        actual = index.get('partialFilterExpression')
        if index.get('unique') is True and not index.get('sparse') and actual == partial:
            return 'PASS'
        return 'BLOCK'
    return 'PENDING'


def inspect_copy(db, digest_fn, max_rows=MAX_EVENTS):
    """Use only on an isolated restored copy with all application writers stopped."""
    findings = inspect_topology(db)
    expected_indexes = [
        ('user session unique index', db.user_sessions, [('id', 1)], None),
        ('MLS conversation sequence index', db.mls_events, [('conversation_id', 1), ('seq', 1)], None),
        ('MLS global wire digest index', db.mls_events, [('wire_digest', 1)], {'wire_digest': {'$exists': True}}),
    ]
    for label, collection, fields, partial in expected_indexes:
        status = inspect_index(collection, fields, partial)
        findings.append((status, label + (' will be created during MLS startup' if status == 'PENDING' else '')))

    sessions = set()
    count = invalid = duplicate = 0
    for row in db.user_sessions.find({}, {'_id': 0, 'id': 1}, limit=max_rows + 1):
        count += 1
        if count > max_rows:
            findings.append(('BLOCK', 'Session audit exceeded its row limit; review a larger isolated copy'))
            break
        value = row.get('id')
        if not isinstance(value, str) or not value:
            invalid += 1
        elif value in sessions:
            duplicate += 1
        else:
            sessions.add(value)
    findings.append(('BLOCK' if invalid or duplicate else 'PASS',
                     f'Sessions checked: {min(count, max_rows)}; invalid IDs: {invalid}; duplicate IDs: {duplicate}'))

    count = malformed = repeated_wire = repeated_seq = mismatches = missing = 0
    seen_wire, seen_seq = set(), set()
    projection = {'_id': 0, 'message': 1, 'wire_digest': 1, 'conversation_id': 1, 'seq': 1}
    for row in db.mls_events.find({}, projection, limit=max_rows + 1):
        count += 1
        if count > max_rows:
            findings.append(('BLOCK', 'MLS event audit exceeded its row limit; review a larger isolated copy'))
            break
        room, seq = row.get('conversation_id'), row.get('seq')
        if not isinstance(room, str) or not room or not isinstance(seq, int) or isinstance(seq, bool) or seq < 0:
            malformed += 1
        else:
            sequence = (room, seq)
            if sequence in seen_seq:
                repeated_seq += 1
            seen_seq.add(sequence)
        try:
            digest = digest_fn(row.get('message'))
        except (ValueError, TypeError):
            malformed += 1
            continue
        if digest in seen_wire:
            repeated_wire += 1
        seen_wire.add(digest)
        if 'wire_digest' not in row:
            missing += 1
        elif row['wire_digest'] != digest:
            mismatches += 1
    findings.append(('BLOCK' if malformed or repeated_wire or repeated_seq or mismatches else 'PASS',
                     f'MLS events checked: {min(count, max_rows)}; malformed fields: {malformed}; duplicate ciphertexts: {repeated_wire}; '
                     f'duplicate sequence keys: {repeated_seq}; mismatched digests: {mismatches}'))
    if missing:
        findings.append(('PENDING', f'{missing} historic events require the startup digest backfill'))
    return findings


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--env-file', type=Path, help='Read only MONGO_URL and DB_NAME from a protected environment file')
    parser.add_argument('--restored-copy', action='store_true', help='Confirm the DB is an isolated restored copy with no writers; scan index and event invariants')
    parser.add_argument('--max-rows', type=int, default=MAX_EVENTS, help='Maximum sessions/events to scan (per collection) on a restored copy')
    args = parser.parse_args()
    if not 1 <= args.max_rows <= 1_000_000:
        parser.error('--max-rows must be within 1..1000000')
    try:
        from pymongo import MongoClient
        from dotenv import dotenv_values
        # Same digest validation used for the real MLS startup backfill.
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
        from mls_delivery import wire_digest
        if args.env_file:
            if not args.env_file.is_file():
                raise ValueError('Missing environment file')
            settings = dotenv_values(args.env_file)
        else:
            settings = os.environ
        uri, name = settings.get('MONGO_URL'), settings.get('DB_NAME')
        if not uri or not name:
            raise ValueError('Missing DB configuration')
        with MongoClient(uri, serverSelectionTimeoutMS=5000, connectTimeoutMS=5000, timeoutMS=15000) as client:
            db = client[name]
            findings = inspect_copy(db, wire_digest, args.max_rows) if args.restored_copy else inspect_topology(db)
    except Exception:
        print('BLOCK: DB connection, permissions, dependencies or audit failed; no data changed')
        return 2
    for status, label in findings:
        print(f'{status} {label}')
    print('INFO: Read-only result does not verify backups, physical devices, build signing or actual MLS startup.')
    return 1 if any(status == 'BLOCK' for status, _ in findings) else 0


if __name__ == '__main__':
    raise SystemExit(main())
