import React from 'react';
import { attentionLabels, type AttentionType } from '../recovery';
import { Icon, type IconName } from './primitives';

const icons: Record<AttentionType, IconName> = { decision: 'branch', recovery: 'retry', input: 'chat', permission: 'alert' };

export function AttentionBadge({ type }: { type: AttentionType }) {
  return <span className="attention-badge" data-tone={type}><Icon name={icons[type]} size={14}/>{attentionLabels[type]}</span>;
}
