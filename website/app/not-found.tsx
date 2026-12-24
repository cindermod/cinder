import { hiddenMetadata } from '../components/metadata';
export const metadata = hiddenMetadata('Page not found · Cinder');

export default function NotFound() {
  return (
    <section className="rail inner">
      <h1>Page not found</h1>
      <p className="lead">There’s nothing at this address.</p>
      <a href="/">Go to the home page</a>
    </section>
  );
}
