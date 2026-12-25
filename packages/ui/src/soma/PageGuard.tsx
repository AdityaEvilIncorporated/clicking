import { Component, type ReactNode } from 'react';
import { FilledButton } from './Button';
import { MessageLine } from './MessageLine';

export interface PageGuardProps {
  /** The page's address: going to another page clears the message. */
  page?: string;
  /** A second sentence, for example in Hindi on pages for patients. */
  more?: ReactNode;
  children: ReactNode;
}

/**
 * Keeps a fault in one page from emptying the whole screen: what is around it, such as the menu,
 * stays. Loading again also fetches the newest version of the app, the usual cure when a page and
 * the server were updated at different moments.
 */
export class PageGuard extends Component<PageGuardProps, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidUpdate(before: PageGuardProps) {
    if (this.state.failed && before.page !== this.props.page) this.setState({ failed: false });
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="flex min-w-0 flex-1 flex-col items-start gap-3 p-5 font-soma text-soma-md text-soma-ink">
        <MessageLine tone="danger" lead="This page could not be shown.">
          Load it again. If it happens again, tell your clinic or Soma.
        </MessageLine>
        {this.props.more}
        <FilledButton onClick={() => window.location.reload()}>Load again</FilledButton>
      </main>
    );
  }
}
