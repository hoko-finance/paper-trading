import type { EditionServiceLinks } from '@/edition-types';
import type { MessageKey } from '@/i18n';

export interface StatusBarLink {
  key: 'status' | 'terms' | 'privacy' | 'disclaimer' | 'contact';
  label: MessageKey;
  href: string;
  external: boolean;
}

export function statusBarLinks(
  service: EditionServiceLinks | null,
  legal: { terms: string; privacy: string; disclaimer: string },
): StatusBarLink[] {
  return [
    ...(service
      ? [
          {
            key: 'status' as const,
            label: 'shell-service-status' as const,
            href: service.statusPage,
            external: true,
          },
        ]
      : []),
    {
      key: 'terms',
      label: 'shell-terms',
      href: legal.terms,
      external: true,
    },
    {
      key: 'privacy',
      label: 'shell-privacy',
      href: legal.privacy,
      external: true,
    },
    {
      key: 'disclaimer',
      label: 'shell-risk-disclosure',
      href: legal.disclaimer,
      external: true,
    },
    ...(service
      ? [
          {
            key: 'contact' as const,
            label: 'shell-contact-us' as const,
            href: `mailto:${service.supportEmail}`,
            external: false,
          },
        ]
      : []),
  ];
}
