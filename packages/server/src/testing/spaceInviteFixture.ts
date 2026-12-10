import { eq } from 'drizzle-orm';
import * as schema from '../db/schema.js';
import type { DBHandle } from '../db/index.js';

export type SeedSpaceInviteOptions =
  Partial<Omit<typeof schema.spaceInvites.$inferInsert, 'code' | 'spaceId'>> & { asDefault?: boolean };

/**
 * Seed a space invite link the way the server stores one: a `space_invites`
 * row, which alone decides whether the code admits anyone. `asDefault` also
 * points `spaces.invite_code` at it, as space creation and the legacy
 * `POST /api/spaces/:id/invite` do. Defaults: never expires, no use limit,
 * no creator, not revoked.
 */
export function seedSpaceInvite(db: DBHandle, spaceId: string, code: string, options: SeedSpaceInviteOptions = {}): void {
  const { asDefault = false, ...row } = options;
  db.insert(schema.spaceInvites).values({
    code,
    spaceId,
    createdAt: row.createdAt ?? 1_700_000_000_000,
    creatorId: row.creatorId ?? null,
    expiresAt: row.expiresAt ?? null,
    maxUses: row.maxUses ?? null,
    uses: row.uses ?? 0,
    revokedAt: row.revokedAt ?? null,
  }).run();
  if (asDefault) {
    db.update(schema.spaces).set({ inviteCode: code }).where(eq(schema.spaces.id, spaceId)).run();
  }
}
