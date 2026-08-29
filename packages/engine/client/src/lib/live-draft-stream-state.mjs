export function nextOmegaRunStatus(current, message) {
  if (!message || typeof message !== 'object') return current;
  if (message.type === 'omega-status' && message.status === 'RECALCULATING') return 'RECALCULATING';
  if (message.type === 'omega') return 'READY';
  if (message.type === 'omega-error') return 'ERROR';
  return current;
}
