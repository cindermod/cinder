import ThemeBuilderPlace from '../../components/ThemeBuilderPlace';
import { pageMetadata } from '../../components/metadata';
import '../../components/themeBuilder.css';
export const metadata = pageMetadata('/theme-builder');

export default function Page() {
  return (
    <div className="inner builder">
      <a className="textlink" href="/docs-themes">
        ← Make a theme
      </a>
      <h1>Theme builder</h1>
      <p className="lead">Choose a colour and see where it shows up. Then download your theme for Cinder.</p>
      <ThemeBuilderPlace />
    </div>
  );
}
