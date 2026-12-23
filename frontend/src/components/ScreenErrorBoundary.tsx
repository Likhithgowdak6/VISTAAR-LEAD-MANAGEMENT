/**
 * Keeps one broken screen from taking the whole app with it.
 *
 * Without a boundary React unmounts everything when a screen throws, so the person is left with a
 * blank page and no navigation. Two things cause that in practice: an answer from the server in a
 * shape the screen did not expect, and a tab left open across a release, whose screens are files
 * that no longer exist. The second is not a fault to try again, so it offers a reload instead.
 */
import { Component, type ReactNode } from 'react';

import { Icon } from '../crm/ui/icons';
import { Button } from '../crm/ui/primitives';

/** What Chrome, Firefox and Safari say when a lazily loaded screen cannot be downloaded. */
const isMissingFile = (error: unknown) =>
  error instanceof Error && /dynamically imported module|importing a module script failed|unable to preload/i.test(error.message);

interface Props {
  children: ReactNode;
  /** The screen's name, as the person knows it. */
  title?: string;
}

class ScreenErrorBoundary extends Component<Props, { error: unknown }> {
  override state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? new Error('Unknown error') };
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    const missingFile = isMissingFile(error);
    return (
      <div className="crm flex h-full min-h-64 flex-1 flex-col items-center justify-center bg-canvas p-8 text-center">
        <div role="alert">
          <span className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-full bg-caution-soft text-caution">
            <Icon name={missingFile ? 'refresh' : 'alertCircle'} size={20} />
          </span>
          <p className="text-body font-semibold text-fg">
            {missingFile ? 'This page needs a refresh' : `${this.props.title ?? 'This page'} could not be shown`}
          </p>
          <p className="mx-auto mt-1 max-w-96 text-dense text-fg-muted">
            {missingFile
              ? 'The app was updated, or the connection dropped while this page was loading.'
              : 'Nothing you saved is lost. Try again, or open another section.'}
          </p>
        </div>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {missingFile ? null : <Button size="sm" variant="primary" onClick={() => this.setState({ error: null })}>Try again</Button>}
          <Button size="sm" variant={missingFile ? 'primary' : 'secondary'} onClick={() => window.location.reload()}>Reload the app</Button>
        </div>
      </div>
    );
  }
}

export default ScreenErrorBoundary;
