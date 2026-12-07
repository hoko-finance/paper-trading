import { Component, type ErrorInfo, type ReactNode } from 'react';
import { t } from '@/i18n';
import { isReloadingForStaleChunk } from '@/lib/preload-error-reload';
import { captureError } from '@/lib/telemetry';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    if (isReloadingForStaleChunk()) return;
    captureError(error, {
      source: 'react',
      component_stack: info.componentStack,
    });
    console.error('[react] render error:', error);
  }

  private readonly reload = (): void => {
    window.location.reload();
  };

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    if (isReloadingForStaleChunk()) return null;
    return (
      <div className='flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center'>
        <p className='font-medium text-base'>
          {t('shell-something-went-wrong-page')}
        </p>
        <p className='max-w-sm text-muted-foreground text-sm'>
          {t('shell-we-have-received-details-error-reloading')}
        </p>
        <button
          type='button'
          onClick={this.reload}
          className='rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground text-sm'
        >
          {t('shell-reload')}
        </button>
      </div>
    );
  }
}
