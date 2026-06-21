import { z } from 'zod';

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 50;

export const listResourcesQuerySchema = z.object({
  type: z.string().min(1).optional(),
  status: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
  cursor: z.string().min(1).optional(),
});

export type ListResourcesQuery = z.infer<typeof listResourcesQuerySchema>;
