import type { ReferenceDesignProfile } from '@aleph-connector/engineering'

const PROFILE_TTL_MS = 60 * 60_000
const MAX_PROFILES = 32

interface StoredProfile {
  profile: ReferenceDesignProfile
  expiresAt: number
}

const profiles = new Map<string, StoredProfile>()

function prune(): void {
  const now = Date.now()
  for (const [id, entry] of profiles) {
    if (entry.expiresAt < now) profiles.delete(id)
  }
  while (profiles.size > MAX_PROFILES) {
    const oldest = profiles.keys().next().value as string
    profiles.delete(oldest)
  }
}

/** Persist a reference design profile for later overlay / compare calls (process-local). */
export function rememberReferenceProfile(profile: ReferenceDesignProfile): void {
  prune()
  profiles.set(profile.id, { profile, expiresAt: Date.now() + PROFILE_TTL_MS })
}

export function getReferenceProfile(profileId: string): ReferenceDesignProfile | null {
  prune()
  const entry = profiles.get(profileId)
  if (!entry) return null
  if (entry.expiresAt < Date.now()) {
    profiles.delete(profileId)
    return null
  }
  return entry.profile
}

export function listReferenceProfiles(): Array<{ id: string; sourceDocument: string; expiresAt: number }> {
  prune()
  return [...profiles.entries()].map(([id, e]) => ({
    id,
    sourceDocument: e.profile.sourceDocument,
    expiresAt: e.expiresAt
  }))
}
