import { cn } from '@hoko/ui';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { isReloadingForStaleChunk } from '@/lib/preload-error-reload';
import { captureError } from '@/lib/telemetry';

export function EditorFallback({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex items-center justify-center rounded-md border border-input text-[11px] text-faint',
        className,
      )}
    >
      {children}
    </div>
  );
}

export class EditorBoundary extends Component<
  { children: ReactNode; failed: ReactNode; className?: string },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    if (isReloadingForStaleChunk()) return;
    captureError(error, {
      source: 'react',
      component_stack: info.componentStack,
    });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    if (isReloadingForStaleChunk()) return null;
    return (
      <div
        className={cn(
          'flex items-center justify-center rounded-md border border-destructive/50 px-4 text-center text-[11px] text-destructive',
          this.props.className,
        )}
      >
        {this.props.failed}
      </div>
    );
  }
}
