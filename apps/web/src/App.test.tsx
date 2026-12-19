import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App';

describe('web App', () => {
  it('renders the hello heading on /', () => {
    expect(renderToString(<App />)).toContain('Hello from web');
  });

  it('renders the /ui-kit demo page with all kit sections', () => {
    const html = renderToString(<App initialPath="/ui-kit" />);
    expect(html).toContain('States, Motion &amp; Loading Kit');
    expect(html).toContain('Active Recording Bar');
    expect(html).toContain('Approve Micro-Feedback');
    expect(html).toContain('AI Extracting Skeleton');
    expect(html).toContain('Queue &amp; Patients Skeleton');
    expect(html).toContain('Offline Hairline Bar');
    expect(html).toContain('Mini Pharmacy is not active');
    expect(html).toContain('No patients waiting');
    expect(html).toContain('Microphone access blocked');
    expect(html).toContain('Live Clinic Sidebar Preview');
    expect(html).toContain('Table Skeleton');
    expect(html).toContain('App Cold Boot');
    expect(html).not.toContain('material-symbols-outlined');
  });
});
