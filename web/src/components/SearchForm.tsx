import { useId, useState, type FormEvent } from 'react';
import { isValidZip } from '../format';
import { navigate } from '../router';

interface Props {
  initialZip?: string;
  /** Server-side validation message to show (e.g. after a 400). */
  serverError?: string | null;
  compact?: boolean;
}

export function SearchForm({ initialZip = '', serverError = null, compact = false }: Props) {
  const [zip, setZip] = useState(initialZip);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const shown = error ?? serverError;

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const z = zip.trim();
    if (!isValidZip(z)) {
      setError('Enter a 5-digit US ZIP code, e.g. 48104.');
      return;
    }
    setError(null);
    navigate(`/zip/${z}`);
  }

  return (
    <form className={compact ? 'search search--compact' : 'search'} onSubmit={onSubmit} noValidate role="search">
      <label htmlFor={`${id}-zip`} className={compact ? 'visually-hidden' : 'search__label'}>
        ZIP code
      </label>
      <div className="search__row">
        <input
          id={`${id}-zip`}
          name="zip"
          type="text"
          inputMode="numeric"
          autoComplete="postal-code"
          maxLength={10}
          placeholder="e.g. 48104"
          value={zip}
          onChange={(e) => {
            setZip(e.target.value);
            if (error) setError(null);
          }}
          aria-invalid={shown ? true : undefined}
          aria-describedby={shown ? `${id}-err` : undefined}
        />
        <button type="submit">{compact ? 'Look up' : 'Show snapshot'}</button>
      </div>
      {shown && (
        <p id={`${id}-err`} className="search__error" role="alert">
          {shown}
        </p>
      )}
    </form>
  );
}
