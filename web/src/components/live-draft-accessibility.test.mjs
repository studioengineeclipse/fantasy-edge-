import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('Ask Omega input and icon submit have accessible names in rendered markup', async () => {
  const server = await createServer({
    root: fileURLToPath(new URL('../../', import.meta.url)),
    appType: 'custom',
    logLevel: 'silent',
    server: { middlewareMode: true },
  });

  try {
    const module = await server.ssrLoadModule('/src/components/LiveDraftOmega.tsx');
    assert.equal(typeof module.OmegaPanel, 'function', 'the real panel must be renderable for accessibility verification');

    const markup = renderToStaticMarkup(React.createElement(module.OmegaPanel, {
      omega: null,
      omegaRunStatus: 'IDLE',
      state: { stateVersion: 1 },
      question: '',
      setQuestion: () => undefined,
      onAsk: () => undefined,
      asking: false,
    }));

    assert.match(markup, /<label[^>]+for="draft-omega-question"/);
    assert.match(markup, /<input[^>]+id="draft-omega-question"/);
    assert.match(markup, /<button[^>]+aria-label="Ask Omega about the live draft board"/);
  } finally {
    await server.close();
  }
});
