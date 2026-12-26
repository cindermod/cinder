import { SiteText } from '../../components/Site';
import CourseStart from '../../components/CourseStart';
import AiTools from '../../components/AiTools';
import { ShownPage } from '../../components/Hidden';
import content from '../../generated/content.json';
import { pageMetadata } from '../../components/metadata';
export const metadata = pageMetadata('/developers');

export default function Developers() {
  return (
    <article className="rail inner story developers">
      <h1>
        <SiteText field="">Make your own plugin</SiteText>
      </h1>
      <p className="lead">
        Learn it step by step in your browser and try everything in a practice Discord. You don’t need to know how to
        code.
      </p>
      <CourseStart />
      <ShownPage page="docs">
        <section id="reference">
          <h2>Plugin reference</h2>
          <p>Look up every field, event, menu and import that a plugin can use, with examples and a search.</p>
          <div className="course-start">
            <a href="/docs">Open the reference</a>
          </div>
        </section>
        <section id="themes">
          <h2>Make a theme</h2>
          <p>Give Discord your own colours. Start from an example, try it in the live preview and download your theme.</p>
          <div className="course-start">
            <a href="/docs-themes">Open the theme guide</a>
          </div>
        </section>
      </ShownPage>
      <section id="ai">
        <h2>Connect your AI to our docs</h2>
        <p>Our docs server lets your AI tool read everything on these pages. It’s read-only, and you don’t need to log
        in.</p>
        <AiTools />
        <p>
          If your AI can’t connect to a docs server, give it <a href="/llms.txt">llms.txt</a> (a list of our docs) or{' '}
          <a href="/llms-full.txt">all of the docs in one file</a>.{' '}
          <a href="https://github.com/cindermod/cinder/blob/main/docs/mcp.md">More about the docs server</a>
        </p>
      </section>
      <section id="chapters">
        <h2>Work with Cinder’s source</h2>
        <p>
          These chapters are for people who know TypeScript and have Cinder’s source on their computer. They take you
          from your first plugin to C++ helpers and a pull request.
        </p>
        <ol className="chapters" dangerouslySetInnerHTML={{ __html: content.chapters }} />
      </section>
      <section id="demo">
        <h2>One plugin, two clients</h2>
        <p>
          Many Vencord plugins need few changes. In this example, only the file path differs.{' '}
          <a href="/dev-menus">More about porting plugins</a>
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
      </section>
      <section id="source">
        <h2>More in the repository</h2>
        <p>
          These guides are in the same repository as the code. If your plugin is ready, or you’d like to help in another
          way, see Contributing.
        </p>
        <div className="dev-links">
          <a href="https://github.com/cindermod/cinder/blob/main/docs/writing-plugins.md">
            The plugin guide in one file
          </a>
          <a href="https://github.com/cindermod/cinder/blob/main/docs/building.md">Build guide</a>
          <a href="/contributing">Contributing</a>
          <a href="https://github.com/cindermod/cinder/blob/main/AGENTS.md">For AI agents</a>
        </div>
      </section>
    </article>
  );
}
