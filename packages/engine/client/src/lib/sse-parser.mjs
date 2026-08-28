export function createSseParser(onEvent) {
  let buffer = '';
  return {
    push(chunk) {
      buffer += chunk;
      while (true) {
        const boundary = buffer.indexOf('\n\n');
        if (boundary < 0) break;
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (!block || block.split('\n').every((line) => line.startsWith(':'))) continue;
        let id = null;
        let event = 'message';
        const data = [];
        for (const line of block.split('\n')) {
          if (!line || line.startsWith(':')) continue;
          if (line.startsWith('id:')) id = line.slice(3).trim();
          else if (line.startsWith('event:')) event = line.slice(6).trim() || 'message';
          else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
        }
        if (!data.length) continue;
        const rawData = data.join('\n');
        let parsed = rawData;
        try { parsed = JSON.parse(rawData); } catch {}
        onEvent({ id, event, data: parsed });
      }
    },
  };
}

export function cursorFromDraftMessage(message) {
  if (!message) return null;
  const event = message.event;
  const state = message.state;
  if (event && Number.isInteger(event.sequence) && Number.isInteger(event.stateVersion)) {
    return {
      sequence: event.sequence,
      stateVersion: event.stateVersion,
      eventHash: event.postStateHash ?? null,
      stateHash: state?.stateHash ?? null,
    };
  }
  if (state && Number.isInteger(state.sequence) && Number.isInteger(state.stateVersion)) {
    return {
      sequence: state.sequence,
      stateVersion: state.stateVersion,
      eventHash: null,
      stateHash: state.stateHash ?? null,
    };
  }
  return null;
}
