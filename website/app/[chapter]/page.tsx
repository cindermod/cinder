import { notFound } from 'next/navigation';
import chapters from '../../generated/chapters.json';
import Docs, { docsPages } from '../../components/Docs';
import Enhancements from '../../components/Enhancements';
import { pageMetadata } from '../../components/metadata';

type Props = { params: Promise<{ chapter: string }> };
export const dynamicParams = false;
export function generateStaticParams() {
  const docs = Object.keys(docsPages).filter(Boolean).map((page) => `docs-${page}`);
  return [...Object.keys(chapters), ...docs].map((chapter) => ({ chapter }));
}
async function lesson({ params }: Props) {
  const { chapter } = await params;
  if (!Object.hasOwn(chapters, chapter)) notFound();
  return chapters[chapter as keyof typeof chapters];
}
export async function generateMetadata(props: Props) {
  return pageMetadata(`/${(await props.params).chapter}`);
}
export default async function Chapter(props: Props) {
  const { chapter } = await props.params;
  if (chapter.startsWith('docs-')) return <Docs page={chapter.slice(5)} />;
  const { html } = await lesson(props);
  return (
    <>
      <Enhancements />
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </>
  );
}
