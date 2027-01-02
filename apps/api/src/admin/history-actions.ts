// Plain words for each recorded action, and the filter it belongs to (T-070).
// A new audited action gets one line here. Without it, History shows the raw action name.

export const HISTORY_GROUPS = [
  'prices',
  'features',
  'clinics',
  'connections',
  'people',
  'website',
] as const;
export type HistoryGroup = (typeof HISTORY_GROUPS)[number];

export const HISTORY_ACTIONS: Record<string, { label: string; groups: readonly HistoryGroup[] }> = {
  'plan.created': { label: 'Added a plan', groups: ['prices'] },
  'plan.updated': { label: 'Changed a template', groups: ['prices'] },
  'plan.copied': { label: 'Copied a template', groups: ['prices'] },
  'payment.recorded': { label: 'Recorded a payment', groups: ['prices', 'clinics'] },
  'payment.online': { label: 'A clinic paid online', groups: ['prices', 'clinics'] },
  'payment.bill_sent_again': { label: 'Sent a bill again', groups: ['prices', 'clinics'] },
  'payment.reversed': { label: 'Reversed a payment', groups: ['prices', 'clinics'] },
  ...Object.fromEntries(
    Object.entries({
      created: 'Proposed autopay to a clinic',
      changed: 'Changed the autopay amount',
      paused: 'Paused autopay',
      resumed: 'Resumed autopay',
      cancelled: 'Ended autopay',
      live_changed: 'Turned real autopay money on or off',
      setup_changed: 'Ticked a step of the autopay set-up',
      approved: 'Clinic approved autopay',
      clinic_paused: 'Clinic paused autopay',
      clinic_resumed: 'Clinic resumed autopay',
      clinic_stopped: 'Clinic stopped autopay',
      finished: 'Autopay reached its end date',
      charged: 'Autopay took a payment',
      charge_failed: 'An autopay charge failed',
      charge_cancelled: 'An autopay charge was called off',
    }).map(([name, label]) => [
      `autopay.${name}`,
      { label, groups: ['prices', 'clinics'] as const },
    ]),
  ),
  'plan.dock_updated': { label: 'Changed a feature in a plan', groups: ['features'] },
  'clinic.created': { label: 'Added a clinic', groups: ['clinics'] },
  'clinic.updated': { label: 'Changed a clinic’s details', groups: ['clinics'] },
  'clinic.staff_invited': { label: 'Invited clinic staff', groups: ['people', 'clinics'] },
  'clinic.staff_invite_emailed': {
    label: 'Sent a clinic invitation again',
    groups: ['people', 'clinics'],
  },
  'clinic.staff_invite_email_failed': {
    label: 'An invitation email was not sent',
    groups: ['people', 'clinics'],
  },
  'clinic.staff_invite_revoked': {
    label: 'Cancelled a clinic invitation',
    groups: ['people', 'clinics'],
  },
  'clinic.staff_role_changed': { label: 'Changed a staff role', groups: ['people', 'clinics'] },
  'clinic.staff_removed': { label: 'Removed clinic staff', groups: ['people', 'clinics'] },
  'clinic.subscription_updated': {
    label: 'Changed a clinic’s status',
    groups: ['prices', 'clinics'],
  },
  'clinic.deal_saved': {
    label: 'Changed a clinic’s deal',
    groups: ['prices', 'features', 'clinics'],
  },
  'agreement.details_saved': {
    label: 'Changed AnAtom’s details in agreements',
    groups: ['prices', 'clinics'],
  },
  'agreement.asked': { label: 'Asked a clinic to agree', groups: ['prices', 'clinics'] },
  'agreement.withdrawn': {
    label: 'Took an agreement back before it was agreed',
    groups: ['prices', 'clinics'],
  },
  'agreement.agreed': { label: 'A clinic agreed to the terms', groups: ['prices', 'clinics'] },
  'clinic.dock_updated': {
    label: 'Changed a feature for a clinic',
    groups: ['features', 'clinics'],
  },
  'clinic.check_switched_off': {
    label: 'Switched a prescription check off for a clinic',
    groups: ['features', 'clinics'],
  },
  'clinic.check_switched_on': {
    label: 'Switched a prescription check on again for a clinic',
    groups: ['features', 'clinics'],
  },
  'clinic.scribe_updated': {
    label: 'Changed voice for a clinic',
    groups: ['features', 'clinics'],
  },
  'clinic.google_scribe_updated': {
    label: 'Changed paid Google voice for a clinic',
    groups: ['features', 'clinics'],
  },
  'clinic.whatsapp_updated': {
    label: 'Changed automatic WhatsApp messages for a clinic',
    groups: ['features', 'clinics'],
  },
  'whatsapp.setup_changed': {
    label: 'Ticked a step of the WhatsApp set-up',
    groups: ['connections'],
  },
  'whatsapp.test_sent': { label: 'Sent a WhatsApp test message', groups: ['connections'] },
  'whatsapp.live_changed': {
    label: 'Changed whether real WhatsApp messages may be sent',
    groups: ['connections'],
  },
  'dock_request.created': { label: 'Asked for a feature', groups: ['features', 'clinics'] },
  'request.approved': {
    label: 'Approved a request',
    groups: ['prices', 'features', 'clinics'],
  },
  'request.declined': { label: 'Declined a request', groups: ['features', 'clinics'] },
  'support.updated': { label: 'Updated a support enquiry or report', groups: ['clinics'] },
  'integration.saved': { label: 'Changed a connection', groups: ['connections'] },
  'integration.tested': { label: 'Tested a connection', groups: ['connections'] },
  'integration.disabled': { label: 'Turned a connection off', groups: ['connections'] },
  'system.data_mode_changed': {
    label: 'Changed between test and real data',
    groups: ['connections'],
  },
  // Written by infra/server/first-admin.sh, not by the API.
  'admin.first_super_admin': { label: 'Became the first Super Admin', groups: ['people'] },
  'admin.invited': { label: 'Invited someone to the admin', groups: ['people'] },
  'admin.invite_cancelled': { label: 'Cancelled an invitation', groups: ['people'] },
  'admin.invite_accepted': { label: 'Joined the admin', groups: ['people'] },
  'admin.level_changed': { label: 'Changed what someone can do', groups: ['people'] },
  'admin.authenticator_reset': { label: 'Reset an authenticator', groups: ['people'] },
  'admin.removed': { label: 'Removed someone from the admin', groups: ['people'] },
  'medicines.upload_started': {
    label: 'Started uploading a medicine list',
    groups: ['connections'],
  },
  'medicines.part_uploaded': {
    label: 'Uploaded part of a medicine list',
    groups: ['connections'],
  },
  'medicines.uploaded': { label: 'Uploaded a medicine list', groups: ['connections'] },
  'medicines.upload_discarded': {
    label: 'Discarded an uploaded medicine list',
    groups: ['connections'],
  },
  'medicines.list_activated': {
    label: 'Changed which medicine list is live',
    groups: ['connections'],
  },
  'medicines.review_saved': {
    label: 'Saved a pharmacist’s signed sheet',
    groups: ['connections'],
  },
  'content.draft_saved': { label: 'Saved a draft text', groups: ['website'] },
  'content.published': { label: 'Published a text', groups: ['website'] },
  'content.restored': { label: 'Brought back an earlier text', groups: ['website'] },
};

export function actionsInGroup(group: HistoryGroup): string[] {
  return Object.entries(HISTORY_ACTIONS)
    .filter(([, a]) => a.groups.includes(group))
    .map(([action]) => action);
}
