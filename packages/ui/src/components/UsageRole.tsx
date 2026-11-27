import React from 'react';
import type { RunRole } from '../../../contracts/src/index';
import { Icon, type IconName } from './primitives';
import './usage-role.css';

const roles: Record<RunRole, { name: string; icon: IconName }> = {
  boss: { name: 'Boss', icon: 'spark' },
  worker: { name: 'Worker', icon: 'code' },
  reviewer: { name: 'Reviewer', icon: 'flask' },
  integrator: { name: 'Integrator', icon: 'branch' },
};

export function roleColor(role: RunRole) { return `var(--role-${role})`; }
export function roleName(role: RunRole) { return roles[role].name; }

export function UsageRoleIcon({ role, size = 16 }: { role: RunRole; size?: number }) {
  return <Icon name={roles[role].icon} size={size}/>;
}

export function UsageRoleAvatar({ role, size = 28, active = false }: { role: RunRole; size?: number; active?: boolean }) {
  return <span className="usage-role-avatar" aria-hidden="true" data-active={active}
    style={{ color: roleColor(role), width: size, height: size }}>
    <UsageRoleIcon role={role} size={Math.round(size * 0.57)}/>
  </span>;
}
