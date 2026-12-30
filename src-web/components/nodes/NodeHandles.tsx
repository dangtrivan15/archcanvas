import { Handle, Position } from '@xyflow/react';
import type { PortDef } from '@/types/nodeDefSchema';

interface PortHandlesProps {
  type: 'target' | 'source';
  ports: readonly PortDef[];
  /** Names each handle: given a port, or nothing for the default handle. Undefined keeps the usual id. */
  prefix?: (port?: PortDef) => string | undefined;
  /** Draw one default handle when there are no ports (default true). */
  defaultHandle?: boolean;
}

/** A node's connection handles on one side: the named ports, or one default handle when it declares none. */
export function PortHandles({ type, ports, prefix, defaultHandle = true }: PortHandlesProps) {
  const position = type === 'target' ? Position.Left : Position.Right;
  return (
    <>
      {/* Default handle — present so edges can connect, unless the caller draws its own */}
      {defaultHandle && ports.length === 0 && (
        <Handle type={type} position={position} id={prefix?.() ?? type} style={{ top: '50%' }} />
      )}

      {/* Named port handles */}
      {ports.map((port, idx) => (
        <Handle
          key={port.name}
          type={type}
          position={position}
          id={prefix?.(port) ?? port.name}
          style={{
            top: `${((idx + 1) / (ports.length + 1)) * 100}%`,
          }}
          title={port.name}
        />
      ))}
    </>
  );
}
