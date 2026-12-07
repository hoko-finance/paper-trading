export type TelemetryService =
  | 'api'
  | 'engine'
  | 'jobs'
  | 'api-paper'
  | 'engine-paper';

export interface TelemetryConfig {
  projectToken: string;
  apiHost: string;
  environment: string;
  enabled: boolean;
}

let cached: TelemetryConfig | null = null;

function trimmed(key: string): string {
  return (process.env[key] ?? '').trim();
}

function truthy(key: string): boolean {
  const v = trimmed(key).toLowerCase();
  return v === '1' || v === 'true';
}

export function telemetryConfig(): TelemetryConfig {
  if (cached) return cached;
  const projectToken = trimmed('POSTHOG_PROJECT_TOKEN');
  const environment = trimmed('NODE_ENV') || 'development';
  cached = {
    projectToken,
    apiHost: trimmed('POSTHOG_API_HOST') || 'https://us.i.posthog.com',
    environment,
    enabled:
      Boolean(projectToken) &&
      !truthy('TELEMETRY_DISABLED') &&
      environment !== 'test',
  };
  return cached;
}

export function resetTelemetryConfig(): void {
  cached = null;
}
