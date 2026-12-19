import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App';

describe('public App', () => {
  it('renders the hello heading', () => {
    expect(renderToString(<App />)).toContain('Hello from public');
  });
});
