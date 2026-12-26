import Moved from '../../components/Moved';
import { hiddenMetadata } from '../../components/metadata';
export const metadata = hiddenMetadata('This page has moved · Cinder');

// The guide is part of the install page now. Cinder 1.0.0 still opens this address after its first start.
export default function Guide() {
  return (
    <section className="rail inner">
      <Moved to="/install#after" />
      <h1>This page has moved</h1>
      <p className="lead">The guide is now on the install page.</p>
      <a href="/install#after">What to do after installing</a>
    </section>
  );
}
