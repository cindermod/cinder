import Course from '../../components/Course';

export const metadata = { title: 'Make your first plugin' };

export default function Learn() {
  return (
    <article className="rail inner">
      <Course />
    </article>
  );
}
