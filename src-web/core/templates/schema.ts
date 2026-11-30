import { z } from 'zod/v4';
import { Canvas, type Canvas as CanvasType } from '../../types';

// ---------------------------------------------------------------------------
// Template metadata
// ---------------------------------------------------------------------------

export const TemplateCategory = z.enum([
  'backend',
  'frontend',
  'fullstack',
  'data',
  'devops',
]);
export type TemplateCategory = z.infer<typeof TemplateCategory>;

export const ArchTemplateSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  category: TemplateCategory,
  icon: z.string(),
  tags: z.array(z.string()),
  canvas: Canvas,
});
// z.infer would carry the loose Canvas index signature; use the narrowed Canvas type.
export type ArchTemplate = Omit<z.infer<typeof ArchTemplateSchema>, 'canvas'> & {
  canvas: CanvasType;
};
