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
            return '2.0.1', []

        old = {'win/x64/stable': {'checked': 'previous', 'build': '2.0.0'}}
        rows = feeds.refresh(old, read)['targets']
        self.assertEqual(len(rows), 18)
        self.assertEqual(rows['win/x64/stable'], dict(old['win/x64/stable'], unavailable=True))
        self.assertEqual(rows['osx/arm64/ptb']['build'], '2.0.1')

    def test_history_is_per_target_and_survives_rollbacks(self):
        old = {'win/x64/stable': {'checked': 'previous', 'build': '2.0.0'}}
        rows = feeds.refresh(old, lambda _: ('2.0.2', ['2.0.1']))['targets']
        history = rows['win/x64/stable']['history']
        self.assertEqual(history, [{'build': '2.0.0', 'checked': 'previous'}, {'build': '2.0.1'}])
        self.assertEqual(rows['win/x64/ptb']['history'], [{'build': '2.0.1'}])
        rollback = feeds.observed(rows['win/x64/stable'], '2.0.0', [])
        self.assertEqual([r['build'] for r in rollback], ['2.0.2', '2.0.1'])
        self.assertEqual(feeds.observed(rows['win/x64/stable'], '2.0.2', []), history)
        self.assertEqual(len(feeds.observed({}, '500', list(map(str, range(300))))), 100)

    def test_prior_versions_from_update_manifest(self):
        data = dict(full={'host_version':[2, 0, 3]}, deltas=[
            {'host_version':[2, 0, 1]}, {}, None, {'host_version':'unsafe'},
            {'host_version':'2.0.1'}, {'host_version':'2.0.3'}])
        self.assertEqual(feeds.manifest(data), ('2.0.3', ['2.0.1']))
