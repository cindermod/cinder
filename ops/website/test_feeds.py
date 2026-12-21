import unittest

import feeds


class FeedTests(unittest.TestCase):
    def test_manifest_values(self):
        self.assertEqual(feeds.version([2, 0, 101989]), '2.0.101989')
        for bad in (None, '', [True], '1../a', [5, -12]):
            with self.assertRaises(ValueError):
                feeds.version(bad)

    def test_partial_outage(self):
        def read(target):
            if target == ('win', 'x64', 'stable'):
                raise OSError()
            return '2.0.1'

        old = {'win/x64/stable': {'checked': 'previous', 'build': '2.0.0'}}
        rows = feeds.refresh(old, read)['targets']
        self.assertEqual(len(rows), 18)
        self.assertEqual(rows['win/x64/stable'], dict(old['win/x64/stable'], unavailable=True))
        self.assertEqual(rows['osx/arm64/ptb']['build'], '2.0.1')
