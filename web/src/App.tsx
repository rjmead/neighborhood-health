import { HomePage } from './components/HomePage';
import { Link } from './components/Link';
import { SearchForm } from './components/SearchForm';
import { SnapshotPage } from './components/SnapshotPage';
import { matchRoute, usePath } from './router';

export function App() {
  const route = matchRoute(usePath());
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header">
        <div className="site-header__inner">
          <Link href="/" className="brand">
            Neighborhood Health Snapshot
          </Link>
          {route.name !== 'home' && <SearchForm key={route.name === 'zip' ? route.zip : 'x'} compact />}
        </div>
      </header>
      <main id="main" className="container">
        {route.name === 'home' && <HomePage />}
        {route.name === 'zip' && <SnapshotPage key={route.zip} zip={route.zip} />}
        {route.name === 'not_found' && (
          <div className="status-page status-page--left">
            <h1 id="page-title" tabIndex={-1}>
              Page not found
            </h1>
            <p>
              <Link href="/">Go to the ZIP search</Link>
            </p>
          </div>
        )}
      </main>
      <footer className="site-footer">
        <div className="container site-footer__inner">
          <span>Data: CDC PLACES, CMS NPI Registry, CDC NSSP, US Census. Not medical advice.</span>
          <a href="https://github.com/rjmead/neighborhood-health" target="_blank" rel="noopener noreferrer">
            Source on GitHub
          </a>
        </div>
      </footer>
    </>
  );
}
