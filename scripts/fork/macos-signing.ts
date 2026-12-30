import { sign, type SignOptions } from "@electron/osx-sign";

export function hasMacDeveloperIdCredentials(env: Readonly<Record<string, string | undefined>>) {
  const hasCertificate = Boolean(env.CSC_LINK?.trim()) && Boolean(env.CSC_KEY_PASSWORD?.trim());
  if (!hasCertificate) return false;
  const hasAppleIdNotary = [env.APPLE_ID, env.APPLE_TEAM_ID, env.APPLE_APP_SPECIFIC_PASSWORD].every(
    (value) => Boolean(value?.trim()),
  );
  const hasApiKeyNotary = [env.APPLE_API_KEY, env.APPLE_API_KEY_ID, env.APPLE_API_ISSUER].every(
    (value) => Boolean(value?.trim()),
  );
  return hasAppleIdNotary || hasApiKeyNotary;
}

export default async function signAdHoc(options: SignOptions): Promise<void> {
  await sign({ ...options, identity: "-", batchCodesignCalls: true });
}
