import source from "../../../packages/home-seed/skills/stella-views/SKILL.md";
import { sha256Hex } from "./hash.js";
import type { CloudSkillCatalogEntry } from "./cloud-home-store.js";
export const viewsSkillSource = source;
export const VIEWS_SKILL_SLUG = "stella-views";
export const VIEWS_SKILL_ID = "builtin-stella-views";
/** Cloud agents always have the views skill, whatever the user's computers mirror. */
export async function builtinViewsSkill(): Promise<CloudSkillCatalogEntry> {
  const sha = await sha256Hex(source);
  const bytes = new TextEncoder().encode(source).byteLength;
  return {
    skillId: VIEWS_SKILL_ID,
    slug: VIEWS_SKILL_SLUG,
    name: VIEWS_SKILL_SLUG,
    description: source.match(/^description:\s*(.+)$/mu)?.[1]?.trim() ?? "Build a Stella View.",
    source: "bundled",
    availability: "both",
    revision: 1,
    versionId: sha,
    manifestSha256: sha,
    treeSha256: sha,
    fileCount: 1,
    totalSizeBytes: bytes,
    updatedAt: 0,
    files: [
      {
        path: "SKILL.md",
        r2Key: "builtin:stella-views",
        sha256: sha,
        sizeBytes: bytes,
        contentType: "text/markdown",
      },
    ],
  };
}
