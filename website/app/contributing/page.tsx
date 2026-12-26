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
        Cinder gets better with help from the people who use it. You don’t need to know how to code.
      </p>
      <p className="thanks">Thank you for every bit of help. It makes Cinder better for everyone.</p>

      <section id="ways">
        <h2>Ways to help</h2>
        <ol className="ways">
          <li>
            <h3>Use it and tell us what breaks</h3>
            <p>
              Tell us what happened, the steps to make it happen again, and which versions of Cinder and Discord you use.
              You’ll find Cinder’s version at the bottom of Discord’s settings. Please leave out private messages and other
              people’s names.
            </p>
            <p className="go">
              <a href={repo + '/issues/new/choose'}>Report a bug on GitHub</a>
              <a href={links.discord}>Tell us on Discord</a>
            </p>
          </li>
          <li>
            <h3>Share an idea</h3>
            <p>
              Is there a plugin you’d like to see, or something that could be easier? Post your idea, or give someone else’s
              a 👍.
            </p>
            <p className="go">
              <a href={repo + '/discussions/categories/ideas'}>Ideas on GitHub</a>
              <a href={links.discord}>Talk about it on Discord</a>
            </p>
          </li>
          <li className="wide">
            <h3>Help with plugins</h3>
            <p>
              We’re always porting Vencord plugins and making new ones. That takes time, and your help speeds it up.
            </p>
            <ul>
              <li>
                <b>Try one</b> and tell us what’s missing. The <a href="/library">plugin list</a> says how complete each
                one is.
              </li>
              <li>
                <b>Finish one</b> that only partly works. <a href={repo + '/blob/develop/PROGRESS.md'}>The progress
                table</a> shows what’s left to do.
              </li>
              <li>
                <b>Port one from Vencord.</b> <a href="/docs-vencord">The porting guide</a> shows you how. Keep the original
                authors, copyright notices and licence.
              </li>
              <li>
                <b>Make a new one.</b> If you’ve never written code before, <a href="/learn">our course</a> teaches you from scratch, right in your browser.
              </li>
              <li>
                <b>Make a theme.</b> Try out your colours in our <a href="/docs-themes">theme guide</a>. You don’t need to write code.
              </li>
            </ul>
            <p>
              Once your plugin works, open a pull request and we’ll review it with you. You can also show us a plugin that
              isn’t finished yet and get feedback.
            </p>
            <p className="go">
              <a href={repo + '/discussions/categories/show-and-tell'}>Show your plugin</a>
              <a href="/developers">Make a plugin or theme</a>
              <a href="/docs">Plugin reference</a>
            </p>
          </li>
          <li>
            <h3>Work on Cinder itself</h3>
            <p>
              You can help with code, tests, guides or clearer wording, and small changes count too. The contribution guide
              explains where to send a change and what to check first.
            </p>
            <p className="go">
              <a href={repo + '/blob/develop/CONTRIBUTING.md'}>Read the contribution guide</a>
            </p>
          </li>
          <li>
            <h3>Help with other systems</h3>
            <p>
              {release.released && `Cinder is out for ${outFor}. `}We’re working on Linux, Mac and Windows on ARM. If you have
              one of those, you can help by testing or writing code.
            </p>
            <p className="go">
              <a href={links.discord}>Ask on Discord what needs testing</a>
            </p>
          </li>
          <li className="wide">
            <h3>Spread the word</h3>
            <p>
              Do you know someone who misses their plugins in Discord’s new app? Show them Cinder, and let them know about the
              risks of client mods too.
            </p>
            <p className="go">
              <a href="/">Share our home page</a>
            </p>
          </li>
        </ol>
      </section>

      <section id="board">
        <h2>What we’re working on</h2>
        <p>
          We’re always working on new features. The <a href={repo + '/issues'}>open issues on GitHub</a> show what’s broken and what’s planned.
          The team also has a to-do board that shows what’s next and who is working on it.
          {board && ' '}
          {board && <a href={board}>Open the to-do board</a>}
        </p>
        <p>
          Pick an issue you’d like to work on. New features have the label “enhancement”. Before you start, comment on the
          issue or tell us on <a href={links.discord}>Discord</a>, so two people don’t work on the same thing.
        </p>
      </section>

      <section id="expect">
        <h2>What you can expect from us</h2>
        <ul className="expect">
          <li>
            <b>We look at everything you send.</b> We can’t accept every change, but we won’t ignore any.
          </li>
          <li>
            <b>You get credit for your work.</b> Cinder shows your name as the plugin’s author, if you want that.
          </li>
          <li>
            <b>You can use AI.</b> Make sure you understand what you send, and test it yourself. We also have{' '}
            <a href={repo + '/blob/develop/AGENTS.md'}>a guide for your AI</a>.
          </li>
        </ul>
        <p>
          Everyone who contributes needs to follow our <a href={repo + '/blob/develop/CODE_OF_CONDUCT.md'}>code of conduct</a>.
        </p>
        <p className="actions">
          <a className="primary" href={links.discord}>
            <DiscordIcon />
            Come say hi
          </a>
        </p>
      </section>
    </article>
  );
}
