import { useState } from 'react';
import { Eye } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useFileStore } from '@/store/fileStore';
import { useProjectWritable } from '@/store/editGate';

/**
 * "View only" beside the project name, with what it means on hover, focus or tap. Nothing when the
 * project can be written.
 */
export function ViewOnlyChip() {
  const writable = useProjectWritable();
  const detail = useFileStore((s) => s.source?.detail);
  const [open, setOpen] = useState(false);
  if (writable) return null;

  return (
    <TooltipProvider>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          {/* A tap has no hover or focus to open the tooltip, so a click opens it too. */}
          <button
            type="button"
            data-testid="view-only-chip"
            onClick={() => setOpen(true)}
            className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground"
          >
            <Eye className="h-3 w-3" aria-hidden />
            View only
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {detail ? `A copy from ${detail}. Changes can't be saved here.` : "Changes can't be saved here."}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
