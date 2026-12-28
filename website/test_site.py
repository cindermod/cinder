"""Run from website/ with python3 -m unittest."""
import json
from html import unescape
import re
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import build
import build_coverage as coverage
import handbook
import publish
from check_export import (PreviewCheck, check_download, check_ids, check_menu, check_names, check_not_found,
                          check_places, check_release, check_systems, is_docs_link, DISCORD)


class SiteTests(unittest.TestCase):
    def test_visible_checkbox_prop(self):
        page = PreviewCheck()
        page.feed('<input checked aria-checked="true"><script>{"defaultChecked": true}</script>')
        page.feed('<style>.defaultChecked { color: green }</style><!-- defaultChecked -->')
        with self.assertRaisesRegex(ValueError, 'Visible defaultChecked'):
            page.feed('<p>Leave <strong>this option</strong> defaultChecked.</p>')

    def test_the_download_has_its_checksum(self):
        plan = {'released': True, 'systems': ['windows'], 'version': '1.2.3', 'installer': 'https://example.org/setup.exe',
                'installerSha256': 'ab' * 32, 'github': 'https://example.org/releases'}
        parts = ['<a href="https://example.org/setup.exe">Download</a>', f'<code>{"ab" * 32}</code>',
                 '<a href="https://example.org/releases/tag/v1.2.3">GitHub</a>']
        check_download('install.html', ''.join(parts), plan)
        for part in parts:
            with self.assertRaisesRegex(ValueError, 'the download has no'):
                check_download('install.html', ''.join(parts).replace(part, f'<script>{part}</script>'), plan)
        check_download('install.html', '', plan | {'released': False})

    def test_nothing_offered_before_the_release(self):
        plan = {'released': False, 'systems': ['windows'], 'installer': 'https://example.org/setup.exe',
                'powershell': 'irm https://example.org/i.ps1 | iex', 'shell': 'curl https://example.org/i.sh | sh'}
        both = '<a href="https://example.org/setup.exe">x</a><code>irm https://example.org/i.ps1 | iex</code>'
        check_release('index.html', '<p>Coming soon</p>', plan)
        for early in (both, '<code>curl https://example.org/i.sh | sh</code>'):
            with self.assertRaisesRegex(ValueError, 'before the release'):
                check_release('install.html', early, plan)
        plan['released'] = True
        command = '<code>irm https://example.org/i.ps1 | iex</code>'
        for page in ('index.html', 'install.html'):
            check_release(page, both, plan)
            for one in (command, '<a href="https://example.org/setup.exe">x</a>'):   # the .exe alone isn't enough for most people
                with self.assertRaisesRegex(ValueError, 'offers'):
                    check_release(page, one, plan)
        check_release('guide.html', '<p>Steps</p>', plan)
        with self.assertRaisesRegex(ValueError, 'after the release'):
            check_release('guide.html', '<p>It’s currently in testing.</p>', plan)
        with self.assertRaisesRegex(ValueError, 'offers'):
            check_release('install.html', '<p>Steps</p>', plan)
        for wrong in ('<p>Coming soon</p>', both + plan['shell']):
            with self.assertRaisesRegex(ValueError, 'offers'):
                check_release('index.html', wrong, plan)
        plan['systems'].append('linux')
        check_release('index.html', both + plan['shell'], plan)

    def test_no_steps_for_a_system_that_is_not_out(self):
        plan = {'released': True, 'systems': ['windows']}
        both = ['<h3>Shell install</h3><code>--repair</code>', '<code>install.sh</code>', 'curl https://example.org/install.sh | sh']
        only = {'mac': ['<input id="mac-primary">', '<h2>Install on macOS</h2>', '<h3>Uninstall on macOS</h3>',
                        '<code>CinderInstaller.dmg</code>', '<strong>Open Cinder when Discord opens</strong>'],
                'linux': ['<input id="linux-other">', '<h2>Install on Linux</h2>', '<code>cinder --uninstall</code>',
                          '<code>uname -m</code>', '<code>cinder-setup_&lt;version&gt;_all.deb</code>']}
        for page in ('install.html', 'guide.html', 'index.html', 'security.html'):
            for text in both + only['mac'] + only['linux']:
                with self.assertRaisesRegex(ValueError, 'not out', msg=text):
                    check_systems(page, text, plan)
            check_systems(page, '<h3>Cinder for <!-- -->Linux</h3><p>Coming after Windows</p><code>-Uninstall</code>', plan)
        check_systems('dev-platforms.html', ''.join(both), plan)   # building it from source
        for system in only:
            plan['systems'] = ['windows', system]
            check_systems('install.html', ''.join(both + only[system]), plan)
            other = only['linux' if system == 'mac' else 'mac'][0]
            with self.assertRaisesRegex(ValueError, 'not out'):
                check_systems('install.html', other, plan)

    def test_the_linux_steps_fit_the_installer(self):
        # Everything the page tells people to paste has to be in install.sh or in the `cinder` command it installs.
        page = (build.HERE / 'app/install/page.tsx').read_text(encoding='utf-8')
        script = (build.REPO / 'install/install.sh').read_text(encoding='utf-8')
        cinder = (build.REPO / 'patcher/linux.py').read_text(encoding='utf-8')
        release = json.loads((build.HERE / 'components/release.json').read_text(encoding='utf-8'))

        options = {name: [] for name in re.findall(r'^ {9}(--[\w-]+)(?: \| -\w)?\) \w', script, re.M)}
        for name, values in re.findall(r"^ {3}case \$(\w+) in '' \| ([\w |]+)\) ;;", script, re.M):
            options['--' + name] = values.split(' | ')
        commands = {name: re.findall(r'"(\w+)"', values) for name, values in
                    re.findall(r'add_argument\("(--[\w-]+)"(?:, choices=\(([^)]*)\))?', cinder)}
        for listed in re.findall(r'^ +for option in \(("--[^)]*)\):', cinder, re.M):   # (added in a loop)
            commands.update((name, []) for name in re.findall(r'"(--[\w-]+)"', listed))
        for listed in re.findall(r'^ {3}(--[\w-]+(?: \| --[\w-]+)*)\)', cinder, re.M):   # (the start script handles these)
            commands.update((name, []) for name in listed.split(' | ') if name not in commands)
        ours = r"cinder \+ ' (--[\w-]+)(?: ([\w-]+))?'"
        others = r'(?<![\w-])(--[\w-]+)(?: ([\w~/]+))?'
        rest = re.sub(ours, '', page).replace('ldd --version', '')
        for known, used in (commands, re.findall(ours, page)), (options, re.findall(others, rest)):
            self.assertGreater(len(used), 5)
            for name, value in used:
                self.assertIn(name, known)
                if known[name]:
                    self.assertIn(value, known[name], name)

        for question in ('Install Cinder?', 'Show privacy notes?'):
            self.assertIn(f'<strong>{question}</strong>', page)
            self.assertIn(f'"{question}"', script)
        self.assertIn(re.findall(r'^PHOENIX_GLIBC=(.+)$', script, re.M)[0] + ' or higher', page)
        self.assertTrue(release['shell'].startswith('curl -fsSL '))   # the page makes the command for wget from it
        address = re.findall(r'^CINDER_DEFAULT_BASE=(.+)$', script, re.M)[0]
        self.assertEqual(release['shell'], f'curl -fsSL {address}/install.sh | sh')
        self.assertIn(f"'{address}/' + deb", page)

    def test_places_for_nginx(self):
        def place(name, query=''):
            return (f'<!--# block name="{name}" -->x<!--# endblock -->'
                    f'<!--# include virtual="/page/{name}{query}" stub="{name}" -->')
        both = place('settings') + place('announcement')
        pin = place('pin', '?release=1.0.0')
        check_places('index.html', both + '<p>' + pin)
        plans = place('planned', '?release=1.0.0')
        check_places('changelog.html', both + plans)
        check_places('install.html', both)
        check_places('admin.html', '<!-- a comment -->')
        check_places('index.txt', '')
        for page, text in (('index.html', both), ('changelog.html', both), ('index.html', both + plans), ('index.html', both + pin + pin), ('install.html', ''),
                           ('install.html', both + '<!--# echo var="uri" -->'), ('admin.html', both), ('index.txt', pin),
                           ('install.html', both.replace('/page/settings', '/api/admin')),
                           ('index.html', both + pin.replace('1.0.0', '$arg_x'))):
            with self.assertRaisesRegex(ValueError, 'places', msg=text):
                check_places(page, text)

    def test_docs_belong_to_developers(self):
        def html(current='', menu='', more='', footer='<a href="/docs">Docs</a>'):
            return f'<nav><a href="/developers"{current}>Developers</a>{menu}</nav>{more}<footer>{footer}</footer>'
        here, entry = ' aria-current="true"', '<a href="/docs">Open</a>'
        for page in ('docs.html', 'docs-files.html', 'dev-events.html', 'learn.html'):
            check_menu(page, html(here))
            with self.assertRaisesRegex(ValueError, 'not marked'):
                check_menu(page, html())
        check_menu('index.html', html())
        check_menu('developers.html', html(here, more=entry))
        for page, text, message in [('index.html', html(here), 'is marked'), ('index.html', html(menu=entry), 'no entry'),
                                    ('index.html', html(footer=''), 'no link'), ('developers.html', html(here), 'no link')]:
            with self.assertRaisesRegex(ValueError, message):
                check_menu(page, text)

    def test_links_of_the_plugin_reference(self):
        blob = 'https://github.com/cindermod/cinder/blob/main/'
        for link in (blob + 'docs/install.md', blob + 'docs/writing-plugins.md#api', 'https://github.com/cindermod/cinder/issues'):
            self.assertTrue(is_docs_link(link), link)
        for link in (blob + 'docs/no-such-file.md', blob + '../x', blob + '/etc/hosts', 'https://example.org/', 'http://github.com/cindermod/cinder/issues'):
            self.assertFalse(is_docs_link(link), link)

    def test_page_not_found_works_at_any_depth(self):
        links = ''.join(f'<a href="{link}">x</a>' for link in ('/', '/install', '/library', '/docs', DISCORD))
        good = ('<head><meta name="referrer" content="no-referrer"><link rel="stylesheet" href="/_next/a.css"></head>'
                f'<body><a href="#content">x</a><main id="content"><img src="/static/404.svg" alt="404">{links}</main></body>')
        check_not_found(good)
        for old, new in [('"/static/404.svg"', '"static/404.svg"'), ('"/_next/a.css"', '"./_next/a.css"'), ('"/docs"', '"docs"'),
                         ('src="/static/404.svg"', 'src="/a.svg" srcset="/a.svg 1x, b.svg 2x"'), ('"/install"', '"//install"'),
                         ('alt="404"', 'alt="404" style="background:url(a.svg)"')]:
            with self.subTest(new=new), self.assertRaisesRegex(ValueError, 'absolute path'):
                check_not_found(good.replace(old, new))
        for old, new, message in [('href="/library"', 'href="/"', 'no link to /library'), ('no-referrer', 'origin', 'where the visitor was'),
                                  ('<body>', '<body><form action="/search"></form>', 'a form'),
                                  ('<main id="content">', f'{links}<main id="content"></main>', 'no link to /, /install')]:
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                check_not_found(good.replace(old, new))

    def test_unfinished_parts_are_counted(self):
        page = PreviewCheck()
        page.feed('<p data-placeholder="">Later</p><p>Now</p>')
        self.assertEqual(page.placeholders, 1)

    def test_author_ids(self):
        # Saved settings refer to these. Another rule would drop every hidden or renamed author.
        self.assertEqual(build.author_id('Alice'), '3bc51062973c')
        self.assertNotEqual(build.author_id('Alice'), build.author_id('alice'))

    def test_exported_author_names(self):
        names = {'Alice', 'Aria'}
        check_names('library.html', '<nav aria-label="Primary">Malice</nav>', names)
        for leak in ('<a>Alice</a>', '{"name":"Alice"}', r'\"Alice\"', '<span>Alice</span>', '<p>By Alice, Bob</p>'):
            with self.assertRaisesRegex(ValueError, 'author name'):
                check_names('library.html', leak, names)
        for leak in ('<dd>Alice’s work</dd>', "<p>Thanks to Alice's plugin</p>", '<p>Alice&#x27;s</p>', '{"a":"Alice’s work"}'):
            with self.assertRaisesRegex(ValueError, 'author name'):
                check_names('builds.html', leak, names)
        with self.assertRaisesRegex(ValueError, 'author name'):
            check_names('project.html', '<p>Based on work by <b>x</b> and Alice.</p>', names)
        check_names('project.html', '<p aria-label="x">Malice’s</p><script>Alice.x()</script>', names)

    def test_author_discord_ids(self):
        # Optional in a plugin, in each form the runtime reads. The names go on, the ids don't.
        forms = {
            'one': '{ name: "Alice", id: 100000000000000001n }', 'two': '{ name: "Bob", id: "100000000000000002" }',
            'three': '{ name: "Carol" }', 'four': 'Devs.Dave, {\n        name: "Eve",\n        id: 100000000000000005n,\n    },',
        }
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / 'plugins'
            for name, authors in forms.items():
                (source / name).mkdir(parents=True)
                (source / name / 'index.ts').write_text(f'export default definePlugin({{\n    authors: [{authors}],\n}});\n')
            constants = Path(tmp) / 'js/@utils/constants.js'
            constants.parent.mkdir(parents=True)
            constants.write_text('const known = {\n    Dave: { name: "Dave", id: 100000000000000004n },\n};\n')
            with mock.patch.object(build, 'SOURCE', source), mock.patch.object(build, 'in_release', return_value=None), \
                    mock.patch.object(build, 'plugin_key', lambda folder: folder.name):
                authors, credited = build.plugin_authors([(name, '', {}) for name in forms])
                ids = build.discord_ids()
        self.assertEqual(set(authors.values()), {'Alice', 'Bob', 'Carol', 'Dave', 'Eve'})
        self.assertEqual(ids, {f'10000000000000000{n}' for n in (1, 2, 4, 5)})
        check_ids('authors.json', json.dumps([authors, credited]), ids)
        for leak in ('"100000000000000001"', '<a href="https://discord.com/users/100000000000000002">Bob</a>', r'\"id\":100000000000000004'):
            with self.assertRaisesRegex(ValueError, 'Discord id'):
                check_ids('library.html', leak, ids)
        check_ids('library.html', '1100000000000000001 or 10000000000000001', ids)

    def test_real_data_has_no_discord_ids(self):
        ids = build.discord_ids()
        self.assertTrue(ids)
        plugins = build.catalog()
        check_ids('plugins.json', json.dumps([plugins, build.plugin_authors(plugins), build.team()]), ids)

    def test_public_ratings(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            (out / 'static').mkdir()
            coverage.export_ratings(out)
            ratings = json.loads((out / 'static/compat.json').read_text())
            self.assertEqual(set(ratings), set(coverage.PORTS))
            for versions in ratings.values():
                self.assertTrue(set(versions.values()) <= {'ok', 'partial'})

    def test_plugins_that_always_run(self):
        # The home page, the plugin list and the privacy page name these three.
        self.assertEqual(build.always_on(), {'settings', 'updater', 'notrack'})

    def test_plugin_catalog(self):
        plugins = build.catalog()
        self.assertGreaterEqual(len(plugins), 100)
        self.assertEqual(len(plugins), len(set(name for name, *_ in plugins)))
        authors, credited = build.plugin_authors(plugins)
        self.assertIn('Zerebos', authors.values())
        self.assertEqual(set(credited), {name for name, *_ in plugins})
        self.assertTrue(all(credited.values()))
        self.assertEqual({i for ids in credited.values() for i in ids}, set(authors))
        self.assertIn('mailto:contact@inimi.dev', build.team())

    def test_updater_page_in_catalog(self):
        def updater():
            return next(row for row in build.catalog() if row[0] == 'Updater')

        _, mark, note = next(row for row in build.table('Updates and versions') if row[0] == 'Updater page')
        windows, mac, _ = build.ratings(mark, note)
        linux = build.linux_plugins()['updater'] or windows
        self.assertEqual(updater()[2], (windows, mac, linux))

        table = build.table

        def changed(title):
            if title == 'Updates and versions':
                return [['Updater page', '✅', 'Available.']]
            return table(title)

        with mock.patch.object(build, 'table', side_effect=changed):
            self.assertEqual(updater()[2], ('Ported', 'Unconfirmed', build.linux_plugins()['updater'] or 'Ported'))
        with mock.patch.object(build, 'PROGRESS', build.PROGRESS.replace('| Updater page |', '| Other page |')):
            with self.assertRaisesRegex(ValueError, 'Updater page'):
                updater()

    def test_linux_ratings(self):
        # Every plugin is in one of the lists. One that lacks nothing on Linux is rated as on Windows.
        states = {name: rating for name, _, rating in build.catalog()}
        listed = build.linux_plugins()
        self.assertLessEqual({name.lower() for name in states}, set(listed))
        for name, (windows, _, linux) in states.items():
            self.assertEqual(linux, listed[name.lower()] or windows, name)
        self.assertGreater(len({linux for _, _, linux in states.values()}), 2)

    def test_unfamiliar_linux_lists(self):
        good = ('# Plugins on Linux\n\n**3** have all they need, **1** work in part, **2** can\'t do anything yet.\n\n'
                '## Can\'t do anything yet\n\n| Plugin | What is missing |\n|---|---|\n| PinDMs | A \\| B |\n| oneko | C |\n\n'
                '## Work in part\n\n| Plugin | What is missing |\n|---|---|\n| SilentTyping | Slash commands |\n\n'
                '## Have all they need\n\nClearURLs, iLoveSpam, Translate.\n')
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(build, 'LINUX', Path(tmp) / 'linux-plugins.md'):
            def read(text):
                build.LINUX.write_text(text, encoding='utf-8')
                return build.linux_plugins()
            self.assertEqual(read(good), {'pindms': 'Unavailable', 'oneko': 'Unavailable', 'silenttyping': 'Partial',
                                          'clearurls': None, 'ilovespam': None, 'translate': None})
            self.assertEqual(read(good + '\n## For developers\n\nThis page is written by `node a.mjs`.\n'), read(good))
            for old, new, message in [
                    ('## Work in part', '## Partly', 'Partly'),                      # a list with another name
                    ('**1** work in part', '1 work in part', 'count above says nothing'),
                    ('**3** have', '**4** have', 'reads 3 .* says 4'),
                    ('| oneko | C |', '- oneko: C', 'reads 1 .* says 2'),              # another table
                    ('Translate.', 'and others like them.', 'Have all they need'),
                    ('ClearURLs', 'PinDMs', 'PinDMs is there twice'),
                    ('Translate.\n', 'Translate.\n\n## Tried by nobody\n\nWave.\n', 'Tried by nobody')]:   # a new list
                self.assertIn(old, good)
                with self.assertRaisesRegex(ValueError, message):
                    read(good.replace(old, new))
            # A plugin that isn't listed gets no rating made up for it, and the build says so.
            read(good)
            with mock.patch.object(build, 'in_release', return_value={'pinDms', 'silentTyping', 'clearUrls', 'messageLogger'}), \
                    mock.patch('builtins.print') as said:
                linux = {name: rating[2] for name, _, rating in build.catalog()}
            self.assertEqual(linux['MessageLogger'], 'Unconfirmed')
            self.assertEqual(linux['SilentTyping'], 'Partial')
            self.assertIn('MessageLogger is not in', str(said.call_args_list))

    def test_plugin_notes(self):
        plugins = build.catalog()
        notes = build.plugin_notes(plugins)
        self.assertEqual(set(notes), {name for name, *_ in plugins})
        self.assertIn('Google', ' '.join(notes['Translate']['privacy']))
        texts = [text for said in notes.values() for texts in said.values() for text in texts]
        self.assertGreater(len(texts), 30)
        for text in texts:
            self.assertRegex(text, r'^.{9,139}\.$')
            self.assertNotRegex(text, r'\d{15}')   # no Discord ids
        # Nothing but the texts leaves the source.
        self.assertTrue(all(set(said) == {'privacy', 'security'} for said in notes.values()))

    def test_unfamiliar_notes(self):
        good = 'definePlugin({\n    privacy: [\n        { text: "Sends it.", contacts: ["a.example"] },\n    ],\n    security: [],\n});\n'
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(build, 'SOURCE', Path(tmp)), \
                mock.patch.object(build, 'in_release', return_value=None):
            (Path(tmp) / 'one').mkdir()
            file = Path(tmp) / 'one' / 'index.ts'
            file.write_text(good, encoding='utf-8')
            records = [('One', '', ())]
            self.assertEqual(build.plugin_notes(records), {'One': {'privacy': ['Sends it.'], 'security': []}})
            for old, new in (('"Sends it."', '`Sends it.`'), ('{ text', '...more, { text'), ('    security: [],\n', '')):
                file.write_text(good.replace(old, new), encoding='utf-8')
                with self.assertRaisesRegex(ValueError, 'notes of One'):
                    build.plugin_notes(records)

    def test_only_released_plugins(self):
        # Without a tag this code is what comes out next. A plugin that came after the release is not in the list.
        self.assertIsNone(build.in_release({'released': False, 'version': '1.0.0'}))
        with mock.patch('builtins.print'):
            self.assertIsNone(build.in_release({'released': True, 'version': '0.0.0-none'}))
        with mock.patch.object(build, 'in_release', return_value={'messageLogger', 'secretRingTone'}):
            plugins = build.catalog()
            self.assertEqual([name for name, *_ in plugins], ['MessageLogger', 'SecretRingToneEnabler'])
            self.assertEqual(set(build.plugin_authors(plugins)[1]), {'MessageLogger', 'SecretRingToneEnabler'})

    def test_missing_plugins(self):
        missing = build.missing()
        self.assertGreater(len(missing), 5)
        self.assertFalse({name for name, _ in missing} & {name for name, *_ in build.catalog()})
        self.assertTrue(all(re.fullmatch(r'\w+', name) and text.endswith('.') for name, text in missing), missing)

    def test_plugin_name_differs_from_folder(self):
        # secretRingTone ships under its longer display name in the progress table.
        plugins = build.catalog()
        names = [name for name, *_ in plugins]
        self.assertEqual(names.count('SecretRingToneEnabler'), 1)
        self.assertNotIn('secretRingTone', names)
        self.assertIn('SecretRingToneEnabler', build.plugin_authors(plugins)[1])

    def test_guide_examples(self):
        # Listings must show exactly what check_examples.py compiles, even after highlighting.
        examples = build.HERE / 'examples'
        remaining = {f.relative_to(examples).as_posix() for f in examples.rglob('*') if f.is_file()}
        for key in handbook.LESSONS:
            with self.subTest(key=key):
                page = handbook.chapter(key)
                self.assertNotIn('@@file:', page)
                listings = re.findall(r'<figcaption>(.*?)</figcaption><pre><code>(.*?)</code>', page, re.S)
                for caption, code in listings:
                    name = caption.removeprefix('runtime/')
                    self.assertIn(name, remaining)
                    remaining.remove(name)
                    plain = unescape(re.sub(r'<[^>]+>', '', code))
                    self.assertEqual(plain, (examples / name).read_text(encoding='utf-8').strip())
        self.assertFalse(remaining, f'Examples missing from the guide: {remaining}')

    def test_for_agents(self):
        with tempfile.TemporaryDirectory() as folder:
            build.for_agents(Path(folder))
            guide = (Path(folder) / 'agents.txt').read_text(encoding='utf-8')
            index = (Path(folder) / 'llms.txt').read_text(encoding='utf-8')
            self.assertTrue(all(publish.allowed(p.name) for p in Path(folder).iterdir()))
        # Every link works away from the repository, and the index names each document once.
        self.assertFalse(re.findall(r'\]\((?!https://)', guide + index))
        index, listed = index.split('\n## Documentation\n')
        self.assertIn(build.RAW + 'website/examples/plugins/wave/index.ts', index)
        for file in re.findall(re.escape(build.RAW) + r'([^)#]+)', index):
            self.assertTrue((build.REPO / file).is_file(), file)
        links = re.findall(r'\((https://raw[^)]+)\)', listed)
        self.assertIn(build.RAW + 'docs/writing-plugins.md', links)
        self.assertEqual(len(links), len(set(links)))
        self.assertIn('## Out of scope', guide)
        # It is for people outside the team: nothing in it about signing, publishing or merging, and no way to that page.
        pages = [(build.REPO / 'docs' / name).read_text(encoding='utf-8') for name in ('patch-maps.md', 'install.md')]
        self.assertNotIn('maintaining.md', ''.join([guide, index, *pages]))
        self.assertFalse(re.findall(r'(?i)\b(?:sign(?:s|ed|ing)?|publish\w*|merg(?:e[sd]?|ing)|private key|upload\w*)\b', guide))
