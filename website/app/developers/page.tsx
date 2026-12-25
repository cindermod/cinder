import { SiteText } from '../../components/Site';
import CourseStart from '../../components/CourseStart';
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
        Learn it step by step in your browser and try everything in a practice Discord. You don’t need to
        know how to program.
      </p>
      <CourseStart />
      <section id="chapters">
        <h2>Already know TypeScript?</h2>
        <p>
          These chapters are for people who have the source of Cinder on their computer. They go from a first
          plugin to C++ helpers and a pull request.
        </p>
        <ol className="chapters" dangerouslySetInnerHTML={{ __html: content.chapters }} />
      </section>
      <section id="demo">
        <h2>One plugin, two clients</h2>
        <p>
          Many Vencord plugins need few changes. In this example, only the file path differs.{' '}
          <a href="/dev-menus">More about ports</a>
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
      <section id="reference">
        <h2>Source and reference</h2>
        <p>
          The <a href="/docs">plugin reference</a> has every field, hook and import, with a search. The rest is in the
          Cinder repository.
        </p>
        <p>
          Your plugin works, or you’d like to help with something else? <a href="/contributing">All ways to help Cinder</a>
        </p>
        <div className="dev-links">
          <a href="https://github.com/cindermod/cinder/blob/main/docs/writing-plugins.md">
            The plugin guide in one file
          </a>
          <a href="https://github.com/cindermod/cinder/blob/main/docs/building.md">Build guide</a>
          <a href="https://github.com/cindermod/cinder/blob/main/docs/themes.md">Themes</a>
          <a href="https://github.com/cindermod/cinder/blob/main/CONTRIBUTING.md">Contributing</a>
          <a href="https://github.com/cindermod/cinder/blob/main/AGENTS.md">For AI agents</a>
        </div>
      </section>
    </article>
  );
}
