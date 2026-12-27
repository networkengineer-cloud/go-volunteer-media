import React from 'react';
import type { AnimalTag } from '../../api/client';
import { statusLabel, statusTone } from './animal/facts';

export const StatusPill: React.FC<{ status: string }> = ({ status }) => (
  <span className={`nl-pill nl-pill--${statusTone(status)}`}>{statusLabel(status)}</span>
);

export const TagPill: React.FC<{ tag: AnimalTag }> = ({ tag }) => (
  <span className="nl-pill nl-pill--tag" style={{ '--tag': tag.color } as React.CSSProperties}>{tag.name}</span>
);
