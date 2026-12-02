import { useEffect } from 'react';
import { Link } from './Link';
import { SearchForm } from './SearchForm';

export function HomePage() {
  useEffect(() => {
    document.title = 'Neighborhood Health Snapshot';
  }, []);
  return (
    <div className="home">
      <h1 id="page-title" tabIndex={-1}>
        A one-page health profile for any US ZIP code
      </h1>
      <p className="home__lede">
        Health measures compared with the state and the nation, registered healthcare providers, and this week's flu,
        COVID-19 and RSV activity. All from public CDC and CMS data.
      </p>
      <SearchForm />
      <p className="muted">
        Examples: <Link href="/zip/48104">48104</Link> (Ann Arbor, MI) · <Link href="/zip/10025">10025</Link> (New York,
        NY) · <Link href="/zip/59317">59317</Link> (Broadus, MT)
      </p>
      <ul className="home__points">
        <li>
          <strong>Health measures</strong>: 10 CDC PLACES estimates, such as diabetes and annual checkups.
        </li>
        <li>
          <strong>Access to care</strong>: providers registered in the NPI Registry with a practice address in the ZIP.
        </li>
        <li>
          <strong>Right now</strong>: CDC emergency department trends for flu, COVID-19 and RSV.
        </li>
      </ul>
      <p className="disclaimer">
        <strong>Not medical advice.</strong> These are area-level estimates, not information about any individual.
      </p>
    </div>
  );
}
