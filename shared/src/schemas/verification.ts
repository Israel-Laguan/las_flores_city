import { z } from 'zod';
import { zodUuid } from './uuid.js';

export const CheckResultSchema = z.object({
  name: z.string(),
  description: z.string(),
  status: z.enum(['pass', 'fail', 'warn']),
  details: z.array(z.string()).optional(),
});

export const VerificationReportSchema = z.object({
  planId: zodUuid(),
  checkedAt: z.string(),
  passed: z.boolean(),
  checks: z.array(CheckResultSchema),
  errors: z.array(z.string()),
  warnings: z.array(z.string()),
  // Set when the validation harness blocked the plan before staging; /retry refuses it.
  blockedBy: z.literal('harness').optional(),
});

export type CheckResult = z.infer<typeof CheckResultSchema>;
export type VerificationReport = z.infer<typeof VerificationReportSchema>;
