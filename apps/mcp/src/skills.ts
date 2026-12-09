import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills'
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node'
import { fileURLToPath } from 'node:url'

/**
 * The skills this server ships — ADR-0025. One folder per skill, each with a
 * `SKILL.md`, beside `src` and `dist` alike, so the same path works from
 * source and from a build.
 */
export const SKILLS_DIR = fileURLToPath(new URL('../skills', import.meta.url))

/** Served as `skill://philo/<name>/SKILL.md` and the files beside it. */
export const SKILLS_PREFIX = 'philo'

/**
 * Workflow guidance, the same for every caller and free of any business's
 * data — it is in the public repository — so any cache may keep it for an
 * hour. A new image is what changes it.
 */
const CACHE_HINT = { ttlMs: 60 * 60 * 1000, cacheScope: 'public' } as const

/**
 * Reads every skill once. `strict` turns a malformed skill into an error
 * rather than a warning and a skipped skill, so the tests that load this
 * folder fail on one.
 */
export function loadPhiloSkills(dir: string = SKILLS_DIR): Promise<SkillCatalog> {
  return loadSkills(dir, { prefix: SKILLS_PREFIX, strict: true, cacheHint: CACHE_HINT })
}

let shipped: Promise<SkillCatalog | undefined> | undefined

/**
 * The skills in `skills/`, read once per process and shared by every app
 * built in it. A folder that will not load costs the skills, not the tools:
 * the reason goes to the log and the server runs without them.
 */
export function shippedSkills(): Promise<SkillCatalog | undefined> {
  shipped ??= loadPhiloSkills().catch(skillsFailed)
  return shipped
}

export function skillsFailed(error: unknown): undefined {
  console.error('philo-mcp: serving no skills, because they did not load:', error)
  return undefined
}
