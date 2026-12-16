import React from "react";

interface RefLinkProps {
  refId: string;
  onInspect: (refId: string) => void;
  className?: string;
}

/**
 * Quiet monospace inline reference link enforcing dotted-reference traceability
 * without rounded pill clutter.
 */
export const RefLink: React.FC<RefLinkProps> = ({ refId, onInspect, className = "" }) => {
  return (
    <button
      type="button"
      onClick={() => onInspect(refId)}
      title={`Inspect source record ${refId}`}
      className={`font-mono text-[11px] text-[#1E3A5F] underline decoration-[#1E3A5F]/35 underline-offset-2 hover:decoration-[#1E3A5F] hover:text-[#11243D] transition-colors cursor-pointer ${className}`}
    >
      {refId}
    </button>
  );
};
