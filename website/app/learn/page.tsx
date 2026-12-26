import Course from '../../components/Course';
import { pageMetadata } from '../../components/metadata';
export const metadata = pageMetadata('/learn');

export default function Learn() {
  return (
    <article className="rail inner">
      <Course />
    </article>
  );
}
