"""Run from website/ with python3 -m unittest."""
import base64
from pathlib import Path
import re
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

    def test_only_the_job_without_packages_may_write(self):
        text = (Path(__file__).parents[1] / '.github/workflows/website.yml').read_text(encoding='utf-8')
        before, jobs = text.split('\njobs:\n')
        self.assertIn('permissions:\n  contents: read\n', before)
        parts = re.split(r'^  (\w+):.*\n', jobs, flags=re.M)[1:]
        job = dict(zip(parts[::2], parts[1::2]))
        self.assertEqual([name for name, body in job.items() if ': write' in body], ['publish'])
        self.assertIsNone(re.search(r'\b(npm|npx|node|pip)\b', job['publish']))
        self.assertIn('npm ci', job['build'])
        self.assertIn('needs: build\n', job['publish'])
        self.assertLess(job['publish'].index('needs.build.outputs.commit'), job['publish'].index('publish.py'))
