import React, { useState } from 'react';
import { Icon, Modal } from './primitives';
export function FeedbackDialog({ title, busy, onClose, onSubmit }: { title: string; busy: boolean; onClose: () => void; onSubmit: (feedback: string) => Promise<boolean> }) {
  const [feedback, setFeedback] = useState('');
  return <Modal title="Request changes" onClose={onClose}><div className="modal-body"><h3>{title}</h3><p className="intro-copy">Tell Boss what should change. The next result will keep a separate revision, with this feedback in its history.</p><label className="field-label" htmlFor="revision-feedback">Your feedback</label><textarea id="revision-feedback" rows={5} value={feedback} onChange={event => setFeedback(event.target.value)} placeholder="Describe what you’d like revised…"/></div><div className="modal-footer"><button className="secondary-button" onClick={onClose}>Cancel</button><button className="primary-button" disabled={busy || !feedback.trim()} onClick={async () => { if (await onSubmit(feedback.trim())) onClose(); }}>Request changes <Icon name="arrow" size={15}/></button></div></Modal>;
}
