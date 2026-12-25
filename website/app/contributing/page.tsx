import { SiteText } from '../../components/Site';
import DiscordIcon from '../../components/DiscordIcon';
import links from '../../components/links.json';
import { outFor } from '../../components/systems';
import release from '../../components/release.json';
import { pageMetadata } from '../../components/metadata';
export const metadata = pageMetadata('/contributing');

const repo = 'https://github.com/cindermod/cinder';

// The address of the todo board belongs into components/links.json, as "board". While it is empty, the text about the
// board has no link and still makes sense.
const board: string = links.board;

export default function Contributing() {
  return (
    <article className="inner rail story contributing">
      <h1>
        <SiteText field="">Let’s grow Cinder together</SiteText>
      </h1>
      <p className="lead">
        Cinder is meant to grow with the people who use it. Everybody can help, also without programming.
      </p>
      <p className="thanks">Thank you, truly, for every bit of help: it makes Cinder better for everyone.</p>

      <section id="ways">
        <h2>Ways to help</h2>
        <ol className="ways">
          <li>
            <h3>Use it and tell us what breaks</h3>
            <p>
              Say what happened, how we can make it happen too, and your versions of Cinder and Discord. Cinder’s is at
              the bottom of Discord’s settings. Leave out private messages and other people’s names.
            </p>
            <p className="go">
              <a href={repo + '/issues/new/choose'}>Report a bug on GitHub</a>
              <a href={links.discord}>Tell us on Discord</a>
            </p>
          </li>
          <li>
            <h3>Share an idea</h3>
            <p>
              Is there a plugin you miss, or something that could be easier? Write it down, or give a 👍 to somebody
              else’s idea.
            </p>
            <p className="go">
              <a href={repo + '/discussions/categories/ideas'}>Ideas on GitHub</a>
              <a href={links.discord}>Talk about it on Discord</a>
            </p>
          </li>
          <li className="wide">
            <h3>Help with plugins</h3>
            <p>
              We’re always porting more plugins and making new ones. That takes time, and with your help we get there
              faster.
            </p>
            <ul>
              <li>
                <b>Try one</b> and tell us what’s missing. The <a href="/library">plugin list</a> says how complete each
                one is.
              </li>
              <li>
                <b>Finish one</b> that only works in part. <a href={repo + '/blob/develop/PROGRESS.md'}>The progress
                table</a> has a note about what’s left.
              </li>
              <li>
                <b>Port one from Vencord.</b> <a href="/docs-vencord">The guide for ports</a> shows how. Keep its
                authors, copyright lines and licence.
              </li>
              <li>
                <b>Make a new one.</b> Never programmed? <a href="/learn">The course</a> starts from zero, in your
                browser.
              </li>
            </ul>
            <p>
              It works? Open a pull request, and we look at it together. You can also show it to us first, unfinished
              ones too.
            </p>
            <p className="go">
              <a href={repo + '/discussions/categories/show-and-tell'}>Show your plugin</a>
              <a href="/developers">Guide for developers</a>
              <a href="/docs">Plugin reference</a>
            </p>
          </li>
          <li>
            <h3>Work on Cinder itself</h3>
            <p>
              Code, tests, guides, clearer texts: small changes count too. The contribution guide says where a change
              goes and what to check before you send it.
            </p>
            <p className="go">
              <a href={repo + '/blob/develop/CONTRIBUTING.md'}>Read the contribution guide</a>
            </p>
          </li>
          <li>
            <h3>Help with other systems</h3>
            <p>
              {release.released && `Cinder is out for ${outFor}. `}Linux, Mac and Windows on ARM are being worked on. If
              you have such a computer, you can help by testing or by writing code.
            </p>
            <p className="go">
              <a href={links.discord}>Ask on Discord what to try</a>
            </p>
          </li>
          <li className="wide">
            <h3>Tell others about it</h3>
            <p>
              Do you know somebody who misses their plugins in Discord’s new app? Show them Cinder, and tell them about
              the risk of client mods too.
            </p>
            <p className="go">
              <a href="/">The page to share</a>
            </p>
          </li>
        </ol>
      </section>

      <section id="board">
        <h2>What we’re working on</h2>
        <p>
          New features are always being developed. The <a href={repo + '/issues'}>open issues on GitHub</a> show what’s
          broken and what’s planned. The team also keeps a todo board for what’s next and who is working on what.
          {board && ' '}
          {board && <a href={board}>Open the todo board</a>}
        </p>
        <p>
          Pick something from the issues: the label “enhancement” marks new things to build. Write under the issue or
          tell us on <a href={links.discord}>Discord</a> before you start, so nobody does the same work twice.
        </p>
      </section>

      <section id="expect">
        <h2>What you can expect from us</h2>
        <ul className="expect">
          <li>
            <b>We look at everything you send.</b> Not every change can go in, but none is ignored.
          </li>
          <li>
            <b>Your plugin carries your name.</b> Cinder names the author of a plugin, if you like.
          </li>
          <li>
            <b>AI may help you.</b> You should understand what you send and have tested it yourself. There’s{' '}
            <a href={repo + '/blob/develop/AGENTS.md'}>a guide for your AI</a>, too.
          </li>
        </ul>
        <p>
          Everyone who takes part follows our <a href={repo + '/blob/develop/CODE_OF_CONDUCT.md'}>code of conduct</a>.
        </p>
        <p className="actions">
          <a className="primary" href={links.discord}>
            <DiscordIcon />
            Come and say hello
          </a>
        </p>
      </section>
    </article>
  );
}
