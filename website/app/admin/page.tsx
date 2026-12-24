import Editor from '../../components/Editor';
import plugins from '../../generated/plugins.json';
import './editor.css';
export const metadata = { title: 'Cinder administration', robots: { index: false, follow: false } };
export default function Admin() {
  return <Editor plugins={plugins.map(([name, , , authors]) => [String(name), authors])} />;
}
