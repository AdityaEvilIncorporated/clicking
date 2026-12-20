import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { AuthOnboardingPage } from './pages/AuthOnboardingPage';
import { ReceptionPage } from './pages/ReceptionPage';

describe('web App', () => {
  it('renders the hello heading on /', () => {
    expect(renderToString(<App />)).toContain('Hello from web');
  });

  it('renders the /login and /onboarding flows matching Stitch a1', () => {
    const loginHtml = renderToString(<AuthOnboardingPage initialStep={0} skipSessionCheck />);
    expect(loginHtml).toContain('Calm, 60-second clinic setup.');
    expect(loginHtml).toContain('Sign in');
    expect(loginHtml).toContain('6-Digit Verification Code');

    const step1Html = renderToString(<AuthOnboardingPage initialStep={1} skipSessionCheck />);
    expect(step1Html).toContain('Tell us about your clinic');
    expect(step1Html).toContain('Practice Type');

    const step3Html = renderToString(<AuthOnboardingPage initialStep={3} skipSessionCheck />);
    expect(step3Html).toContain('Your prescription stationery');
    expect(step3Html).toContain('Dolo 650 Tab');
    expect(step3Html).toContain('Open My Clinic');
  });

  it('renders /reception with empty queue state', () => {
    const html = renderToString(
      <ReceptionPage
        initialState={{
          ok: true,
          role: 'owner',
          clinic: {
            id: '00000000-0000-4000-8000-0000000000a1',
            name: 'Test Clinic Alpha',
            slug: 'test-clinic-alpha',
            city: 'Bengaluru',
            state: 'Karnataka',
            data_region: 'ap-mumbai-1',
          },
          settings: {
            practice_type: 'solo',
            phone: '+919000012345',
            letterhead: {
              mode: 'blank',
              paper_size: 'A4',
              top_margin_mm: 28,
              bottom_margin_mm: 24,
            },
          },
          queueCount: 0,
        }}
      />,
    );
    expect(html).toContain('Test Clinic Alpha');
    expect(html).toContain('No patients waiting');
    expect(html).toContain('2FA Security');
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
