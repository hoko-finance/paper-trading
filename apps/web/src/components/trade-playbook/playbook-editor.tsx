import { cn } from '@hoko/ui';
import { lazy, Suspense } from 'react';
import { t } from '@/i18n';
import { EditorBoundary, EditorFallback } from '../rich-text/editor-loading';
import type { PlaybookEditorProps } from './types';

const loadEditor = () => import('./playbook-editor-impl');
const PlaybookEditorImpl = lazy(() =>
  loadEditor().then((m) => ({ default: m.PlaybookEditorImpl })),
);

export function preloadPlaybookEditor(): void {
  void loadEditor().catch(() => {});
}

export function PlaybookEditor(props: PlaybookEditorProps) {
  const box = cn('min-h-[10.6rem]', props.className);
  return (
    <EditorBoundary
      className={box}
      failed={t('trade-playbook-editor-load-failed')}
    >
      <Suspense
        fallback={
          <EditorFallback className={box}>
            {t('trade-playbook-loading-editor')}
          </EditorFallback>
        }
      >
        <PlaybookEditorImpl {...props} />
      </Suspense>
    </EditorBoundary>
  );
}
