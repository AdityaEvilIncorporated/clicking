import { Field, SelectField } from '@clinic-os/ui';
import { SaveButton } from './SaveButton';
import { SectionTitle } from './SectionTitle';
import type { Settings, SettingsForm } from './useSettings';

export function ClinicSection({ settings }: { settings: Settings }) {
  const { form, set, canEdit, dataRegion } = settings;
  return (
    <section id="set-clinic" className="flex max-w-2xl flex-col gap-4">
      <SectionTitle>Clinic</SectionTitle>
      <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
        <Field
          label="Clinic name"
          value={form.clinicName}
          disabled={!canEdit}
          onChange={(e) => set('clinicName', e.target.value)}
        />
        <SelectField
          label="Practice type"
          value={form.practiceType}
          disabled={!canEdit}
          onChange={(e) => set('practiceType', e.target.value as SettingsForm['practiceType'])}
        >
          <option value="solo">Solo practice</option>
          <option value="polyclinic">Polyclinic (2 to 5 doctors)</option>
          <option value="specialty">Speciality clinic</option>
        </SelectField>
        <Field
          label="Address printed on prescriptions"
          value={form.address}
          maxLength={240}
          disabled={!canEdit}
          onChange={(e) => set('address', e.target.value)}
        />
        <Field
          label="Opening hours"
          value={form.openingHours}
          maxLength={200}
          disabled={!canEdit}
          placeholder="Mon to Sat, 10 am to 7 pm"
          onChange={(e) => set('openingHours', e.target.value)}
        />
        <Field
          label="City"
          value={form.city}
          disabled={!canEdit}
          onChange={(e) => set('city', e.target.value)}
        />
        <Field
          label="State"
          value={form.stateName}
          disabled={!canEdit}
          onChange={(e) => set('stateName', e.target.value)}
        />
        <Field
          label="Phone printed on prescriptions"
          value={form.phone}
          disabled={!canEdit}
          inputMode="tel"
          placeholder="10 digits, such as 98201 44120"
          onChange={(e) => set('phone', e.target.value)}
        />
        <div>
          <Field
            label="Patient ID prefix"
            value={form.patientIdPrefix}
            maxLength={6}
            disabled={!canEdit}
            placeholder="P"
            onChange={(e) =>
              set('patientIdPrefix', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
            }
          />
          <span className="block pt-1 text-soma-sm text-soma-muted tabular-nums">
            {`New patients get IDs like ${form.patientIdPrefix.trim() || 'P'}-0001. Existing patient IDs do not change.`}
          </span>
        </div>
        <div>
          <span className="block text-soma-sm text-soma-muted">Records are stored in</span>
          <span className="block py-2 text-soma-lg">India ({dataRegion})</span>
        </div>
      </div>
      <div>
        <SaveButton settings={settings} />
      </div>
    </section>
  );
}
