import { describe, expect, it } from 'vitest';
import { buildBookingIcs } from './ics';

describe('buildBookingIcs', () => {
  it('converts IST slot date/time to UTC RFC 5545 event and escapes special characters', () => {
    const ics = buildBookingIcs({
      bookingId: 'bk-123',
      clinicName: 'Care, Smile; Clinic',
      doctorName: 'Dr. Ananya Sharma',
      slotDate: '2026-12-22',
      slotTime: '10:30',
      durationMins: 30,
    });

    // 10:30 IST -> 05:00 UTC; 11:00 IST -> 05:30 UTC
    expect(ics).toContain('BEGIN:VCALENDAR\r\n');
    expect(ics).toContain('DTSTART:20261222T050000Z\r\n');
    expect(ics).toContain('DTEND:20261222T053000Z\r\n');
    expect(ics).toContain('UID:bk-123@soma.anatomlabs.in\r\n');
    expect(ics).toContain('LOCATION:Care\\, Smile\\; Clinic\r\n');
    expect(ics).toContain(
      'SUMMARY:Appointment with Dr. Ananya Sharma — Care\\, Smile\\; Clinic\r\n',
    );
    expect(ics).toContain('END:VCALENDAR\r\n');
  });

  it('handles midnight rollover when converting early morning IST to previous UTC day', () => {
    const ics = buildBookingIcs({
      bookingId: 'bk-early',
      clinicName: 'Morning Clinic',
      doctorName: 'Dr. Early',
      slotDate: '2026-12-22',
      slotTime: '01:00',
      durationMins: 15,
    });

    // 01:00 IST -> 19:30 UTC on 2026-12-21
    expect(ics).toContain('DTSTART:20261221T193000Z\r\n');
    expect(ics).toContain('DTEND:20261221T194500Z\r\n');
  });
});
