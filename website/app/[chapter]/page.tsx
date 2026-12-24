import { notFound } from 'next/navigation';
import chapters from '../../generated/chapters.json';
import Enhancements from '../../components/Enhancements';
import { pageMetadata } from '../../components/metadata';

type Props = { params: Promise<{ chapter: string }> };
export const dynamicParams = false;
export function generateStaticParams() {
  return Object.keys(chapters).map((chapter) => ({ chapter }));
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
  const { html } = await lesson(props);
  return (
    <>
      <Enhancements />
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </>
  );
}
