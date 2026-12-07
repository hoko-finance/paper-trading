import {
  getAccessToken,
  PrivyProvider,
  type User,
  usePrivy,
} from '@privy-io/react-auth';
import { useEffect } from 'react';
import { publishPrivyAuth } from '@/lib/auth';
import { providePrivyTokenSource } from '@/lib/privy-token';
import { useUiStore } from '@/stores/ui';

export function PrivyBridge({ appId }: { appId: string }) {
  const theme = useUiStore((s) => s.theme);
  return (
    <PrivyProvider
      appId={appId}
      config={{
        loginMethods: ['email', 'google'],
        appearance: { theme },
      }}
    >
      <PrivySync />
    </PrivyProvider>
  );
}

function PrivySync() {
  const { ready, authenticated, user, login, logout } = usePrivy();
  const label = user ? displayName(user) : undefined;
  const did = user?.id;

  useEffect(() => {
    publishPrivyAuth({ ready, authenticated, label, did, login, logout });
  }, [ready, authenticated, label, did, login, logout]);

  useEffect(() => {
    providePrivyTokenSource(getAccessToken);
  }, []);

  return null;
}

function displayName(user: User): string {
  return (
    user.email?.address ??
    user.google?.email ??
    user.twitter?.username ??
    (user.id.split(':').pop() || user.id)
  );
}
