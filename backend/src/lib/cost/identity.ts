// Who is calling, as far as the SERVER can prove it:
//   user     a verified Supabase access token (Authorization: Bearer ...)
//   install  a valid signed install token (X-Install-Token, installToken.ts)
//   anon     nothing proven: counted by address only
// A header that merely CLAIMS an id (X-Install-Id, a body field) is never an identity here.
import type { Who } from './guard.js';
import { verifyInstallToken } from './installToken.js';

interface IdReq { headers: Record<string, string | string[] | undefined> }
export type TokenVerifier = (token: string) => Promise<{ userId: string }>;

async function defaultVerifier(token: string): Promise<{ userId: string }> {
  const { verifyAuthToken } = await import('../auth.js');
  return verifyAuthToken(token);
}

export async function resolveWho(req: IdReq, deps: { verify?: TokenVerifier; env?: NodeJS.ProcessEnv; now?: number } = {}): Promise<Who> {
  const auth = req.headers['authorization'];
  if (typeof auth === 'string') {
    const m = /^bearer\s+(\S+)$/i.exec(auth.trim());
    if (m) {
      try {
        const { userId } = await (deps.verify ?? defaultVerifier)(m[1]!);
        if (userId) return { kind: 'user', id: userId };
      } catch { /* an invalid or expired token proves nothing; fall through to the install token */ }
    }
  }
  const proof = verifyInstallToken(req.headers['x-install-token'], deps.env ?? process.env, deps.now ?? Date.now());
  if (proof) return { kind: 'install', id: proof.installId };
  return { kind: 'anon', id: '' };
}
