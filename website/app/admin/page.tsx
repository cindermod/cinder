import Editor from '../../components/Editor';
import plugins from '../../generated/plugins.json';
import changelog from '../../generated/changelog.json';
import { hiddenMetadata } from '../../components/metadata';
import './editor.css';
export const metadata = hiddenMetadata('Cinder administration');
export default function Admin() {
  return <Editor plugins={plugins.map(([name, , , authors]) => [String(name), authors])} planned={changelog.planned} />;
}
