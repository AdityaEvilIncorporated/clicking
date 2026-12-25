import type { ContentDetail, ContentListResponse } from '../website/api';
import { ContentScreen, type ContentGroup } from '../website/ContentScreen';

export const LEGAL_GROUPS: readonly ContentGroup[] = [
  {
    title: 'Legal pages',
    keys: [
      'legal.privacy',
      'legal.terms',
      'legal.data_processing',
      'legal.recording_consent',
      'legal.refunds',
      'legal.cookies',
      'legal.grievance',
      'legal.subprocessors',
    ],
  },
];

export function LegalPage(props: {
  initialList?: ContentListResponse;
  initialDetail?: ContentDetail;
}) {
  return (
    <ContentScreen
      {...props}
      title="Legal pages"
      intro="A lawyer reviews each page before it is published. Blanks must be filled in first."
      groups={LEGAL_GROUPS}
      hindi
    />
  );
}
