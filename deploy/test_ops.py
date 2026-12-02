import json
from pathlib import Path
import tempfile
import unittest
import ops


class BackupManifestTests(unittest.TestCase):
    def test_tampered_or_incomplete_backup_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            names = ['postgres.dump', 'globals.sql', 'config.tar.gz', 'roles.json']
            for name in names:
                (root / name).write_bytes(b'backup fixture')
            manifest = {'kind': ops.KIND, 'status': 'complete', 'files': {
                name: {'bytes': (root / name).stat().st_size, 'sha256': ops.sha256(root / name)} for name in names}}
            ops.private_json(root / 'manifest.json', manifest)
            self.assertEqual(ops.verified_manifest(root)['status'], 'complete')
            (root / 'postgres.dump').write_bytes(b'changed backup')
            with self.assertRaises(ValueError):
                ops.verified_manifest(root)
            manifest['status'] = 'creating'
            ops.private_json(root / 'manifest.json', manifest)
            with self.assertRaises(ValueError):
                ops.verified_manifest(root)

    def test_inventory_quotes_identifiers_and_private_metadata(self):
        query = ops.inventory_query([['profiles', 'unsafe"table']])
        self.assertIn('"unsafe""table"', query)
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / 'status.json'
            ops.private_json(file, {'status': 'ok'})
            self.assertEqual(file.stat().st_mode & 0o077, 0)
            self.assertEqual(json.loads(file.read_text())['status'], 'ok')

    def test_backup_discovery_ignores_unrelated_and_symlinked_directories(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            folder = root / '.backups'
            folder.mkdir()
            unrelated = folder / 'important-other-backup'
            unrelated.mkdir()
            (folder / 'backup-20260101T000000Z-01234567').symlink_to(unrelated, target_is_directory=True)
            self.assertEqual(ops.backups(root), [])
            self.assertTrue(unrelated.exists())


class ExternalDeliveryTests(unittest.TestCase):
    def test_alert_is_opt_in_and_invalid_configuration_never_sends(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as directory, patch.dict(ops.os.environ, {}, clear=True):
            root = Path(directory)
            self.assertEqual(ops.deliver_alert(root, {'status': 'failed'}), 'not_configured')
            for url in ['http://example.test', 'https://user:secret@example.test', 'https://example.test/#secret']:
                with patch.dict(ops.os.environ, {'FIRSTORDER_ALERT_WEBHOOK_URL': url}):
                    self.assertEqual(ops.deliver_alert(root, {'status': 'failed'}), 'invalid_configuration')

    def test_alert_suppression_recovery_and_failure_retry(self):
        from unittest.mock import patch, MagicMock
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / '.ops').mkdir()
            response = MagicMock()
            response.__enter__.return_value.status = 200
            opener = MagicMock()
            opener.open.return_value = response
            with patch.dict(ops.os.environ, {'FIRSTORDER_ALERT_WEBHOOK_URL': 'https://example.test/alert'}, clear=True), patch.object(ops.urllib.request, 'build_opener', return_value=opener):
                failure = {'status': 'failed', 'checks': {'catalog': False, 'auth': True}, 'secret': 'must not send'}
                self.assertEqual(ops.deliver_alert(root, failure), 'sent')
                self.assertEqual(ops.deliver_alert(root, failure), 'suppressed')
                request = opener.open.call_args.args[0]
                self.assertNotIn('must not send', request.data.decode())
                self.assertEqual(json.loads(request.data)['failed_checks'], ['catalog'])
                self.assertEqual(ops.deliver_alert(root, {'status': 'ok'}), 'not_needed')
                opener.open.side_effect = OSError('secret URL')
                self.assertEqual(ops.deliver_alert(root, failure), 'failed')
                self.assertEqual(ops.deliver_alert(root, failure), 'failed')

    def test_export_never_runs_without_verified_backup_and_owner_configuration(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as directory, patch.dict(ops.os.environ, {}, clear=True), patch.object(ops, 'execute') as execute:
            root = Path(directory)
            with self.assertRaises(FileNotFoundError):
                ops.export_backup(root, root / 'missing')
            with patch.object(ops, 'verified_manifest', return_value={}):
                with self.assertRaises(ValueError):
                    ops.export_backup(root, root)
            execute.assert_not_called()

    def test_export_passes_only_ciphertext_to_hook_and_cleans_up(self):
        from unittest.mock import patch, MagicMock
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / '.ops').mkdir()
            backup = root / 'backup-20261202T000000Z-01234567'
            backup.mkdir()
            hook = root / 'upload'
            hook.write_text('#!/bin/sh\nexit 0\n')
            hook.chmod(0o700)
            tar = MagicMock()
            tar.wait.return_value = 0
            tar.poll.return_value = 0
            observed = []
            def encrypt(args, **kwargs):
                self.assertEqual(args[:3], ['age', '-r', 'age1testrecipient'])
                self.assertIs(kwargs['stdin'], tar.stdout)
                Path(args[4]).write_bytes(b'ciphertext fixture')
            def upload(args, **kwargs):
                self.assertEqual(args[0], str(hook))
                file = Path(args[1])
                observed.append(file)
                self.assertEqual(file.suffix, '.age')
                self.assertEqual(file.read_bytes(), b'ciphertext fixture')
                self.assertEqual(file.stat().st_mode & 0o077, 0)
            with patch.dict(ops.os.environ, {'FIRSTORDER_BACKUP_AGE_RECIPIENT': 'age1testrecipient', 'FIRSTORDER_BACKUP_EXPORT_HOOK': str(hook)}, clear=True), patch.object(ops, 'verified_manifest', return_value={}), patch.object(ops.subprocess, 'Popen', return_value=tar), patch.object(ops.subprocess, 'run', side_effect=encrypt), patch.object(ops, 'execute', side_effect=upload):
                self.assertEqual(ops.export_backup(root, backup)['status'], 'ok')
            self.assertEqual(len(observed), 1)
            self.assertFalse(observed[0].exists())
            self.assertTrue(backup.exists())
            self.assertTrue((root / '.ops/latest-export.json').exists())

    def test_failed_encryption_never_uploads_or_leaves_temporary_files(self):
        from unittest.mock import patch, MagicMock
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / '.ops').mkdir()
            hook = root / 'upload'
            hook.touch()
            hook.chmod(0o700)
            tar = MagicMock()
            tar.poll.return_value = None
            with patch.dict(ops.os.environ, {'FIRSTORDER_BACKUP_AGE_RECIPIENT': 'age1testrecipient', 'FIRSTORDER_BACKUP_EXPORT_HOOK': str(hook)}, clear=True), patch.object(ops, 'verified_manifest', return_value={}), patch.object(ops.subprocess, 'Popen', return_value=tar), patch.object(ops.subprocess, 'run', side_effect=OSError('age failed')), patch.object(ops, 'execute') as upload:
                with self.assertRaises(OSError):
                    ops.export_backup(root, root)
                upload.assert_not_called()
            tar.kill.assert_called_once()
            self.assertEqual(list((root / '.ops').glob('backup-export-*')), [])
