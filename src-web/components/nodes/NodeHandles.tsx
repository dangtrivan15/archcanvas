import { Handle, Position } from '@xyflow/react';
import type { PortDef } from '@/types/nodeDefSchema';

/** A node's connection handles on one side: the named ports, or one default handle when it declares none. */
export function PortHandles({ type, ports }: { type: 'target' | 'source'; ports: readonly PortDef[] }) {
  const position = type === 'target' ? Position.Left : Position.Right;
  return (
    <>
      {/* Default handle — always present so edges can connect */}
      {ports.length === 0 && (
        <Handle type={type} position={position} id={type} style={{ top: '50%' }} />
      )}

      {/* Named port handles */}
      {ports.map((port, idx) => (
        <Handle
          key={port.name}
          type={type}
          position={position}
          id={port.name}
          style={{
            top: `${((idx + 1) / (ports.length + 1)) * 100}%`,
          }}
          title={port.name}
        />
      ))}
    </>
  );
}
