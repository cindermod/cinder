import { SiteText } from '../../components/Site';
import content from '../../generated/content.json';
import Wave from '../../components/Wave';
import { pageMetadata } from '../../components/metadata';
export const metadata = pageMetadata('/developers');

export default function Developers() {
  return (
    <>
      <article className="rail inner story developers">
        <h1>
          <SiteText field="">Developer guide</SiteText>
        </h1>
        <p className="lead">
          Build a Discord Phoenix plugin with TypeScript, add a native helper when you need one, and test
          both without opening Discord.
        </p>
        <div className="course-start">
          <a href="/dev-first-plugin">Build your first plugin →</a>
          <a href="#chapters">Browse chapters</a>
        </div>
        <section id="chapters">
          <h2>Choose a chapter</h2>
          <ol className="chapters" dangerouslySetInnerHTML={{ __html: content.chapters }} />
        </section>
        <section id="demo">
          <h2>Try Wave in your browser</h2>
          <p>
            One rule inspired by <a href="/library#TextReplace">TextReplace</a> turns <code>o/</code>{' '}
            into a greeting. Edit either field to preview the result. Nothing gets sent to Discord.
          </p>
          <Wave />
          <a className="textlink" href="/dev-first-plugin">
            Follow the Wave tutorial →
          </a>
        </section>

        <section>
          <h2>One plugin, two clients</h2>
          <p>
            Both versions use <code>definePluginSettings</code> to save the replacement. When you send a
            message, <code>onBeforeMessageSend</code> reads that setting and changes the text. For this
            example, only the file path changes.
          </p>
          <div className="editors">
            <div>
              <h3>Cinder</h3>
              <code>runtime/plugins/wave/index.ts</code>
              <pre tabIndex={0} aria-label="Cinder plugin source">
                <code dangerouslySetInnerHTML={{ __html: content.wave }} />
              </pre>
            </div>
            <div>
              <h3>Vencord</h3>
              <code>src/plugins/wave/index.ts</code>
              <pre tabIndex={0} aria-label="Vencord plugin source">
                <code dangerouslySetInnerHTML={{ __html: content.wave }} />
              </pre>
            </div>
          </div>
          <p>
            Replace the sample author with your own details. The{' '}
            <a href="https://github.com/cindermod/cinder/blob/main/runtime/plugins/textReplace/index.tsx">
              full TextReplace plugin
            </a>{' '}
            handles lists of rules and regular expressions too.
          </p>
        </section>
        <section>
          <h2>Source and reference</h2>
          <p>These guides are in the Cinder repository.</p>
          <div className="dev-links">
            <a href="https://github.com/cindermod/cinder/blob/main/docs/writing-plugins.md">
              Plugin API and tests
            </a>
            <a href="https://github.com/cindermod/cinder/blob/main/docs/building.md">Build guide</a>
            <a href="https://github.com/cindermod/cinder/blob/main/docs/themes.md">Themes</a>
            <a href="https://github.com/cindermod/cinder/blob/main/CONTRIBUTING.md">Contributing</a>
            <a href="https://github.com/cindermod/cinder/blob/main/AGENTS.md">For AI agents</a>
          </div>
        </section>
      </article>
    </>
  );
}
