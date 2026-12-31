import { createElement, type ComponentType } from 'react';
// Keep exported diagrams self-contained when opened offline.
import elephant from './postgresql.png?inline';
import {
  Activity,
  ArrowRightLeft,
  Bell,
  Bot,
  Boxes,
  Brain,
  Building2,
  Clock,
  Cloud,
  CloudCog,
  Code2,
  Cog,
  Container,
  Database,
  Earth,
  ExternalLink,
  FileText,
  GitBranch,
  Globe,
  HardDrive,
  Layers,
  Lock,
  MemoryStick,
  MessageSquare,
  Monitor,
  Network,
  Radio,
  Route,
  Scale,
  Search,
  Server,
  Shield,
  ShieldCheck,
  Smartphone,
  StickyNote,
  Terminal,
  Webhook,
  Zap,
} from 'lucide-react';

type NamedIcon = ComponentType<{ className?: string }>;

function PostgreSQL({ className }: { className?: string }) {
  return createElement('img', { src: elephant, className, alt: '', draggable: false, style: { objectFit: 'contain' } });
}

const ICON_MAP: Record<string, NamedIcon> = {
  Activity,
  ArrowRightLeft,
  Bell,
  Bot,
  Boxes,
  Brain,
  Building2,
  Clock,
  Cloud,
  CloudCog,
  Code2,
  Cog,
  Container,
  Database,
  Earth,
  ExternalLink,
  FileText,
  GitBranch,
  Globe,
  HardDrive,
  Layers,
  Lock,
  MemoryStick,
  MessageSquare,
  Monitor,
  Network,
  PostgreSQL,
  Radio,
  Route,
  Scale,
  Search,
  Server,
  Shield,
  ShieldCheck,
  Smartphone,
  StickyNote,
  Terminal,
  Webhook,
  Zap,
};

/**
 * Resolve a bundled icon name to the actual React component.
 * Returns null if the name is undefined or not in the map.
 */
export function resolveIcon(name: string | undefined): NamedIcon | null {
  if (!name) return null;
  return ICON_MAP[name] ?? null;
}
