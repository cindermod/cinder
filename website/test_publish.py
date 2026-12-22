"""Run from website/ with python3 -m unittest."""
import base64
import subprocess
import unittest

import publish


class PublishTests(unittest.TestCase):
    def test_only_static_output_is_allowed(self):
        for name in ('index.html', 'static/night.css', 'static/compat.json', 'static/build.txt', '__next._tree.txt',
                     'builds/__next._full.txt', '_next/static/css/a1.css', '_next/static/chunks/app/builds/page-1.js'):
            self.assertTrue(publish.allowed(name), name)
        for name in ('../index.html', 'static/x.html', 'static/data.json', 'server.mjs', '.git/config',
                     '_next/server/app.js', 'index.html\n'):
            self.assertFalse(publish.allowed(name), name)

    def test_only_changes_are_sent(self):
        oid = subprocess.check_output(['git', 'hash-object', '--stdin'], input=b'same').decode().strip()
        tree = dict(truncated=False, tree=[
            dict(path='a.html', type='blob', mode='100644', sha=oid), dict(path='static', type='tree'),
            dict(path='b.html', type='blob', mode='100755', sha=oid), dict(path='old.html', type='blob', mode='100644', sha=oid)])
        delta = publish.changes(tree, {'a.html': b'same', 'b.html': b'same', 'new.html': b'new'})
        self.assertEqual([(a['path'], base64.b64decode(a['contents'])) for a in delta['additions']],
                         [('b.html', b'same'), ('new.html', b'new')])
        self.assertEqual(delta['deletions'], [dict(path='old.html')])
        with self.assertRaises(ValueError):
            publish.changes(dict(truncated=True, tree=[]), {})
