import { Component, type ReactNode } from 'react';
import { FilledButton, WordAction } from './Button';
import { MessageLine } from './MessageLine';

export interface PageGuardProps {
  /** The page's address: going to another page clears the message. */
  page?: string;
  /** A second sentence, for example in Hindi on pages for patients. */
  more?: ReactNode;
  /** Optional handler to open a problem report dialog without leaking error message/PII. */
  onReport?: (info: { page?: string; errorName?: string }) => void;
  children: ReactNode;
}

/**
 * Keeps a fault in one page from emptying the whole screen: what is around it, such as the menu,
 * stays. Loading again also fetches the newest version of the app, the usual cure when a page and
 * the server were updated at different moments.
 */
export class PageGuard extends Component<
  PageGuardProps,
  { failed: boolean; errorName: string | undefined }
> {
  override state: { failed: boolean; errorName: string | undefined } = {
    failed: false,
    errorName: undefined,
  };

  static getDerivedStateFromError(error: unknown) {
    const errorName =
      error instanceof Error && error.name ? error.name.slice(0, 80) : 'RenderError';
    return { failed: true, errorName };
  }

  override componentDidUpdate(before: PageGuardProps) {
    if (this.state.failed && before.page !== this.props.page) {
      this.setState({ failed: false, errorName: undefined });
    }
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="flex min-w-0 flex-1 flex-col items-start gap-3 p-5 font-soma text-soma-md text-soma-ink">
        <MessageLine tone="danger" lead="This page could not be shown.">
          Load it again. If it happens again, tell your clinic or Soma.
        </MessageLine>
        {this.props.more}
        <div className="flex flex-wrap items-center gap-4">
          <FilledButton onClick={() => window.location.reload()}>Load again</FilledButton>
          {this.props.onReport && (
            <WordAction
              onClick={() =>
                this.props.onReport?.({
                  ...(this.props.page ? { page: this.props.page } : {}),
                  ...(this.state.errorName ? { errorName: this.state.errorName } : {}),
                })
              }
            >
              Report this problem
            </WordAction>
          )}
        </div>
      </main>
    );
  }
}
