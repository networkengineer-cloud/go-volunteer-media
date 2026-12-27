import React from 'react';
import { AlertIcon, WarningIcon } from './icons';
import './controls.css';

interface NoticeProps {
  tone: 'info' | 'okay' | 'danger';
  title?: string;
  // An alert is read out at once.
  role?: 'status' | 'alert';
  children: React.ReactNode;
}

const Notice: React.FC<NoticeProps> = ({ tone, title, role = 'status', children }) => (
  <div className={`nl-notice nl-notice--${tone}`} role={role}>
    {tone === 'info' ? <AlertIcon /> : <WarningIcon />}
    <div>
      {title && <strong>{title}</strong>}
      {children}
    </div>
  </div>
);

export default Notice;
