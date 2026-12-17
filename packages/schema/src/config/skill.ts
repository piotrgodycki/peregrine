import { z } from 'zod';

/** Frontmatter of `projects/<id>/skills/<skill>/SKILL.md`. */
export const skillFrontmatter = z.looseObject({
  name: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'use lowercase letters, digits and hyphens')
    .max(64),
  description: z.string().min(1).max(1024),
});

export type SkillFrontmatter = z.infer<typeof skillFrontmatter>;
