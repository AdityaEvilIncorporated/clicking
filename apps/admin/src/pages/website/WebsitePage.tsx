import type { ContentDetail, ContentListResponse } from './api';
import { ContentScreen, type ContentGroup } from './ContentScreen';

/**
 * The texts the public site shows. The store knows a few more that no page shows yet; they are
 * left out so that nobody publishes words and then looks for them.
 */
export const WEBSITE_GROUPS: readonly ContentGroup[] = [
  {
    title: 'Home page',
    keys: [
      'home.headline',
      'home.intro',
      'home.button',
      'page.features',
      'page.home_sections',
      'page.pricing',
    ],
  },
  { title: 'WhatsApp box', keys: ['demo.headline', 'demo.intro'] },
  {
    title: 'Contact details',
    keys: ['contact.email', 'contact.phone', 'contact.address', 'contact.hours'],
  },
  {
    title: 'Name and logo',
    keys: ['brand.company_name', 'brand.logo_light', 'brand.logo_dark'],
  },
  { title: 'Search results', keys: ['site.search_title', 'site.search_description'] },
];

export function WebsitePage(props: {
  initialList?: ContentListResponse;
  initialDetail?: ContentDetail;
}) {
  return (
    <ContentScreen
      {...props}
      title="Website"
      intro="Words, contact details and logo on the public site. Visitors see only what is published."
      groups={WEBSITE_GROUPS}
    />
  );
}
