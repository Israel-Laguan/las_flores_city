import { z } from 'zod';
import { zodUuid, zodUuidOptional } from './uuid.js';

export const VaultItemSchema = z.object({
  id: zodUuid(),
  title: z.string().min(1),
  description: z.string().min(1),
  // Empty until the art exists; the content migration then stores a placeholder image.
  thumbnail_url: z.union([z.string().url(), z.literal('')]).nullish(),
  media_path: z.string().nullish(),
  item_type: z.enum(['clue', 'memento', 'premium_cg']),
  mission_id: zodUuidOptional(),
  requires_signed_url: z.boolean().optional(),
  // UGC authorship metadata. Optional so existing content parses unchanged.
  written_by: z.string().max(100).optional(),
});

export const VaultFileSchema = z.object({
  vault_items: z.array(VaultItemSchema),
});

export const VaultSignedUrlResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    url: z.string().url(),
  }),
  timestamp: z.string(),
});

export type VaultItem = z.infer<typeof VaultItemSchema>;
export type VaultFile = z.infer<typeof VaultFileSchema>;
export type VaultSignedUrlResponse = z.infer<typeof VaultSignedUrlResponseSchema>;
