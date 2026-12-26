import { SiteText } from '../../components/Site';
import Enhancements from '../../components/Enhancements';
import AuthorList from '../../components/AuthorList';
import SourceCredit from '../../components/SourceCredit';
import links from '../../components/links.json';
import content from '../../generated/content.json';
import plugins from '../../generated/plugins.json';

import { pageMetadata } from '../../components/metadata';
export const metadata = pageMetadata('/project');

function authorsOf(plugin: string) {
  const entry = plugins.find(([name]) => name === plugin);
  if (!entry) throw new Error('No plugin called ' + plugin);
  return { plugin, ids: entry[3] };
}

export default function About() {
  return (
    <>
      <Enhancements />
      <article className="inner rail story">
        <h1>
          <SiteText field="">About Cinder</SiteText>
        </h1>
        <p className="lead">
          Discord rebuilt its desktop client in Rust. Cinder gives familiar Vencord plugins a way to work
          inside that new app, Discord Phoenix.
        </p>
        <section id="team">
          <h2>Meet the team</h2>
          <ul className="team" dangerouslySetInnerHTML={{ __html: content.team }} />
        </section>
        <section className="beginnings" id="beginnings">
          <div>
            <h2>From plugin to port</h2>
            <p>
              Take CharacterCounter. The idea is simple: it shows how much space is left as you type. In
              Phoenix, drawing the count means working with a native text box instead of a web page.
            </p>
            <p>
              Cinder lets plugin authors keep familiar JavaScript settings and logic while handling the
              native parts separately. That work has to hold up across Discord updates, operating systems
              and processors.
            </p>
            <a className="textlink" href="/#try">
              Try the counter example
            </a>{' '}
            <a className="textlink" href="/changelog">
              What’s new in each version
            </a>
          </div>
          <ol className="milestones" aria-label="Project milestones">
            {content.milestones.map(({ date, day, text }) => (
              <li key={date + text}>
                <time dateTime={date}>{day}</time>
                {text}
              </li>
            ))}
          </ol>
        </section>
        <section id="authors">
          <h2>Plugin authors</h2>
          <p>
            Thank you to the Vencord community and everyone whose work made the bundled plugins
            possible.
          </p>
          <AuthorList plugins={plugins.map(([name, , , authors]) => [name, authors])} />
        </section>
        <section id="foundations">
          <h2>Projects behind Cinder</h2>
          <dl className="dependencies">
            <div>
              <dt>Vencord</dt>
              <dd>
                Most of Cinder’s plugins started here. The ports carry over plugin definitions, settings,
                descriptions and original author credits.{' '}
                <a href="/vencord">How Cinder differs from Vencord</a>.
              </dd>
            </div>
            <div>
              <dt>Equicord</dt>
              <dd>
                Provided the versions of AlwaysExpandRoles, CharacterCounter, CopyUserMention and
                ReplyTimestamp used for the ports.
              </dd>
            </div>
            <div>
              <dt>BetterFormattingRedux</dt>
              <dd>
                <SourceCredit
                  {...authorsOf('BetterFormatting')}
                  work="work is the basis for BetterFormatting."
                  unnamed="The basis for BetterFormatting."
                />
              </dd>
            </div>
            <div>
              <dt>UpsideDownText</dt>
              <dd>
                <SourceCredit
                  {...authorsOf('UpsideDownText')}
                  work="Vencord plugin, adapted for Cinder."
                  unnamed="A Vencord plugin, adapted for Cinder."
                />
              </dd>
            </div>
            <div>
              <dt>DiscordPhoenixPatcher</dt>
              <dd>Showed how to patch Phoenix. The app-access patch follows its approach.</dd>
            </div>
            <div>
              <dt>@vencord/discord-types</dt>
              <dd>
                Provides shared definitions for channel types, message flags and other Discord values.
              </dd>
            </div>
            <div>
              <dt>MinHook</dt>
              <dd>Connects the Windows x64 runtime to native client functions.</dd>
            </div>
            <div>
              <dt>Sucrase</dt>
              <dd>
                <a href="https://github.com/alangpierce/sucrase">Sucrase</a> 3.35.1, MIT, translates the
                TypeScript of plugins you add yourself.
              </dd>
            </div>
            <div>
              <dt>QuickJS-ng</dt>
              <dd>Runs the JavaScript plugin code inside the desktop client.</dd>
            </div>
            <div>
              <dt>JSON for Modern C++</dt>
              <dd>Niels Lohmann’s library lets the native runtime read and write structured data.</dd>
            </div>
            <div>
              <dt>stb_image</dt>
              <dd>Decodes images for the runtime.</dd>
            </div>
            <div>
              <dt>libopus</dt>
              <dd>VoiceMessages ports the part of its decoder that reads how loud a recording is.</dd>
            </div>
            <div>
              <dt>CodeMirror</dt>
              <dd>The code editor on this website’s plugin course.</dd>
            </div>
            <div>
              <dt>Capstone</dt>
              <dd>Helps the Linux scanner interpret machine instructions in each Discord build.</dd>
            </div>
          </dl>
          <p>
            The <a href="/static/THIRD_PARTY_NOTICES.txt">full third-party notices</a> include the
            scanner’s Rust dependencies, LLVM, mimalloc and their licence terms.
          </p>
        </section>
        <section id="license">
          <h2>Licence and contact</h2>
          <p>
            Cinder is free software under the{' '}
            <a href="/static/LICENSE.txt">GNU General Public License, version 3 or later</a>. Individual
            dependencies retain their own licences.
          </p>
          <p>
            You can{' '}
            <a href="https://github.com/cindermod/cinder">browse the source</a> or{' '}
            <a href="https://github.com/cindermod/cinder/issues/new">report a non-security bug</a> on
            GitHub. For questions and ideas, <a href={links.discord}>join our Discord server</a> or email{' '}
            <a href="mailto:contact@inimi.dev">contact@inimi.dev</a>.
          </p>
          <p id="safety">
            Keep security issues private and out of the Discord server. <a href="/security#report">Contact the security team</a> to
            report a vulnerability.
          </p>
        </section>
      </article>
    </>
  );
}
