import { z } from 'zod';

/** What an analysis concludes about an incident. */
export const incidentAnalysis = z.strictObject({
  /** Two or three sentences a person on call reads first. */
  summary: z.string().min(1),
  probableCause: z.string().min(1),
  /** P1 needs someone now, P4 can wait for planned work. */
  priority: z.enum(['P1', 'P2', 'P3', 'P4']),
  priorityReason: z.string().min(1),
  nextSteps: z.array(z.string().min(1)).max(8),
  /** Fingerprints of the log groups that support the conclusion. */
  relatedLogs: z.array(z.string()).max(10),
  confidence: z.enum(['low', 'medium', 'high']),
});

export type IncidentAnalysis = z.infer<typeof incidentAnalysis>;

/** The analysis schema as JSON Schema, for providers that constrain their output with it. */
export const incidentAnalysisJsonSchema = z.toJSONSchema(incidentAnalysis, {
  target: 'draft-2020-12',
}) as Record<string, unknown>;
